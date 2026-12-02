import { _electron } from 'playwright';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { waitForAppWindow } from './app-window-smoke.mjs';

const root = path.resolve(import.meta.dirname, '..');
const evidence = path.resolve(process.env.BEANPOD_TEST_EVIDENCE || path.join(root, '../.omo/evidence/settings-navigation'));
await fs.mkdir(evidence, { recursive: true });
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-settings-navigation-'));
const profile = path.join(temp, 'profile');
await fs.mkdir(profile);
await fs.writeFile(path.join(profile, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', appearance: 'light', dictationEnabled: false, autoProcess: false }));
const bootstrap = path.join(temp, 'background.mjs');
await fs.writeFile(bootstrap, `import {app, BrowserWindow} from 'electron';
import ${JSON.stringify(pathToFileURL(path.join(root, 'client/main.mjs')).href)};
BrowserWindow.prototype.show = function () {};
BrowserWindow.prototype.focus = function () {};
BrowserWindow.prototype.showInactive = function () {};
if (process.platform === 'darwin') app.dock.hide();
`);
const panes = [
  { id: 'general', label: '通用', control: '.appearance-options' },
  { id: 'dictation', label: '语音输入', control: '#dictation-enabled' },
  { id: 'models', label: '模型', control: '#model-runtime-card' },
  { id: 'vocabulary', label: '词库', control: '#vocabulary-form' },
  { id: 'connect', label: '连接', control: '#login-platforms' }
];
const report = { invocation: 'node Windows/client/settings-navigation-smoke.mjs', source: root, scenarios: [], errors: [] };
let app;
let page;
async function checkPane(pane, scenario) {
  await page.waitForFunction(id => document.querySelector('#' + id)?.hidden === false, pane.id);
  const state = await page.evaluate(() => ({
    selected: [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].map(tab => tab.getAttribute('aria-controls')),
    visible: [...document.querySelectorAll('[role="tabpanel"]')].filter(pane => !pane.hidden && getComputedStyle(pane).display !== 'none').map(pane => pane.id),
    focusable: [...document.querySelectorAll('[role="tab"]')].filter(tab => tab.tabIndex === 0).map(tab => tab.getAttribute('aria-controls')),
    title: document.title,
    windowTitle: document.querySelector('#settings-window-title').textContent,
    remembered: localStorage.getItem('settingsPane'),
    permissionPane: document.querySelector('#dictation-permission').closest('[role="tabpanel"]').id,
    permissionGroupHidden: document.querySelector('#mac-accessibility-settings')?.hidden,
    dictationPermissions: [...document.querySelectorAll('#dictation h2')].filter(heading => /^(权限|Permissions)$/.test(heading.textContent)).length
  }));
  assert.equal(state.permissionPane, 'general', scenario + ' macOS accessibility location');
  assert.equal(state.permissionGroupHidden, process.platform !== 'darwin', scenario + ' platform-specific accessibility visibility');
  assert.equal(state.dictationPermissions, 0, scenario + ' no permissions section in dictation');
  assert.deepEqual(state.selected, [pane.id], scenario + ' selected tab');
  assert.deepEqual(state.visible, [pane.id], scenario + ' visible pane');
  assert.deepEqual(state.focusable, [pane.id], scenario + ' focusable tab');
  assert.equal(state.title, pane.label, scenario + ' document title');
  assert.equal(state.windowTitle, pane.label, scenario + ' titlebar label');
  assert.equal(state.remembered, pane.id, scenario + ' remembered pane');
  assert.equal(await page.locator(pane.control).isVisible(), true, scenario + ' content control');
  report.scenarios.push({ scenario, pane: pane.id, passed: true, state });
}
try {
  app = await _electron.launch({
    args: [bootstrap],
    env: { ...process.env, BEANPOD_USER_DATA_DIR: profile, BEANPOD_LIBRARY_DIR: path.join(temp, 'library') },
    timeout: 45000
  });
  app.process().stderr.on('data', chunk => fs.appendFile(path.join(evidence, 'electron.log'), chunk));
  report.runtime = await app.evaluate(() => ({ platform: process.platform, electron: process.versions.electron, executable: process.execPath }));
  assert.equal(report.runtime.platform, process.platform);
  const main = await waitForAppWindow(app);
  for (const initial of panes) {
    await main.evaluate(id => window.beanpod.openSettings(id), initial.id);
    page = await waitForAppWindow(app, 'settings.html');
    page.on('pageerror', error => report.errors.push(error.message));
    await page.waitForSelector('#tab-general', { state: 'attached' });
    await checkPane(initial, 'new window deep link');
    for (const pane of panes) {
      await page.locator('#tab-' + pane.id).click();
      await checkPane(pane, 'click after ' + initial.id + ' open');
      await page.locator('#tab-' + pane.id).click();
      await checkPane(pane, 'repeat click after ' + initial.id + ' open');
      if (initial.id === 'general') {
        await page.screenshot({ path: path.join(evidence, pane.id + '.png') });
        if (pane.id === 'general' && process.platform === 'darwin') {
          await page.locator('#mac-accessibility-settings').scrollIntoViewIfNeeded();
          await page.screenshot({ path: path.join(evidence, 'accessibility-general.png') });
        }
      }
    }
    for (const pane of panes) {
      await main.evaluate(id => window.beanpod.openSettings(id), pane.id);
      await checkPane(pane, 'existing window deep link after ' + initial.id + ' open');
    }
    await page.close();
    page = undefined;
  }
  assert.deepEqual(report.errors, []);
  report.result = 'PASS';
  report.limit = 'Real Electron with hidden windows and isolated data. No native hardware or foreground desktop interaction tested.';
  console.log(JSON.stringify({ result: report.result, runtime: report.runtime, scenarios: report.scenarios.length, evidence }));
} catch (error) {
  report.windows = app ? await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(win => ({ url: win.webContents.getURL(), title: win.getTitle(), loading: win.webContents.isLoading() }))).catch(() => []) : [];
  report.result = 'FAIL';
  report.error = error.stack;
  await page?.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify(report, null, 2));
  await app?.close();
  await fs.rm(temp, { recursive: true, force: true });
}
