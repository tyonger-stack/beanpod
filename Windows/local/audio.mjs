import path from 'node:path';
import { findTool, runTool } from '../workbench/tools.mjs';
export async function normalizeAudio(file, directory, { signal } = {}) {
  const ffmpeg = await findTool('ffmpeg');
  const output = path.join(directory, 'input-16k.wav');
  await runTool(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', output], { signal, timeout: 300000 });
  return output;
}
