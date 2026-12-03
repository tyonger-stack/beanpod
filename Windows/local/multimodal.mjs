import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { normalizeAudio, pcm16kMonoWav } from './audio.mjs';
import { runAcceleratedCLI } from './cli.mjs';
import { noteDraftFallback, transcribeWithDraft } from './asr-server.mjs';
import { findTool, runTool } from '../workbench/tools.mjs';
export function cleanMultimodalOutput(output, provider) {
  let text = output.replace(/\x1b\[[0-9;]*m/g, '').trim();
  if (provider === 'qwen-asr') {
    const start = text.indexOf('<asr_text>');
    if (start < 0) throw new Error('Qwen3-ASR 没有返回有效转写标签，请检查运行时与模型是否匹配');
    text = text.slice(start + 10).split('</asr_text>')[0].replaceAll('<|im_end|>', '');
  } else {
    if (text.includes('<channel|>')) text = text.slice(text.lastIndexOf('<channel|>') + 10);
    text = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/<\|(?:turn|channel)[^>]*>|<end_of_turn>/g, '');
  }
  if (!text.trim() || text.includes('Running in chat mode')) throw new Error('多模态引擎没有返回转写，请检查运行时版本');
  return text.trim();
}
export async function runMultimodal(file, config, { signal } = {}) {
  for (const model of [config.modelPath, config.projectorPath]) if (!path.isAbsolute(model || '') || !(await stat(model)).isFile()) throw new Error('请选择模型和匹配的 mmproj 文件');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-multimodal-'));
  try {
    const ready = await pcm16kMonoWav(file);
    const audio = ready ? file : await normalizeAudio(file, dir, { signal });
    const clipInfo = ready || await pcm16kMonoWav(audio);
    let clips;
    if (clipInfo && clipInfo.duration <= 25) clips = [audio];
    else {
      await runTool(await findTool('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', audio, '-f', 'segment', '-segment_time', '25', '-c:a', 'pcm_s16le', path.join(dir, 'clip-%06d.wav')], { signal, timeout: 300000 });
      clips = (await readdir(dir)).filter(name => /^clip-\d+\.wav$/.test(name)).sort().map(name => path.join(dir, name));
    }
    const parts = [];
    let useDraft = config.provider === 'qwen-asr' && config.draftPath && config.serverPath && config.draftEnabled !== false;
    for (const clip of clips) {
      if (useDraft) {
        try {
          const output = await transcribeWithDraft(clip, config, { signal });
          // Newer Qwen3-ASR chat templates return the decoded text separately from the language prefix.
          parts.push(output.includes('<asr_text>') ? cleanMultimodalOutput(output, config.provider) : output.trim());
          continue;
        } catch (error) {
          if (signal?.aborted) throw error;
          useDraft = false;
          noteDraftFallback(config);
        }
      }
      const args = ['-m', config.modelPath, '--mmproj', config.projectorPath, '--audio', clip, '-p', config.provider === 'qwen-asr' ? ' ' : 'Transcribe the audio verbatim in its original language. Use Simplified Chinese for Chinese speech. Output only the transcription.', '-n', '2048', '-c', '8192'];
      if (config.provider === 'gemma-asr') args.push('--jinja');
      const output = await runAcceleratedCLI(config, args, { signal, timeoutSeconds: config.timeoutSeconds || 300, kind: 'asr' });
      parts.push(cleanMultimodalOutput(output, config.provider));
    }
    if (!parts.length) throw new Error('音频没有可转写的内容');
    return { transcript: parts.join(' '), segments: [] };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
