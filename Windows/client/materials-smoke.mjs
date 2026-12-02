import { _electron } from 'playwright';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { RecordingLibrary } from '../library/index.mjs';
const root = path.resolve(import.meta.dirname, '..');
const artifact = path.resolve(process.env.BEANPOD_TEST_ASAR || root);
const evidence = path.resolve(process.env.BEANPOD_TEST_EVIDENCE || path.join(root, '../.omo/evidence/materials-ui'));
await fs.mkdir(evidence, { recursive: true });
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-materials-'));
const profile = path.join(temp, 'profile');
await fs.mkdir(profile);
await fs.writeFile(path.join(profile, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', appearance: 'light', autoProcess: false }));
const library = new RecordingLibrary(path.join(temp, 'library'));
const fixtures = [
  { title: '今天的录音', duration: 60, days: 0 },
  { title: '十天前的录音', duration: 120, days: 10 },
  { title: '口述输入', duration: 999, origin: '语音输入', days: 0 },
  { title: '素材甲', duration: 999, source: 'https://example.com/a', origin: '课程 · @甲', days: 0 },
  { title: '素材乙', source: 'https://example.com/b', origin: '课程 · @乙', days: 0 },
  { title: '素材丙', source: 'https://other.example/video', origin: null, days: 0 }
];
for (const fixture of fixtures) {
  const item = await library.importNote('用于路由验证的本地测试资料', { title: fixture.title });
  fixture.id = item.id;
  await library.mutate(records => Object.assign(records.find(record => record.id === item.id), { ...fixture, date: (Date.now() - fixture.days * 86400000 - Date.UTC(2001, 0, 1)) / 1000 }));
}
const errors = [];
const app = await _electron.launch({ args: [artifact], env: { ...process.env, BEANPOD_USER_DATA_DIR: profile, BEANPOD_LIBRARY_DIR: path.join(temp, 'library') } });
let page;
try {
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => window.beanpodUI && document.querySelector('#overview-trend').childElementCount === 14);
  const welcome = page.locator('#welcome-skip');
  if (await welcome.isVisible()) await welcome.click();
  assert.equal(await page.locator('#overview-trend meter').count(), 14);
  assert.equal(await page.locator('#overview-trend meter').evaluateAll(meters => meters.reduce((sum, meter) => sum + meter.value, 0)), 180);
  await page.screenshot({ path: path.join(evidence, 'fourteen-days.png') });
  await page.click('#show-library');
  assert.equal(await page.locator('#list > button').count(), 2);
  assert.equal(await page.locator('#sidebar-count').textContent(), '2');
  await page.click('#show-materials');
  assert.equal(await page.locator('#list-title').textContent(), '素材库');
  assert.equal(await page.locator('#list > button').count(), 3);
  assert.equal(await page.locator('#sidebar-material-count').textContent(), '3');
  assert.deepEqual(await page.locator('#filter-material-platform option').evaluateAll(options => options.map(option => option.value)), ['', 'other.example', '课程']);
  await page.selectOption('#filter-material-platform', '课程');
  assert.equal(await page.locator('#list > button').count(), 2);
  await page.locator('#list > button').filter({ hasText: '素材甲' }).click();
  assert.equal(await page.inputValue('#title'), '素材甲');
  assert.equal(await page.evaluate(() => window.beanpodUI.state.selected.source), 'https://example.com/a');
  await page.screenshot({ path: path.join(evidence, 'materials-filtered.png') });
  await page.click('#show-library');
  assert.equal(await page.locator('#list > button').count(), 2);
  await page.evaluate(id => window.beanpodUI.select(id), fixtures[3].id);
  assert.equal(await page.locator('#list-title').textContent(), '素材库');
  assert.equal(await page.locator('#show-materials').getAttribute('class'), 'nav-selected');
  await page.selectOption('#filter-material-platform', 'other.example');
  assert.equal(await page.locator('#list > button').count(), 1);
  assert.match(await page.locator('#list').textContent(), /素材丙/);
  await page.evaluate(id => window.beanpodUI.select(id), fixtures[3].id);
  assert.equal(await page.inputValue('#filter-material-platform'), '');
  assert.equal(await page.locator('#list > button').count(), 3);
  await page.selectOption('#filter-material-platform', 'other.example');
  await page.locator('#list > button').click();
  await page.click('#trash-record');
  await page.waitForFunction(() => document.querySelector('#editor').hidden && document.querySelector('#list > button'));
  assert.equal(await page.inputValue('#filter-material-platform'), '');
  assert.equal(await page.locator('#list > button').count(), 2);
  await page.evaluate(() => window.beanpodI18n.setLanguage('en'));
  await page.waitForFunction(() => document.querySelector('#list-title').textContent === 'Materials');
  assert.equal(await page.locator('#filter-material-platform option').first().textContent(), 'All platforms');
  await page.screenshot({ path: path.join(evidence, 'materials-english.png') });
  assert.deepEqual(errors, []);
  const result = { invocation: 'node client/materials-smoke.mjs', artifact, result: 'PASS', profile, observations: ['14 real calendar bins include ten-day-old audio duration', 'Materials and dictation do not inflate recording chart', 'Recordings route excludes materials and dictation', 'Materials route and sidebar count include only source records', 'Two authors from one saved platform group together', 'URL-host fallback filters separately', 'Selection preserves actual source citation and auto-opens material route', 'English labels translate while saved platform names remain intact'], errors, screenshots: ['fourteen-days.png', 'materials-filtered.png', 'materials-english.png'], limit: 'Seeded local metadata only; no external media fetch or native Windows hardware exercised.' };
  await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} catch (error) {
  const snapshot = await page?.evaluate(() => ({ url: location.href, status: document.querySelector('#status')?.textContent, body: document.body.innerText, ready: Boolean(window.beanpodUI) })).catch(() => null);
  await fs.writeFile(path.join(evidence, 'failure.json'), JSON.stringify({ error: error.stack, errors, snapshot }, null, 2));
  await page?.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
  throw error;
} finally { await app.close(); await fs.rm(temp, { recursive: true, force: true }); }
