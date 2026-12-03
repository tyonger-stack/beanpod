import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink, copyFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { RecordingLibrary } from '../library/index.mjs';
import { waitForAppWindow } from './app-window-smoke.mjs';
const root = path.resolve(import.meta.dirname, '..');
const baseline = process.argv.includes('--baseline');
const out = path.resolve(root, '../.omo/evidence/caption-sync', baseline ? 'before' : 'after');
await mkdir(out, { recursive: true });
const profile = path.join(out, 'profile'), libraryPath = path.join(out, 'library-' + Date.now());
await mkdir(profile, { recursive: true });
await writeFile(path.join(profile, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', appearance: 'light', autoProcess: false }));
await writeFile(path.join(profile, 'workbench.json'), JSON.stringify({ welcome: true, http: false }));
const wav = Buffer.alloc(44 + 20 * 32000);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
for (let i = 0; i < 320000; i++) if ((i / 16000 >= 11.5 && i / 16000 < 11.8) || (i / 16000 >= 13 && i / 16000 < 14)) wav.writeInt16LE(Math.round(3000 * Math.sin(i * Math.PI / 20)), 44 + i * 2);
const audio = path.join(out, 'timed-tone.wav'); await writeFile(audio, wav);
const library = new RecordingLibrary(libraryPath);
const item = await library.importAudio(audio, { title: '字幕时钟验证', duration: 20 });
const segments = [{ start: 2, end: 4, text: '你好，听到我说话吗？' }, { start: 8, end: 10, text: '是不是有点慢？' }, { start: 11, end: 15, text: '那现在已经十秒钟，应该可以了吧？' }, { start: 16, end: 18, text: '你好。' }];
await library.update(item.id, { segments, transcript: segments.map(s => s.text).join('\n') });
let appRoot = root;
if (baseline) {
  appRoot = path.join(out, 'baseline-app'); await mkdir(path.join(appRoot, 'client'), { recursive: true });
  for (const entry of await readdir(root)) if (entry !== 'client') await symlink(path.join(root, entry), path.join(appRoot, entry)).catch(e => { if (e.code !== 'EEXIST') throw e; });
  for (const entry of await readdir(path.join(root, 'client'), { withFileTypes: true })) {
    const source = path.join(root, 'client', entry.name), target = path.join(appRoot, 'client', entry.name);
    if (entry.isFile()) await copyFile(source, target); else await symlink(source, target).catch(e => { if (e.code !== 'EEXIST') throw e; });
  }
  for (const name of ['transcript-pane.mjs', 'transcript-playback.mjs', 'library-view.mjs', 'app-menu.mjs']) await writeFile(path.join(appRoot, 'client', name), execFileSync('git', ['show', 'HEAD:Windows/client/' + name], { cwd: root }));
}
const app = await electron.launch({ args: [appRoot, '--mute-audio'], env: { ...process.env, BEANPOD_USER_DATA_DIR: profile, BEANPOD_LIBRARY_DIR: libraryPath } });
let page; const checks = [];
try {
  page = await waitForAppWindow(app); page.setDefaultTimeout(10000);
  await page.waitForFunction(() => window.beanpodUI?.state.items.length);
  await page.click('#show-library'); await page.locator('#list').getByText('字幕时钟验证', { exact: true }).first().click(); await page.click('#tab-transcript');
  await page.waitForFunction(() => document.querySelector('#player').readyState >= 1);
  await page.evaluate(() => window.beanpodUI.playback.playAt(12));
  await page.waitForFunction(() => document.querySelector('#player').currentTime > 12.05);
  await page.evaluate(() => document.querySelector('#player').pause());
  const capture = () => page.evaluate(() => ({ time: document.querySelector('#player').currentTime, paused: document.querySelector('#player').paused, index: document.querySelector('[aria-current=true].transcript-sentence')?.dataset.index ?? null, spoken: document.querySelector('.transcript-sentence[data-index="2"] .sentence-spoken')?.textContent || '' }));
  const initial = await capture(); checks.push({ scenario: 'screenshot sentence at media time 12', ...initial });
  assert.equal(initial.index, '2'); assert.equal(initial.spoken.length > 0, baseline);
  if (!baseline) {
    const background = await page.locator('.transcript-sentence[data-index="2"]').evaluate(row => getComputedStyle(row).backgroundColor);
    assert.notEqual(background, 'rgba(0, 0, 0, 0)');
    checks.push({ scenario: 'untimed words retain visible sentence marker', background, pass: true });
  }
  await page.screenshot({ path: path.join(out, 'at-12.png') });
  if (!baseline) {
    await page.evaluate(() => { const p = document.querySelector('#player'); p.currentTime = 15.5; });
    await page.waitForFunction(() => !document.querySelector('[aria-current=true].transcript-sentence'));
    checks.push({ scenario: 'known silence clears active sentence', ...(await capture()) });
    const timed = { start: 11, end: 15, text: '那现在', words: [{ word: '那', start: 11.5, end: 11.8 }, { word: '现在', start: 13, end: 14 }] };
    await page.evaluate(async ({ id, timed }) => { await window.beanpod.update(id, { title: '字幕时钟验证', segments: [{ start: 0, end: 1, text: '起点' }, { start: 8, end: 10, text: '前句' }, timed], transcript: '起点\n前句\n那现在' }); await window.beanpodUI.select(id); }, { id: item.id, timed });
    await page.evaluate(() => window.beanpodUI.playback.playAt(11.55));
    await page.waitForFunction(() => document.querySelector('[data-index="2"] .sentence-spoken')?.textContent === '那');
    await page.evaluate(() => document.querySelector('#player').pause());
    const duringFirst = await capture(); assert.ok(duringFirst.time < 11.8);
    checks.push({ scenario: 'first word highlights during its audible interval', ...duringFirst });
    await page.evaluate(() => window.beanpodUI.playback.playAt(12));
    await page.waitForFunction(() => document.querySelector('[data-index="2"] .sentence-spoken')?.textContent === '那');
    await page.evaluate(() => document.querySelector('#player').pause()); checks.push({ scenario: 'measured word onset preserves completed prefix during gap', ...(await capture()) });
    await page.selectOption('#play-speed', '2');
    await page.evaluate(() => window.beanpodUI.playback.playAt(12.8));
    await page.waitForFunction(() => document.querySelector('[data-index="2"] .sentence-spoken')?.textContent === '那现在');
    await page.evaluate(() => document.querySelector('#player').pause()); const duringSecond = await capture(); assert.ok(duringSecond.time < 14);
    checks.push({ scenario: '2x highlights second word at onset while audio plays', ...duringSecond });
    await page.screenshot({ path: path.join(out, 'word-timing.png') });
    await page.evaluate(() => window.beanpodUI.playback.playAt(14.8, { index: 2, once: true }));
    await page.waitForFunction(() => document.querySelector('#player').paused && document.querySelector('#player').currentTime === 15);
    checks.push({ scenario: 'once stops at explicit end', ...(await capture()) });
    await page.evaluate(() => window.beanpodUI.playback.playAt(14.8, { index: 2, loop: true }));
    await page.waitForFunction(() => window.beanpodUI.playback.bound?.passes >= 2);
    await page.evaluate(() => { const p = document.querySelector('#player'); p.pause(); p.currentTime = 8.5; });
    await page.waitForFunction(() => !window.beanpodUI.playback.bound && document.querySelector('[aria-current=true]')?.dataset.index === '1');
    checks.push({ scenario: 'loop repeats and external seek clears loop', ...(await capture()) });
    const saved = await library.get(item.id); assert.deepEqual(saved.segments[2].words, timed.words);
    checks.push({ scenario: 'word timings survive persistence', pass: true });
  }
  const races = await page.evaluate(async () => {
    const player = document.querySelector('#player'), status = document.querySelector('#status');
    const { runAppMenu } = await import('./app-menu.mjs');
    const outcomes = [];
    for (const entry of ['icon', 'space', 'sentence', 'menu', 'source']) {
      player.pause(); player.load(); status.textContent = '';
      let pending;
      if (entry === 'icon') document.querySelector('#play-toggle').click();
      else if (entry === 'space') document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
      else if (entry === 'menu') pending = runAppMenu('play', { document });
      else pending = window.beanpodUI.playback.playAt(11);
      if (entry === 'source') player.load(); else player.pause();
      const error = pending ? await pending.then(() => '', error => error.name + ': ' + error.message) : '';
      await new Promise(resolve => setTimeout(resolve, 40));
      outcomes.push({ entry, error, banner: status.textContent });
    }
    return outcomes;
  });
  if (baseline) assert.ok(races.some(result => /interrupted|AbortError/.test(result.error + result.banner)));
  else assert.ok(races.every(result => !result.error && !result.banner), JSON.stringify(races));
  checks.push({ scenario: 'intentional play interruption at icon, space, sentence, menu and source', races });
  await writeFile(path.join(out, 'checks.json'), JSON.stringify({ pass: true, baseline, checks }, null, 2)); console.log(out);
} catch (error) {
  await page?.screenshot({ path: path.join(out, 'failure.png') });
  await writeFile(path.join(out, 'checks.json'), JSON.stringify({ pass: false, checks, error: String(error) }, null, 2)); throw error;
} finally { await app.close(); }
