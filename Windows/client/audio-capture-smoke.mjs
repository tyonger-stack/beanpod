import { _electron as electron } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.env.EVIDENCE_DIR || path.resolve(root, '../.omo/evidence/system-audio');
await mkdir(out, { recursive: true });
const libraryDir = path.join(out, `library-${Date.now()}`);
const profile = path.join(out, `profile-${Date.now()}`);
await mkdir(profile, { recursive: true });
await writeFile(path.join(profile, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', autoProcess: false }));
await writeFile(path.join(profile, 'workbench.json'), JSON.stringify({ welcome: true, http: false, watchClipboard: false }));
const app = await electron.launch({ args: [root], env: { ...process.env, BEANPOD_USER_DATA_DIR: profile, BEANPOD_LIBRARY_DIR: libraryDir } });
const observations = [];
try {
  const page = await app.firstWindow();
  await page.waitForFunction(() => document.querySelector('#count')?.textContent.includes('0 条'));
  assert.equal(await page.evaluate(async () => {
    try { await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true }); return 'allowed'; }
    catch { return 'denied'; }
  }), 'denied');
  observations.push('PASS unarmed native display capture denied');
  await page.evaluate(() => {
    window.fixture = { allContexts: [], streams: [], contexts: [], calls: [], failure: '', deferred: false };
    const NativeAudioContext = window.AudioContext;
    window.AudioContext = class extends NativeAudioContext {
      constructor(...args) { super(...args); fixture.allContexts.push(this); }
    };
    const tone = frequency => {
      const context = new AudioContext();
      const oscillator = context.createOscillator();
      oscillator.frequency.value = frequency;
      const gain = context.createGain(); gain.gain.value = 0.2;
      const destination = context.createMediaStreamDestination();
      oscillator.connect(gain).connect(destination); oscillator.start();
      fixture.contexts.push(context); fixture.streams.push(destination.stream);
      return destination.stream;
    };
    navigator.mediaDevices.getUserMedia = async options => {
      fixture.calls.push({ kind: 'microphone', options });
      if (fixture.failure === 'microphone') throw new Error('microphone denied');
      const stream = tone(440);
      const track = stream.getAudioTracks()[0];
      const settings = track.getSettings.bind(track);
      track.getSettings = () => ({ ...settings(), ...Object.fromEntries(Object.entries(options.audio).map(([key, value]) => [key, value.exact])) });
      return stream;
    };
    navigator.mediaDevices.getDisplayMedia = async options => {
      fixture.calls.push({ kind: 'system', options, active: navigator.userActivation.isActive });
      if (fixture.failure === 'system') throw new Error('system denied');
      const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 16;
      const video = canvas.captureStream(); fixture.streams.push(video);
      const stream = fixture.failure === 'silent' ? video : new MediaStream([...tone(880).getAudioTracks(), ...video.getVideoTracks()]);
      fixture.streams.push(stream);
      if (fixture.deferred) await new Promise(resolve => { fixture.resolve = resolve; });
      return stream;
    };
  });
  const idle = () => page.waitForFunction(() => document.querySelector('#record').textContent === '开始录音');
  const recording = () => page.locator('#recording-stage').waitFor({state:'visible'});
  const reset = () => page.evaluate(async () => {
    if (fixture.streams.some(s => s.getTracks().some(t => t.readyState !== 'ended'))) throw new Error('leaked input track');
    if (fixture.allContexts.some(c => !fixture.contexts.includes(c) && c.state !== 'closed')) throw new Error('leaked capture context');
    await Promise.all(fixture.contexts.map(c => c.close()));
    fixture.allContexts = [];
    fixture.streams = []; fixture.contexts = []; fixture.calls = []; fixture.failure = ''; fixture.deferred = false;
  });
  for (const mode of ['microphone', 'system', 'both']) {
    await page.selectOption('#capture-source', mode); await page.click('#record'); await recording();
    const calls = await page.evaluate(() => fixture.calls);
    assert.deepEqual(calls.map(c => c.kind), mode === 'both' ? ['system', 'microphone'] : [mode]);
    if (mode !== 'microphone') { assert.equal(calls[0].active, true); assert.deepEqual(calls[0].options, { audio: true, video: true }); assert.equal(await page.evaluate(() => fixture.streams.flatMap(s => s.getVideoTracks()).every(t => t.readyState === 'ended')), true); }
    await page.waitForTimeout(650); await page.click('#stage-finish');
    await page.waitForFunction(() => document.querySelector('#status').textContent === '录音已保存。');
    if (await page.locator('#keep-recording').isVisible()) await page.click('#keep-recording');
    await page.click('#show-library');
    await page.locator('#list > button').first().click();
    await page.waitForFunction(() => document.querySelector('#player').readyState >= 2);
    await page.evaluate(() => document.querySelector('#player').play());
    await page.waitForTimeout(100);
    assert.ok(await page.evaluate(() => document.querySelector('#player').currentTime > 0));
    await page.evaluate(() => document.querySelector('#player').pause());
    const records = JSON.parse(await readFile(path.join(libraryDir, 'library.json'), 'utf8'));
    assert.equal(records[0].origin, mode);
    if (mode === 'both') {
      const encoded = [...await readFile(path.join(libraryDir, records[0].audioFile))];
      const spectrum = await page.evaluate(async encoded => {
        const context = new AudioContext();
        const bytes = new Uint8Array(encoded).buffer;
        const buffer = await context.decodeAudioData(bytes);
        const data = buffer.getChannelData(0); const start = Math.floor(data.length / 3); const length = Math.min(8192, data.length - start);
        const magnitude = f => { let re = 0, im = 0; for (let i = 0; i < length; i++) { const a = 2 * Math.PI * f * i / buffer.sampleRate; re += data[start + i] * Math.cos(a); im += data[start + i] * Math.sin(a); } return Math.hypot(re, im) / length; };
        const result = { mic440: magnitude(440), system880: magnitude(880), off1500: magnitude(1500), channels: buffer.numberOfChannels }; await context.close(); return result;
      }, encoded);
      assert.ok(spectrum.mic440 > 0.03 && spectrum.system880 > 0.03 && spectrum.off1500 < 0.01);
      await writeFile(path.join(out, 'mixed-spectrum.json'), JSON.stringify(spectrum, null, 2));
    }
    await reset(); observations.push(`PASS ${mode} records playable audio, persists origin and closes all inputs`);
  }
  for (const failure of ['system', 'microphone', 'silent']) {
    await page.selectOption('#capture-source', 'both'); await page.evaluate(f => { fixture.failure = f; }, failure);
    await page.click('#record'); await idle(); await reset(); observations.push(`PASS ${failure} failure cleans up without fallback`);
  }
  await page.selectOption('#capture-source', 'system'); await page.evaluate(() => { fixture.deferred = true; });
  await page.click('#record'); await page.waitForFunction(() => !!fixture.resolve); await page.click('#record'); await idle();
  await page.evaluate(() => fixture.resolve()); await page.waitForTimeout(150); await reset(); observations.push('PASS cancellation stops late display tracks');
  await page.selectOption('#capture-source', 'both'); await page.click('#record'); await recording();
  await page.evaluate(() => document.querySelector('#player').play().catch(() => {}));
  assert.equal(await page.evaluate(() => document.querySelector('#player').paused), true);
  assert.equal(await page.evaluate(() => document.querySelector('#player').controls), false);
  observations.push('PASS app player paused and controls disabled during system capture');
  await page.waitForTimeout(400);
  await page.evaluate(() => fixture.streams.flatMap(s => s.getAudioTracks())[0].dispatchEvent(new Event('ended')));
  await idle(); await reset(); observations.push('PASS ended source stops and saves recording');
  await app.evaluate(({ ipcMain }) => {
    globalThis.saveHandler = ipcMain._invokeHandlers.get('library:saveCapture');
    ipcMain.removeHandler('library:saveCapture'); ipcMain.handle('library:saveCapture', () => { throw new Error('synthetic disk failure'); });
  });
  await page.click('#record'); await recording(); await page.waitForTimeout(400); await page.click('#stage-finish');
  await page.waitForFunction(() => document.querySelector('#record').textContent === '重试保存录音');
  await reset();
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('library:saveCapture'); ipcMain.handle('library:saveCapture', globalThis.saveHandler); });
  await page.click('#record'); await idle(); observations.push('PASS failed save retains encoded recording for retry');
  await page.evaluate(async () => {
    try { await window.beanpod.saveCapture(new Uint8Array([1]), 1, 'invalid'); throw new Error('accepted invalid mode'); }
    catch (error) { if (!error.message.includes('Invalid capture source')) throw error; }
  }); observations.push('PASS main rejects invalid source metadata');
  await page.screenshot({ path: path.join(out, 'audio-source.png') });
  await writeFile(path.join(out, 'audio-smoke.json'), JSON.stringify({ command: 'node Windows/client/audio-capture-smoke.mjs', observations, libraryDir, limitation: 'Real Electron synthetic media tests on macOS; Windows WASAPI loopback and physical microphone are unverified.' }, null, 2));
  console.log(observations.join('\n'));
} finally { await app.evaluate(({ app }) => app.exit()); }
