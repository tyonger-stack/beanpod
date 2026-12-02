import { _electron as electron } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.env.EVIDENCE_DIR || path.resolve(root, '../.omo/evidence/system-audio-native');
await mkdir(out, { recursive: true });
const observations = [];
for (const legacy of [true, false]) {
  const app = await electron.launch({ args: [root, '--use-fake-device-for-media-stream'], env: { ...process.env, BEANPOD_LIBRARY_DIR: path.join(out, `library-${Date.now()}`) } });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => document.querySelector('#count').textContent.includes('0 条'));
    await app.evaluate(({ desktopCapturer, session, BrowserWindow }, legacy) => {
      globalThis.sourceCalls = 0;
      desktopCapturer.getSources = async () => { globalThis.sourceCalls++; return []; };
      if (legacy) session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
        globalThis.permissionDetails = { permission, details };
        callback(contents === BrowserWindow.getAllWindows()[0].webContents && details.requestingUrl === 'beanpod://app/index.html' && permission === 'media' && details.mediaTypes?.length > 0 && details.mediaTypes.every(type => type === 'audio'));
      });
    }, legacy);
    await page.selectOption('#capture-source', 'system');
    await page.click('#record');
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('操作失败'));
    const result = await app.evaluate(() => ({ sourceCalls: globalThis.sourceCalls, permissionDetails: globalThis.permissionDetails }));
    result.status = await page.locator('#status').textContent();
    assert.equal(result.sourceCalls, legacy ? 0 : 1);
    if (legacy) { assert.deepEqual(result.permissionDetails.details.mediaTypes, []); assert.match(result.status, /Permission denied/); }
    else assert.match(result.status, /Error starting capture/);
    observations.push({ scenario: legacy ? 'Legacy policy reproduces native denial before display handler' : 'Production armed native request reaches display handler', result });
    if (!legacy) {
      const denied = await page.evaluate(async () => {
        try { await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true }); return false; } catch { return true; }
      });
      assert.equal(denied, true);
      assert.equal(await app.evaluate(() => globalThis.sourceCalls), 1);
      observations.push({ scenario: 'Unarmed native request rejected without desktop enumeration', passed: true });
      const cameraDenied = await page.evaluate(async () => {
        window.beanpod.armSystemCapture(true);
        try { const stream = await navigator.mediaDevices.getUserMedia({ video: true }); stream.getTracks().forEach(t => t.stop()); return false; }
        catch { return true; }
        finally { window.beanpod.armSystemCapture(false); }
      });
      assert.equal(cameraDenied, true);
      observations.push({ scenario: 'Armed display intent does not authorize camera', passed: true });
      const microphone = await page.evaluate(async () => {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        const count = stream.getAudioTracks().length; stream.getTracks().forEach(t => t.stop()); return count;
      });
      assert.equal(microphone, 1);
      observations.push({ scenario: 'Main-frame native microphone permission preserved using fake hardware', passed: true });
      await page.evaluate(() => window.beanpod.armSystemCapture(true));
      const foreignDenied = await app.evaluate(async ({ BrowserWindow }) => {
        const other = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true } });
        try {
          await other.loadURL('beanpod://app/index.html');
          return await other.webContents.executeJavaScript(`navigator.mediaDevices.getDisplayMedia({audio:true,video:true}).then(s => {s.getTracks().forEach(t=>t.stop());return false},()=>true)`, true);
        } finally { other.destroy(); }
      });
      assert.equal(foreignDenied, true);
      assert.equal(await app.evaluate(() => globalThis.sourceCalls), 1);
      await page.evaluate(() => window.beanpod.armSystemCapture(false));
      observations.push({ scenario: 'Foreign webContents native capture rejected even with armed main frame', passed: true });
    }
  } finally { await app.evaluate(({ app }) => app.exit()); }
}
await writeFile(path.join(out, 'native-permission.json'), JSON.stringify({ command: 'node Windows/client/audio-permission-smoke.mjs', observations, limitation: 'desktopCapturer.getSources returns [] in test to avoid OS screen capture. Tests actual Chromium permission and production display handler, not Windows acoustic capture.' }, null, 2));
for (const entry of observations) console.log(`PASS ${entry.scenario}`);
