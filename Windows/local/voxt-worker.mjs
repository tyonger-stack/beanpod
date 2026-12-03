import { parentPort, workerData } from 'node:worker_threads';
import { open, readFile, writeFile } from 'node:fs/promises';
import { processVoxtFile, VoxtStream } from '../client/voxt-dsp.mjs';
import { encodeWav, readMonoPCM } from '../client/pcm-wav.mjs';

const { input, output } = workerData;
const source = await open(input, 'r');
try {
  const info = await source.stat(), header = Buffer.alloc(12);
  await source.read(header, 0, 12, 0);
  if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Invalid normalized WAV');
  let data, rate;
  for (let at = 12; at + 8 <= info.size;) {
    const chunk = Buffer.alloc(8); await source.read(chunk, 0, 8, at);
    const size = chunk.readUInt32LE(4), start = at + 8;
    if (start + size > info.size) throw new Error('Truncated normalized WAV');
    if (chunk.toString('ascii', 0, 4) === 'fmt ') {
      if (size < 16) throw new Error('Invalid WAV format');
      const fmt = Buffer.alloc(16); await source.read(fmt, 0, 16, start);
      if (fmt.readUInt16LE(0) !== 1 || fmt.readUInt16LE(2) !== 1 || fmt.readUInt16LE(14) !== 16) throw new Error('Expected mono PCM16');
      rate = fmt.readUInt32LE(4);
    }
    if (chunk.toString('ascii', 0, 4) === 'data') data = { start, size };
    at = start + size + size % 2;
  }
  if (!data || rate !== 16000 || data.size % 2) throw new Error('Expected 16 kHz PCM WAV');
  if (data.size <= 300 * rate * 2) {
    const { samples } = readMonoPCM(await readFile(input));
    await writeFile(output, encodeWav([processVoxtFile(samples, rate)], rate));
    parentPort.postMessage({ mode: 'file', samples: samples.length });
  } else {
    const target = await open(output, 'w');
    try {
      const wav = Buffer.from(encodeWav([], rate)); wav.writeUInt32LE(36 + data.size, 4); wav.writeUInt32LE(data.size, 40);
      await target.writeFile(wav);
      const stream = new VoxtStream(rate), block = Buffer.alloc(8192);
      for (let at = 0; at < data.size;) {
        const length = Math.min(block.length, data.size - at);
        const { bytesRead } = await source.read(block, 0, length, data.start + at);
        if (bytesRead !== length) throw new Error('Truncated normalized PCM');
        const samples = Int16Array.from({ length: length / 2 }, (_, i) => block.readInt16LE(i * 2));
        const processed = stream.process(samples);
        for (let i = 0; i < processed.length; i++) block.writeInt16LE(processed[i], i * 2);
        await target.writeFile(block.subarray(0, length)); at += length;
      }
      parentPort.postMessage({ mode: 'stream', samples: data.size / 2 });
    } finally { await target.close(); }
  }
} finally { await source.close(); }
