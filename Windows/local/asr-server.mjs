import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runTool } from '../workbench/tools.mjs';
import { createLlamaDiagnostics, executeLlamaRuntime, recordLlamaInference } from './llama-runtime.mjs';

let server, queue = Promise.resolve(), observation;
export const lastAsrDraft = () => observation;
export function stopAsrServer() {
  if (!server) return;
  clearTimeout(server.idle);
  server.controller.abort();
  server = undefined;
}

function startServer(runtime, config, key) {
  const controller = new AbortController();
  const token = randomUUID();
  const diagnostic = createLlamaDiagnostics();
  const args = ['-m', config.modelPath, '--mmproj', config.projectorPath, '-md', config.draftPath,
    '--spec-type', 'draft-dflash', '--spec-draft-n-max', '7', '-fa', 'on', '-c', '4096', '-np', '1',
    '--host', '127.0.0.1', '--port', '0', '--api-key', token, '--no-webui', '--no-warmup',
    ...runtime.args, '--spec-draft-ngl', runtime.backend === 'cpu' ? '0' : 'auto'];
  const instance = { key, controller, diagnostic, token };
  let recent = '';
  instance.ready = new Promise((resolve, reject) => {
    runTool(runtime.executable, args, {
      signal: controller.signal, timeout: 4 * 3600 * 1000, limit: 16 * 1024 * 1024,
      onStderr(chunk) {
        diagnostic.onStderr(chunk);
        recent = (recent + chunk).slice(-8192);
        const match = /listening on (http:\/\/127\.0\.0\.1:\d+)(?=[\s/])/i.exec(recent);
        if (match) resolve(match[1]);
      },
    }).then(() => reject(new Error('本机转写服务已退出')), reject).finally(() => {
      if (server === instance) stopAsrServer();
    });
  });
  return instance;
}

export function noteDraftFallback(config) {
  observation = { tier: config.draftTier, fallback: true };
}

function serverKey(runtime, config) {
  return JSON.stringify([runtime.executable, runtime.args, config.modelPath, config.projectorPath, config.draftPath]);
}

function keepServer(instance) {
  clearTimeout(instance.idle);
  instance.idle = setTimeout(() => { if (server === instance) stopAsrServer(); }, 90_000).unref?.();
}

export function warmDraftServer(config, { signal } = {}) {
  if (!config?.draftPath || !config?.serverPath || !config?.modelPath || !config?.projectorPath) return Promise.resolve(false);
  const job = queue.then(async () => {
    signal?.throwIfAborted();
    const serverConfig = { ...config, executable: config.serverPath };
    await executeLlamaRuntime(serverConfig, async runtime => {
      const key = serverKey(runtime, config);
      if (server?.key !== key) {
        stopAsrServer();
        server = startServer(runtime, config, key);
      }
      const instance = server;
      keepServer(instance);
      await instance.ready;
      return true;
    }, { kind: 'server', signal });
    return true;
  });
  queue = job.catch(() => {});
  return job;
}

export function transcribeWithDraft(wavPath, config, { signal } = {}) {
  const job = queue.then(async () => {
    signal?.throwIfAborted();
    const serverConfig = { ...config, executable: config.serverPath };
    const result = await executeLlamaRuntime(serverConfig, async runtime => {
      const key = serverKey(runtime, config);
      if (server?.key !== key) {
        stopAsrServer();
        server = startServer(runtime, config, key);
      }
      const instance = server;
      clearTimeout(instance.idle);
      const timeout = AbortSignal.timeout((config.timeoutSeconds || 300) * 1000);
      const request = signal ? AbortSignal.any([timeout, signal]) : timeout;
      const stop = () => { if (server === instance) stopAsrServer(); };
      request.addEventListener('abort', stop, { once: true });
      try {
        const address = await instance.ready;
        request.throwIfAborted();
        const data = (await readFile(wavPath, { signal: request })).toString('base64');
        const started = performance.now();
        const response = await fetch(address + '/v1/chat/completions', {
          method: 'POST', signal: request, redirect: 'error',
          headers: { Authorization: 'Bearer ' + instance.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: [{ role: 'system', content: '' }, { role: 'user', content: [{ type: 'input_audio', input_audio: { data, format: 'wav' } }] }],
            temperature: 0, max_tokens: 2048, cache_prompt: false,
          }),
        });
        if (!response.ok) throw new Error('本机 Qwen3-ASR 请求失败 HTTP ' + response.status);
        const body = await response.json();
        const choice = body.choices?.[0];
        const content = choice?.message?.content;
        if (choice?.finish_reason !== 'stop' || typeof content !== 'string' || !content.trim()) {
          throw new Error('草稿转写未返回完整结果');
        }
        const elapsedMs = Math.round(performance.now() - started);
        observation = { tier: config.draftTier, backend: runtime.backend, elapsedMs, proposed: body.timings?.draft_n ?? 0, accepted: body.timings?.draft_n_accepted ?? 0 };
        recordLlamaInference(runtime, { ...instance.diagnostic.result(), evalTokensPerSecond: body.timings?.predicted_per_second }, { modelPath: config.modelPath, elapsedMs });
        return content;
      } catch (error) {
        stop();
        throw error;
      } finally {
        request.removeEventListener('abort', stop);
        if (server === instance) keepServer(instance);
      }
    }, { kind: 'server', signal });
    return result.value;
  });
  queue = job.catch(() => {});
  return job;
}
