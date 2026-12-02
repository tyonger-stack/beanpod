import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { waitForAppWindow } from './app-window-smoke.mjs';
const root = path.resolve(import.meta.dirname, '..');
const out = path.resolve(root, '../.omo/evidence/model-port');
await mkdir(out, { recursive: true });
const userData = path.join(out, `profile-${Date.now()}`);
await mkdir(userData, { recursive: true });
await writeFile(path.join(userData, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', asrMode: 'cloud', analysisMode: 'cloud' }));
const requests = [];
const server = createServer(async (req, res) => {
  let body = ''; for await (const chunk of req) body += chunk;
  requests.push({ path: req.url, body, authenticated: req.headers.authorization === 'Bearer fixture-secret' });
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(req.url.endsWith('/models') ? { data: [{ id: 'asr-fixture' }] } : { choices: [{ message: { content: 'OK' } }] }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/v1`;
let app;
async function launch() {
  app = await electron.launch({ args: [root, `--user-data-dir=${userData}`], env: { ...process.env, BEANPOD_USER_DATA_DIR: userData, BEANPOD_LIBRARY_DIR: path.join(userData, 'library') } });
  const page = await waitForAppWindow(app);
  await page.evaluate(() => window.beanpod.openSettings('models'));
  const settings = await waitForAppWindow(app, 'settings.html');
  await settings.waitForFunction(() => document.querySelector('#asr-status').textContent !== '');
  return settings;
}
try {
  let settings = await launch();
  for (const [kind, model] of [['asrCloud', 'asr-fixture'], ['analysisCloud', 'llm-fixture']]) {
    await settings.locator(`[data-model-kind=${kind}]`).click();
    await settings.fill('#cloud-url', url); await settings.fill('#cloud-model', model); await settings.fill('#cloud-key', 'fixture-secret');
    await settings.click('#cloud-configure');
    await settings.waitForFunction(() => !document.querySelector('#cloud-dialog').open);
  }
  assert.equal(requests.length, 0);
  await settings.locator('#manual-model-options summary').click();
  await settings.locator('[data-test-model=asrCloud]').click();
  await settings.waitForFunction(() => document.querySelector('#settings-status').textContent.includes('模型列表包含'));
  await settings.locator('[data-test-model=analysisCloud]').click();
  await settings.waitForFunction(() => document.querySelector('#settings-status').textContent.includes('连接正常'));
  await settings.locator('#tab-general').click();
  await settings.selectOption('#note-language', 'English');
  await settings.waitForFunction(async () => (await window.beanpod.getSettings()).noteLanguage === 'English');
  await settings.selectOption('#profession', '教师');
  await settings.waitForFunction(async () => (await window.beanpod.getSettings()).profession === '教师');
  await settings.locator('#tab-vocabulary').click();
  await settings.fill('#correction-from', '豆苍'); await settings.fill('#correction-to', '密盒'); await settings.locator('#vocabulary-form button').click();
  await settings.waitForFunction(() => document.querySelector('#corrections').textContent.includes('豆苍 → 密盒'));
  await settings.screenshot({ path: path.join(out, 'vocabulary.png') });
  await app.evaluate(({ app }) => app.exit());
  settings = await launch();
  const restored = await settings.evaluate(() => window.beanpod.getSettings());
  assert.equal(restored.models.asrCloud.model, 'asr-fixture'); assert.equal(restored.models.analysisCloud.model, 'llm-fixture');
  assert.equal(restored.noteLanguage, 'English'); assert.equal(restored.profession, '教师');
  assert.deepEqual(restored.corrections, [{ from: '豆苍', to: '密盒' }]);
  assert.equal(restored.models.asrCloud.key, undefined);
  await settings.locator('#asr-engine-segments [data-value="system"]').click();
  await settings.locator('#check-system-speech').click();
  await settings.waitForFunction(() => !document.querySelector('#check-system-speech').disabled);
  if (!['win32','darwin'].includes(process.platform)) assert.equal(await settings.locator('#use-system-speech').isDisabled(), true);
  await settings.screenshot({ path: path.join(out, 'models.png') });
  const saved = JSON.parse(await readFile(path.join(userData, 'models.json'), 'utf8'));
  assert.equal(saved.asrCloud.key, undefined); assert.ok(saved.asrCloud.encryptedKey); assert.ok(!JSON.stringify(saved).includes('fixture-secret'));
  assert.ok(requests.every(request => request.authenticated));
  await writeFile(path.join(out, 'ui-result.json'), JSON.stringify({ invocation: 'node Windows/client/model-settings-smoke.mjs', result: 'PASS', observations: ['Separate model settings persist across process restart', 'Configure sends no data', 'Explicit ASR model discovery and LLM response tests reach loopback fixture', 'Language, profession and correction vocabulary persist', 'Settings renderer receives no secret key', 'Actual Electron safeStorage encrypts fixture keys on disk, services receive credentials after saved configuration'], userData, requests }, null, 2));
  console.log('PASS models/settings restart UI');
} finally { if (app) await app.evaluate(({ app }) => app.exit()).catch(() => {}); server.closeAllConnections(); server.close(); }
