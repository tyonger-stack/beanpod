import { _electron as electron } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = path.resolve(import.meta.dirname, '..'), out = path.resolve(root, '../.omo/evidence/capture-device/xiaomi');
await mkdir(out, { recursive: true });
const libraryDir = path.join(out, `library-${Date.now()}`);
const app = await electron.launch({ args: [root], env: { ...process.env, BEANPOD_USER_DATA_DIR: path.join(out, `profile-${Date.now()}`), BEANPOD_LIBRARY_DIR: libraryDir } });
try {
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(document.querySelector('.xiaomi-controls')));
  await page.evaluate(() => {
    const uuid = n => `ab5e000${n}-5a21-4f05-bc7d-af01f617b664`;
    const characteristics = new Map();
    for (const n of [2, 3, 4]) {
      const c = new EventTarget(); c.properties = { writeWithoutResponse: true }; c.startNotifications = async () => c;
      c.writeValueWithoutResponse = async bytes => {
        fixture.writes.push([...bytes]);
        if (bytes[0] === 10) setTimeout(() => fixture.control([11, 1, 0, 2, 0, 0, 20]), 5);
      };
      characteristics.set(uuid(n), c);
    }
    const send = (n, bytes) => { const c = characteristics.get(uuid(n)); c.value = new DataView(Uint8Array.from(bytes).buffer); c.dispatchEvent(new Event('characteristicvaluechanged')); };
    const device = new EventTarget(); device.id = 'fixture-remote'; device.name = 'Xiaomi';
    device.gatt = { disconnect() {}, async connect() { return { async getPrimaryService(name) { return name === 'device_information' ? { async getCharacteristic() { return { async readValue() { return new DataView(new TextEncoder().encode('RC003').buffer); } }; } } : { async getCharacteristic(id) { return characteristics.get(id); } }; } }; } };
    window.fixture = { writes: [], control: bytes => send(4, bytes), audio: bytes => send(3, bytes) };
    navigator.bluetooth.requestDevice = async () => device;
    fixture.imported = []; document.addEventListener('beanpod-imported', event => fixture.imported.push(event.detail.id));
  });
  await page.evaluate(() => document.querySelector('.xiaomi-controls button').click());
  await page.waitForFunction(() => document.querySelector('.xiaomi-controls [role=status]').textContent.includes('已连接'));
  await page.evaluate(() => { fixture.control([8]); fixture.control([4, 0, 2, 1]); fixture.timer = setInterval(() => fixture.audio(Array(160).fill(0x11)), 20); });
  await page.locator('#recording-stage').waitFor({ state: 'visible' }); await page.waitForTimeout(1100);
  await page.click('#stage-mark');
  await page.evaluate(() => { clearInterval(fixture.timer); fixture.control([0]); });
  await page.waitForFunction(() => document.getElementById('stage-status').textContent === '已暂停');
  const clock = await page.locator('#stage-time').innerText(); await page.waitForTimeout(400); assert.equal(await page.locator('#stage-time').innerText(), clock);
  await page.screenshot({ path: path.join(out, 'remote-paused.png') });
  await page.evaluate(() => { fixture.control([8]); fixture.control([4, 0, 2, 2]); fixture.timer = setInterval(() => fixture.audio(Array(160).fill(0x22)), 20); });
  await page.waitForTimeout(500); await page.keyboard.press('Enter'); await page.evaluate(() => clearInterval(fixture.timer));
  await page.locator('#keep-card').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => fixture.imported.length), 0);
  await page.click('#keep-recording');
  await page.waitForFunction(() => fixture.imported.length === 1);
  const records = JSON.parse(await readFile(path.join(libraryDir, 'library.json'), 'utf8'));
  assert.equal(records.length, 1); assert.equal(records[0].origin, 'xiaomi'); assert.equal(records[0].marks.length, 1);
  const audio = await readFile(path.join(libraryDir, records[0].audioFile));
  assert.equal(audio.toString('ascii', 0, 4), 'RIFF'); assert.equal(audio.readUInt32LE(24), 16000); assert.equal(audio.readUInt32LE(40), audio.length - 44); assert.ok(audio.length > 32000);
  const writes = await page.evaluate(() => fixture.writes); assert.ok(writes.some(bytes => bytes[0] === 13 && bytes[1] === 2));
  await writeFile(path.join(out, 'result.json'), JSON.stringify({ invocation: 'node Windows/client/xiaomi-smoke.mjs', passed: true, scenarios: ['RC003 negotiation', 'hold/release pauses stage timer', 'resume preserves capture', 'mark persisted', 'Enter finishes even when stage button focused and sends ATVV stop', 'kept 16k mono WAV imports once'], libraryDir, bytes: audio.length, limitation: 'Electron UI with simulated WebBluetooth remote packets on macOS. Physical Xiaomi and Windows Bluetooth unverified.' }, null, 2));
} finally { await app.evaluate(({ app }) => app.exit()); }
