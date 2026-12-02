import { _electron } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { extractAll } from '@electron/asar';

const root = path.resolve(import.meta.dirname, '..');
const artifact = path.resolve(process.env.BEANPOD_TEST_ASAR || root);
const out = process.env.BEANPOD_TEST_EVIDENCE ? path.resolve(process.env.BEANPOD_TEST_EVIDENCE) : await mkdtemp(path.join(os.tmpdir(), 'beanpod-startup-'));
await mkdir(out, { recursive: true });
// A test entry point imports the main module after installing a deterministic protocol gate.
// Extract identical packaged files because Node's ESM resolver cannot traverse another app's ASAR here.
let source = artifact;
if (artifact.endsWith('.asar')) {
  source = await mkdtemp(path.join(out, 'packaged-source-'));
  extractAll(artifact, source);
}
const entry = pathToFileURL(path.join(source, 'client/main.mjs')).href;
const legacy = process.env.BEANPOD_TEST_LEGACY === '1';
const results = [];

for (const mode of legacy ? ['slow'] : ['slow', 'retry']) {
  const fixture = await mkdtemp(path.join(out, mode + '-'));
  const profile = path.join(fixture, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', profession: '项目经理' }));
  await writeFile(path.join(profile, 'workbench.json'), JSON.stringify({ welcome: true }));
  await writeFile(path.join(fixture, 'package.json'), JSON.stringify({ main: 'main.mjs' }));
  await writeFile(path.join(fixture, 'main.mjs'), `import './gate.cjs';\nimport ${JSON.stringify(entry)};\n`);
  await writeFile(path.join(fixture, 'gate.cjs'), `
    const { protocol, app, Tray } = require('electron');
    const setContextMenu = Tray.prototype.setContextMenu;
    Tray.prototype.setContextMenu = function(menu) {
      global.startupTray = this;
      global.startupTrayMenu = menu;
      return setContextMenu.call(this, menu);
    };
    app.setPath('userData', process.env.STARTUP_PROFILE);
    const pending = new Promise(resolve => { global.releaseStartup = resolve; });
    const handle = protocol.handle.bind(protocol);
    protocol.handle = (name, serve) => handle(name, async request => {
      if (!global.startupIntercepted && new URL(request.url).pathname === '/native-shell.mjs') {
        global.startupIntercepted = true;
        await pending;
        if (process.env.STARTUP_MODE === 'retry') return new Response(null, {status:503});
      }
      return serve(request);
    });
  `);
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [fixture],
    env: { ...process.env, STARTUP_MODE: mode, STARTUP_PROFILE: profile, BEANPOD_LIBRARY_DIR: path.join(fixture, 'library') },
  });
  try {
    const page = await app.firstWindow();
    const blocked = await app.evaluate(async () => {
      for (let i = 0; i < 300 && !global.startupIntercepted; i++) await new Promise(r => setTimeout(r, 50));
      return Boolean(global.startupIntercepted);
    });
    assert.ok(blocked, 'shell request reached the gate');
    if (!legacy) await app.evaluate(({BrowserWindow, Menu}) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html'));
      const send = win.webContents.send.bind(win.webContents);
      global.startupCommands = [];
      win.webContents.send = (channel, ...args) => {
        if (channel === 'workbench:shortcut' && ['appMenu', 'recordingControl'].includes(args[0].type)) {
          global.startupCommands.push(args[0].action);
          // Count delivery of the recording action without touching the system microphone.
          if (args[0].type === 'recordingControl') return;
        }
        return send(channel, ...args);
      };
      global.startupTray.emit('double-click');
      global.startupTrayMenu.items.find(item => item.label === '开始录音').click();
      Menu.getApplicationMenu().getMenuItemById('app-menu-overview').click();
    });
    const visible = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html')).isVisible());
    const sidebarVisible = await page.locator('.sidebar').isVisible();
    assert.equal(visible, legacy);
    assert.equal(sidebarVisible, legacy);
    if (legacy) await page.screenshot({path: path.join(out, 'before-legacy.png')});
    await app.evaluate(() => global.releaseStartup());
    if (mode === 'retry') {
      await page.locator('#startup-error').waitFor();
      assert.equal(await page.locator('.sidebar').isVisible(), false);
      assert.deepEqual(await app.evaluate(() => global.startupCommands), []);
      await page.locator('#startup-error button').click();
    }
    await page.locator('.native-page-title').waitFor();
    await page.locator('#dashboard-link').waitFor({state:'attached'});
    assert.match(await page.locator('.overview-hero h1').innerText(), /早上好|中午好|下午好|晚上好/);
    assert.ok(await page.locator('.sidebar-nav #show-dictation').isVisible());
    const after = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html')).isVisible());
    assert.equal(after, true);
    const commands = legacy ? [] : await app.evaluate(() => global.startupCommands);
    if (!legacy) assert.deepEqual(commands, ['start', 'overview']);
    await page.screenshot({path: path.join(out, mode + '-overview.png')});
    results.push({mode, legacy, windowVisibleWhileBlocked:visible, oldInterfaceVisible:sidebarVisible, finalWindowVisible:after, deliveredCommands:commands});
  } finally { await app.close(); }
}
await writeFile(path.join(out, 'startup.json'), JSON.stringify(results, null, 2));
console.log(results);
