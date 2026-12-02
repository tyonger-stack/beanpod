import { _electron as electron } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import assert from 'node:assert/strict';
import { OggOpus } from '../protocol/ogg.mjs';
const root = path.resolve(import.meta.dirname, '..'), out = path.resolve(root, '../.omo/evidence/capture-device/device-live');
await mkdir(out, { recursive: true });
const source = path.join(out, 'tone.ogg');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4', '-ac', '1', '-c:a', 'libopus', '-b:a', '64k', '-vbr', 'off', '-frame_duration', '20', source]);
const sourceBytes = await readFile(source), packets = []; let offset = 0, partial = [];
while (offset < sourceBytes.length) {
  const count = sourceBytes[offset + 26], lacing = sourceBytes.subarray(offset + 27, offset + 27 + count); let body = offset + 27 + count;
  for (const size of lacing) { partial.push(sourceBytes.subarray(body, body + size)); body += size; if (size < 255) { packets.push(Buffer.concat(partial)); partial = []; } }
  offset = body;
}
const audioPackets = packets.slice(2, 202); assert.equal(audioPackets.length, 200); assert.ok(audioPackets.every(packet => packet.length === 160));
const chunk = OggOpus.muxPackets(audioPackets); await writeFile(path.join(out, 'device-chunk.ogg'), chunk);
const app = await electron.launch({ args: [root], env: { ...process.env, BEANPOD_USER_DATA_DIR: path.join(out, `profile-${Date.now()}`), BEANPOD_LIBRARY_DIR: path.join(out, `library-${Date.now()}`) } });
try {
  const page = await app.firstWindow(); await page.waitForFunction(() => document.getElementById('count').textContent.includes('0 条'));
  await app.evaluate(({ ipcMain, BrowserWindow }, bytes) => {
    globalThis.deviceLive = [];
    ipcMain.removeHandler('cloud:liveTranscribe'); ipcMain.handle('cloud:liveTranscribe', (_event, bytes) => {
      const wav = Buffer.from(bytes); if (wav.toString('ascii', 0, 4) !== 'RIFF') throw new Error('not WAV');
      let energy = 0; for (let i = 44; i < wav.length; i += 2) energy += (wav.readInt16LE(i) / 32768) ** 2;
      deviceLive.push({ bytes: wav.length, sampleRate: wav.readUInt32LE(24), rms: Math.sqrt(energy / ((wav.length - 44) / 2)) });
      return { text: '密盒实时音频已经解码并送入转写接口。' };
    });
    const contents = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('index.html')).webContents;
    contents.send('device:event', { type: 'state', connected: true });
    contents.send('device:event', { type: 'recording', recordingState: 'recording' });
    contents.send('device:event', { type: 'live-audio', bytes: Uint8Array.from(bytes), start: 0 });
  }, [...chunk]);
  await page.waitForFunction(() => document.getElementById('stage-caption').textContent.includes('已经解码'));
  await page.screenshot({ path: path.join(out, 'device-caption.png') });
  const observed = await app.evaluate(() => deviceLive);
  assert.equal(observed.length, 1); assert.equal(observed[0].sampleRate, 16000); assert.ok(observed[0].rms > .07 && observed[0].rms < .1); assert.ok(observed[0].bytes > 120000 && observed[0].bytes < 132000);
  await writeFile(path.join(out, 'result.json'), JSON.stringify({ invocation: 'node Windows/client/device-live-smoke.mjs', passed: true, packetCount: audioPackets.length, observed, scenarios: ['real FFmpeg encoded fixed 160-byte Opus packets remuxed through device Ogg mux', 'Chromium decodes Ogg and resamples to mono16k WAV with preserved sine energy', 'device live event reaches stage caption through ASR IPC'], limitation: 'Real codec and Electron UI, simulated device events and ASR response. Physical D3200 live radio and provider quality unverified.' }, null, 2));
} finally { await app.evaluate(({ app }) => app.exit()); }
