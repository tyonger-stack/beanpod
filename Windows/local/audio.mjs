import path from 'node:path';
import { open, stat } from 'node:fs/promises';
import { findTool, runTool } from '../workbench/tools.mjs';

export async function pcm16kMonoWav(file) {
  const info = await stat(file);
  if (info.size < 44) return null;
  const handle = await open(file, 'r');
  try {
    const header = Buffer.alloc(44);
    const { bytesRead } = await handle.read(header, 0, 44, 0);
    if (bytesRead < 44 || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') return null;
    if (header.readUInt16LE(20) !== 1 || header.readUInt16LE(22) !== 1 || header.readUInt32LE(24) !== 16000 || header.readUInt16LE(34) !== 16) return null;
    const dataBytes = header.readUInt32LE(40);
    if (dataBytes < 2 || dataBytes > info.size - 44) return null;
    return { duration: dataBytes / 32000 };
  } finally { await handle.close(); }
}

export async function normalizeAudio(file, directory, { signal } = {}) {
  const ffmpeg = await findTool('ffmpeg');
  const output = path.join(directory, 'input-16k.wav');
  await runTool(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', output], { signal, timeout: 300000 });
  return output;
}
