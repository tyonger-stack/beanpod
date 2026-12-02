import { runTool } from '../workbench/tools.mjs';
import { normalizeAudio } from './audio.mjs';
import { RewriteError } from '../rewrite/index.mjs';
import { executeLlamaRuntime, createLlamaDiagnostics, recordLlamaInference } from './llama-runtime.mjs';
import { stat, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const controllers = new Set();
export function stopLocalCLIs() { for (const controller of controllers) controller.abort(); }
export async function runCLI(executable, args, { signal, timeoutSeconds = 300, onStderr } = {}) {
  signal?.throwIfAborted();
  if (!path.isAbsolute(executable || '') || !(await stat(executable)).isFile()) throw new Error('请选择有效的本机推理程序');
  const controller = new AbortController(); controllers.add(controller);
  try { return await runTool(executable, args, { signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal, timeout: timeoutSeconds * 1000, limit: 4_000_000, onStderr }); }
  finally { controllers.delete(controller); }
}
export async function runAcceleratedCLI(config, args, { signal, timeoutSeconds = 300, kind = 'text', maxTokens } = {}) {
  const result = await executeLlamaRuntime(config, async runtime => {
    const diagnostic = createLlamaDiagnostics();
    const started = performance.now();
    let success = false;
    let stderr = '';
    const onStderr = chunk => { diagnostic.onStderr(chunk); stderr = (stderr + String(chunk)).slice(-65536); };
    try {
      const output = await runCLI(runtime.executable, [...args, '--log-verbosity', '4', ...runtime.args], { signal, timeoutSeconds, onStderr });
      if (maxTokens != null) verifyLlamaCompletion(output, stderr, maxTokens);
      success = true;
      return output;
    } catch (error) {
      if (maxTokens != null && !signal?.aborted && /context full|prompt is too long|<<input too long: skipped \d+ tokens?>>/i.test(stderr)) {
        throw new RewriteError('CONTEXT_OVERFLOW', '本机模型上下文不足，需分段整理');
      }
      throw error;
    } finally {
      recordLlamaInference(runtime, diagnostic.result(), { modelPath: config.modelPath, elapsedMs: Math.round(performance.now() - started), success });
    }
  }, { signal, kind, run: (executable, probeArgs, probeOptions) => runCLI(executable, probeArgs, { signal: probeOptions.signal, timeoutSeconds: probeOptions.timeout / 1000, onStderr: probeOptions.onStderr }) });
  return result.value;
}

export function verifyLlamaCompletion(output, stderr, maxTokens) {
  if (/context full|prompt is too long|<<input too long: skipped \d+ tokens?>>/i.test(stderr)) {
    throw new RewriteError('CONTEXT_OVERFLOW', '本机模型上下文不足，需分段整理');
  }
  const counts = [...stderr.matchAll(/(?<!prompt )\beval time\s*=.*?\/\s*(\d+)\s+runs\b/g)];
  const runs = counts.length ? Number(counts.at(-1)[1]) : undefined;
  // The last generated token is not evaluated. A cap therefore reports N - 1 runs.
  if (!/ \[end of text\]\r?\n\s*$/.test(output) || runs == null || runs >= maxTokens - 1) {
    throw new RewriteError('OUTPUT_LIMIT', '本机模型未能证明输出完整，请缩短成品要求后重试');
  }
}

export async function runLlama(config, messages, { signal, maxTokens } = {}) {
  if (maxTokens != null && (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 4096)) throw new RewriteError('INVALID_INPUT', '本机改写输出预算无效');
  if (!path.isAbsolute(config.modelPath || '') || !(await stat(config.modelPath)).isFile()) throw new Error('请选择有效的 GGUF 模型');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-llama-'));
  try {
    const prompt = config.family === 'gemma' ? messages.map(message => `${message.role}:\n${message.content}`).join('\n\n') : messages.map(message => `<|im_start|>${message.role === 'system' ? 'system' : 'user'}\n${message.content}\n/no_think<|im_end|>\n`).join('') + '<|im_start|>assistant\n<think>\n\n</think>\n';
    const file = path.join(dir, 'prompt.txt'); await writeFile(file, prompt);
    const output = await runAcceleratedCLI(config, ['-m', config.modelPath, '-f', file, '-n', String(maxTokens ?? 4096), '-c', maxTokens == null ? '8192' : '16384', ...(maxTokens == null ? [] : ['--no-context-shift', '--perf']), '--simple-io', '--no-display-prompt', ...(config.family === 'gemma' ? ['--conversation', '--single-turn', '--jinja', '--reasoning-budget', '0'] : ['--no-conversation'])], { signal, timeoutSeconds: config.timeoutSeconds, maxTokens });
    const answer = output.includes('<channel|>') ? output.slice(output.lastIndexOf('<channel|>') + 10) : output;
    const text = answer.replace(/\x1b\[[0-9;]*m/g, '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/ \[end of text\]\r?\n\s*$/, '').replaceAll('<|im_end|>', '').trim();
    if (!text) throw new Error('本机模型没有返回文字');
    return text;
  } finally { await rm(dir, { recursive: true, force: true }); }
}
export async function runFunASR(file, config, { signal } = {}) {
  for (const model of [config.modelPath, ...(config.provider === 'funasr-nano' ? [config.encoderPath] : [])]) if (!path.isAbsolute(model || '') || !(await stat(model)).isFile()) throw new Error('请选择有效的 FunASR 模型');
  const args = config.provider === 'funasr-nano' ? ['--enc', config.encoderPath, '-m', config.modelPath, '--chunk', '15'] : ['-m', config.modelPath];
  const directory = await mkdtemp(path.join(os.tmpdir(), 'beanpod-funasr-'));
  let output;
  try { const audio = await normalizeAudio(file, directory, { signal }); output = await runCLI(config.executable, [...args, '-a', audio], { signal, timeoutSeconds: config.timeoutSeconds }); }
  finally { await rm(directory, { recursive: true, force: true }); }
  const transcript = output.replaceAll('/sil', '').split(/\r?\n/).map(line => line.trim()).filter(line => line && !/^(\[paraformer\]|ggml_|gguf_|llama_|usage:|error:|warning:)/i.test(line)).join(' ');
  if (!transcript) throw new Error('本机模型没有识别出文字');
  return { transcript, segments: [] };
}
