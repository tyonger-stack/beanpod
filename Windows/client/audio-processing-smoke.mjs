import { _electron as electron } from 'playwright';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.env.EVIDENCE_DIR || path.join(root, '.omo/evidence/microphone-processing'));
await mkdir(out, { recursive: true });
const profile = path.join(out, `profile-${Date.now()}`);
const app = await electron.launch({ args: [root, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], env: { ...process.env, BEANPOD_USER_DATA_DIR: profile, BEANPOD_LIBRARY_DIR: path.join(profile, 'library') } });
const observations = [];
try {
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.beanpod);
  const result = await page.evaluate(async () => {
    const { AudioCapture } = await import('./audio-capture.mjs');
    const keys = ['echoCancellation', 'noiseSuppression', 'autoGainControl'];
    const captures = [];
    for (const enabled of [true, false, 'mixed']) {
      const capture = new AudioCapture('microphone', () => {});
      await capture.open(undefined, Object.fromEntries(keys.map(key => [key, enabled === 'mixed' ? key === 'noiseSuppression' : enabled])));
      captures.push({ enabled, actual: capture.microphoneSettings, live: capture.destination.stream.getAudioTracks()[0].readyState });
      await capture.close();
      captures.at(-1).closed = capture.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended'));
    }
    return captures;
  });
  for (const capture of result) {
    for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) assert.equal(capture.actual[key], capture.enabled === 'mixed' ? key === 'noiseSuppression' : capture.enabled);
    assert.equal(capture.live, 'live'); assert.equal(capture.closed, true);
  }
  observations.push('PASS real Chromium fake microphone reports all three settings enabled and disabled, delivers live stream and closes');
  await page.evaluate(() => window.beanpod.openSettings('general'));
  let settings;
  for (let i = 0; i < 100; i++) { settings = app.windows().find(p => p.url().includes('settings.html')); if (settings) break; await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.ok(settings);
  await settings.waitForFunction(() => ['echoCancellation', 'noiseSuppression', 'autoGainControl'].every(key => document.querySelector(`#audio-${key}`)?.checked));
  for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) {
    await settings.locator(`#audio-${key}`).uncheck();
    await settings.waitForFunction(async key => (await window.beanpod.getSettings())[key] === false, key);
  }
  await settings.waitForFunction(async () => { const prefs = await window.beanpod.getSettings(); return ['echoCancellation', 'noiseSuppression', 'autoGainControl'].every(key => prefs[key] === false); });
  const saved = JSON.parse(await readFile(path.join(profile, 'preferences.json'), 'utf8'));
  for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) assert.equal(saved[key], false);
  const livePrefs = await page.evaluate(() => window.beanpod.capturePreferences());
  for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) assert.equal(livePrefs[key], false);
  observations.push('PASS settings controls persist booleans to disk and recording/dictation preference IPC returns new values');
  await settings.screenshot({ path: path.join(out, 'audio-preferences.png'), fullPage: true });
  await writeFile(path.join(out, 'native-capture.json'), JSON.stringify({ command: 'node client/audio-processing-smoke.mjs', observations, result, limitation: 'Chromium fake audio on macOS; no physical Windows microphone/speaker acoustic verification.' }, null, 2));
  console.log(observations.join('\n'));
} finally { await app.evaluate(({ app }) => app.exit()); }
