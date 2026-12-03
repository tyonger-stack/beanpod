import { _electron as electron } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = path.resolve(import.meta.dirname, '..'), out = path.resolve(root, '../.omo/evidence/capture-device/live');
await mkdir(out, { recursive: true });
const app = await electron.launch({ args: [root, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], env: { ...process.env, BEANPOD_USER_DATA_DIR: path.join(out, `profile-${Date.now()}`), BEANPOD_LIBRARY_DIR: path.join(out, `library-${Date.now()}`) } });
try {
  const page = await app.firstWindow(); await page.waitForFunction(() => document.getElementById('count').textContent.includes('0 条'));
  await app.evaluate(({ ipcMain }) => {
    globalThis.liveFixture = { enabled: false, requests: [] };
    ipcMain.removeHandler('settings:automation'); ipcMain.handle('settings:automation', () => ({ liveEnabled: liveFixture.enabled }));
    ipcMain.removeHandler('cloud:liveTranscribe'); ipcMain.handle('cloud:liveTranscribe', (_event, bytes) => {
      const b = Buffer.from(bytes);
      if (b.toString('ascii', 0, 4) !== 'RIFF' || b.readUInt32LE(24) !== 16000 || b.readUInt32LE(40) !== b.length - 44) throw new Error('Expected valid 16k WAV clip');
      liveFixture.requests.push({ bytes: b.length, sampleRate: b.readUInt32LE(24), channels: b.readUInt16LE(22) });
      return { text: '这是一段经过实时转写接口返回的字幕。' };
    });
  });
  await page.click('#record'); await page.locator('#recording-stage').waitFor({ state: 'visible' });
  await page.waitForTimeout(8500); assert.equal(await app.evaluate(() => liveFixture.requests.length), 0);
  await page.click('#stage-finish'); await page.locator('#keep-card').waitFor({ state: 'visible' }); await page.click('#keep-recording');
  await app.evaluate(() => { liveFixture.enabled = true; });
  await page.click('#record'); await page.locator('#recording-stage').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.getElementById('stage-caption').textContent.includes('经过实时转写接口'), { timeout: 15000 });
  await page.click('#stage-reading');
  assert.ok((await page.locator('#stage-transcript').innerText()).includes('实时转写接口'));
  await page.screenshot({ path: path.join(out, 'live-transcript.png') });
  await page.click('#stage-finish'); await page.locator('#keep-card').waitFor({ state: 'visible' }); await page.click('#keep-recording');
  const requests = await app.evaluate(() => liveFixture.requests);
  const firstWindow = 16000 * 2 * 1.2 + 44;
  const maxWindow = 16000 * 2 * 12 + 44;
  assert.ok(requests.length >= 1);
  assert.ok(requests[0].bytes <= firstWindow, 'first caption must be sent within about a second, not after an 8 second batch');
  assert.ok(requests.every(value => value.channels === 1 && value.sampleRate === 16000 && value.bytes <= maxWindow));
  await writeFile(path.join(out, 'result.json'), JSON.stringify({ invocation: 'node Windows/client/live-caption-smoke.mjs', passed: true, requests, scenarios: ['disabled captions send no audio to ASR', 'enabled captions send a short 16k mono WAV within the first second and revise it', 'ASR response reaches current caption and full transcript'], limitation: 'Real Electron PCM capture from Chromium synthetic microphone, simulated ASR IPC response. Provider accuracy and physical microphone are not tested.' }, null, 2));
} finally { await app.evaluate(({ app }) => app.exit()); }
