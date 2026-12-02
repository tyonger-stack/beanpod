import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { OggOpus } from './index.mjs';
const directory = fileURLToPath(new URL('./.omo/evidence/', import.meta.url));
mkdirSync(directory, { recursive: true });
function run(binary, args) {
  const result = spawnSync(binary, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', '-ac', '1', '-c:a', 'libopus', '-b:a', '64k', '-vbr', 'off', '-frame_duration', '20', `${directory}/source.ogg`]);
const source = readFileSync(`${directory}/source.ogg`), packets = [];
let offset = 0, pending = [];
while (offset < source.length) {
  assert.equal(source.subarray(offset, offset + 4).toString(), 'OggS');
  const count = source[offset + 26];
  const segments = source.subarray(offset + 27, offset + 27 + count);
  let body = offset + 27 + count;
  for (const length of segments) {
    pending.push(source.subarray(body, body + length)); body += length;
    if (length < 255) { packets.push(Buffer.concat(pending)); pending = []; }
  }
  offset = body;
}
const audio = packets.slice(2);
assert.ok(audio.length >= 100);
assert.ok(audio.every(packet => packet.length === 160));
const output = `${directory}/remuxed.ogg`;
writeFileSync(output, OggOpus.mux(Buffer.concat(audio)));
run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', output, '-f', 'f32le', '-ac', '1', '-ar', '48000', `${directory}/decoded.f32`]);
const decoded = readFileSync(`${directory}/decoded.f32`);
const duration = decoded.length / 4 / 48000;
assert.ok(Math.abs(duration - 2) < 0.05);
let energy = 0;
for (let i = 0; i < decoded.length; i += 4) energy += decoded.readFloatLE(i) ** 2;
const rms = Math.sqrt(energy / (decoded.length / 4));
assert.ok(rms > 0.07 && rms < 0.1);
const report = { scenario: 'FFmpeg encodes a real 2-second mono sine; protocol mux rewraps 160-byte Opus frames; FFmpeg decodes the result', command: 'node Windows/protocol/verify-audio.mjs', pass: true, packetCount: audio.length, duration, rms, output };
writeFileSync(`${directory}/audio-result.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report));
