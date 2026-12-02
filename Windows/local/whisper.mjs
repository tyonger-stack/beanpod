import { runCLI } from './cli.mjs';
import { normalizeAudio } from './audio.mjs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export async function runWhisper(file, config, { signal } = {}) {
  if (signal?.aborted) throw new Error('请求已取消');
  for (const value of [config.executable, config.modelPath]) if (!path.isAbsolute(value || '') || !(await stat(value)).isFile()) throw new Error('请选择有效的本机程序和模型文件');
  const dir = await mkdtemp(path.join(tmpdir(), 'beanpod-whisper-'));
  try {
    const output = path.join(dir, 'result');
    const audio = await normalizeAudio(file, dir, { signal });
    await runCLI(config.executable, ['-m', config.modelPath, '-f', audio, '-l', 'auto', '-oj', '-of', output, '-np'], { signal, timeoutSeconds: config.timeoutSeconds || 300 });
    const data = JSON.parse(await readFile(output + '.json', 'utf8'));
    return parseWhisperResult(data);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export function parseWhisperResult(data) {
    if (!Array.isArray(data.transcription)) throw new Error('本机程序没有返回有效转写');
    const segments = data.transcription.map(item => {
      const start = item.offsets?.from / 1000, end = item.offsets?.to / 1000;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || typeof item.text !== 'string') throw new Error('本机转写时间戳格式不正确');
      return { start, end, text: item.text.trim() };
    });
    const transcript = segments.map(item => item.text).join(' ').trim();
    if (!transcript) throw new Error('本机转写没有识别出文字');
    if (segments.some((segment, index) => index && segment.start < segments[index - 1].start)) throw new Error('本机转写时间顺序不正确');
    return { transcript, segments };
}
