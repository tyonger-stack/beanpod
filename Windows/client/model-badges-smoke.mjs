import { _electron } from 'playwright';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { waitForAppWindow } from './app-window-smoke.mjs';

const root = path.resolve(import.meta.dirname, '..');
const evidence = path.resolve(process.env.BEANPOD_TEST_EVIDENCE || path.join(root, '../.omo/evidence/model-badges'));
const before = process.env.BEANPOD_BADGES_BEFORE === '1';
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-badges-'));
const profile = path.join(temp, 'profile');
await fs.mkdir(profile);
await fs.mkdir(evidence, { recursive: true });
await fs.writeFile(path.join(profile, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', appearance: 'light', autoProcess: false, analysisMode: 'cloudFirst' }));
const observations = [], errors = [];
let app, settings;
async function snapshot(name, ok, label) {
  await settings.locator('#translation-defaults-card').scrollIntoViewIfNeeded();
  const badges = await settings.evaluate(() => ['analysis-status', 'translation-model-status'].map(id => {
    const el = document.getElementById(id);
    return { id, text: el.textContent, ok: el.classList.contains('ok'), title: el.title, color: getComputedStyle(el).color, icon: getComputedStyle(el, ':before').content };
  }));
  await settings.screenshot({ path: path.join(evidence, name + '.png') });
  observations.push({ name, badges });
  await fs.writeFile(path.join(evidence, before ? 'before.json' : 'observations.json'), JSON.stringify(observations, null, 2));
  for (const badge of badges) {
    assert.equal(badge.ok, ok, name + ' ' + badge.id);
    assert.equal(badge.icon, JSON.stringify(ok ? '✓' : '!'), name + ' icon');
  }
  if (label) assert.equal(badges[0].text, label);
}
try {
  app = await _electron.launch({ args: [root], env: { ...process.env, BEANPOD_USER_DATA_DIR: profile, BEANPOD_LIBRARY_DIR: path.join(temp, 'library') } });
  const page = await waitForAppWindow(app);
  await page.evaluate(() => window.beanpod.openSettings('models'));
  settings = await waitForAppWindow(app, 'settings.html');
  settings.on('pageerror', error => errors.push(error.message));
  await settings.waitForSelector('#translation-model-status');
  if (!before) {
    const protocol = await app.evaluate(async ({ net }) => Promise.all(['cloud/router.mjs', 'cloud/settings.mjs'].map(async resource => ({ resource, status: (await net.fetch('beanpod://app/' + resource)).status }))));
    assert.deepEqual(protocol, [{ resource: 'cloud/router.mjs', status: 200 }, { resource: 'cloud/settings.mjs', status: 404 }]);
    observations.push({ name: 'protocol-allowlist', protocol });
  }
  await settings.locator('[data-model-kind="analysisCloud"]').click();
  await settings.selectOption('#cloud-preset', 'minimax');
  await settings.fill('#cloud-model', 'MiniMax-M3.1');
  await settings.fill('#cloud-key', 'fixture-not-a-real-credential');
  await settings.click('#cloud-configure');
  await settings.waitForFunction(() => !document.getElementById('cloud-dialog').open);
  for (const theme of ['light', 'dark']) {
    await settings.click('#tab-general');
    await settings.click(`[data-appearance="${theme}"]`);
    await settings.waitForFunction(value => document.querySelector(`[data-appearance="${value}"]`).getAttribute('aria-pressed') === 'true', theme);
    assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), theme);
    await settings.emulateMedia({ colorScheme: theme });
    await settings.waitForFunction(value => matchMedia('(prefers-color-scheme: dark)').matches === (value === 'dark'), theme);
    await settings.click('#tab-models');
    await snapshot(`${before ? 'before' : 'after'}-cloud-first-${theme}`, !before, '已配置');
  }
  if (!before) {
    await settings.locator('[data-model-kind="analysisCloud"]').click();
    await settings.check('#cloud-clear-key');
    await settings.click('#cloud-configure');
    await settings.waitForFunction(() => !document.getElementById('cloud-dialog').open);
    await snapshot('missing-cloud-key-dark', false, '缺少服务密钥');
    await settings.click('#analysis-route-segments [data-value="local"]');
    await settings.waitForFunction(async () => (await window.beanpod.getSettings()).analysisMode === 'local');
    await snapshot('local-unconfigured-dark', false, '还没选模型');
    await app.evaluate(({ ipcMain }) => {
      globalThis.badgeFixture = {
        models: { analysisLocal: { provider: 'llama', executable: '/fixture/llama', modelPath: '/fixture/qwen.gguf', model: 'Qwen3' } },
        runtime: { available: false, backendUsable: true, tools: [{ id: 'llama-completion', available: true }, { id: 'llama-mtmd-cli', available: false }], modelStatus: { analysisLocal: { configured: true, filesAvailable: true } } },
      };
      const original = ipcMain._invokeHandlers.get('settings:read');
      ipcMain.removeHandler('settings:read');
      ipcMain.handle('settings:read', async (...args) => {
        const value = await original(...args);
        return { ...value, models: { ...value.models, ...globalThis.badgeFixture.models } };
      });
      ipcMain.removeHandler('models:runtime');
      ipcMain.handle('models:runtime', () => globalThis.badgeFixture.runtime);
    });
    async function fixture(name, ok, label, change) {
      if (change) await app.evaluate(change);
      await settings.reload();
      await settings.waitForSelector('#translation-model-status');
      await settings.waitForFunction(() => document.getElementById('runtime-ready').textContent === '需要配置');
      await snapshot(name, ok, label);
    }
    await fixture('fixture-local-text-ready-dark', true, '文件已就绪');
    await settings.click('#analysis-route-segments [data-value="cloudFirst"]');
    await settings.waitForFunction(() => document.getElementById('analysis-status').textContent === '本机备用已就绪');
    await snapshot('fixture-cloud-first-local-fallback-dark', true, '本机备用已就绪');
    await settings.click('#analysis-route-segments [data-value="local"]');
    await settings.waitForFunction(async () => (await window.beanpod.getSettings()).analysisMode === 'local');
    await fixture('fixture-missing-files-dark', false, '模型或程序缺失', () => { globalThis.badgeFixture.runtime.modelStatus.analysisLocal.filesAvailable = false; });
    await fixture('fixture-runtime-unavailable-dark', false, '运行环境未就绪', () => {
      globalThis.badgeFixture.runtime.modelStatus.analysisLocal.filesAvailable = true;
      globalThis.badgeFixture.runtime.tools[0].available = false;
    });
  }
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(evidence, before ? 'before-result.json' : 'result.json'), JSON.stringify({ invocation: `${before ? 'BEANPOD_BADGES_BEFORE=1 ' : ''}node Windows/client/model-badges-smoke.mjs`, status: 'PASS', platform: process.platform, artifact: root, observations, errors, limits: 'Actual Electron settings UI with isolated profile and a saved fixture MiniMax credential. Runtime scenarios prefixed fixture use controlled IPC inspection data. No live provider inference or Windows host verification.' }, null, 2));
  console.log('PASS model badges ' + (before ? 'original reproduction' : 'regression'));
} catch (error) {
  await fs.writeFile(path.join(evidence, 'failure.log'), error.stack || String(error));
  throw error;
} finally {
  await app?.close();
  await fs.rm(temp, { recursive: true, force: true });
}
