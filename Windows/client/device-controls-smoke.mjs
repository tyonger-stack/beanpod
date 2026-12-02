import { _electron as electron } from 'playwright';
import { createECDH, hkdfSync } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { aesCTR, checksum, encodeFrame } from '../protocol/index.mjs';
import { le16, le32 } from '../protocol/frame.mjs';
import { RecordingLibrary } from '../library/index.mjs';
const root = path.resolve(import.meta.dirname, '..');
const out = path.resolve(root, '../.omo/evidence/mac-parity/device-controls'); await mkdir(out, { recursive: true });
const directory = path.join(out, `library-${Date.now()}`);
const library = new RecordingLibrary(directory); const observations = [];
const app = await electron.launch({ args: [root], env: { ...process.env, BEANPOD_LIBRARY_DIR: directory } });
let page, key, buffer = Buffer.alloc(0), mode = 'complete', selected = [], writes = 0, disconnects = 0, gesture = false;
const fileID = 1700000000; const activeID = fileID + 1; const plain = Buffer.alloc(480, 0x78);
async function reply(type, id, payload = []) {
  const raw = encodeFrame(type, id, payload); raw[0] = 9; raw[1] = 255; raw[4] = 1; raw[raw.length - 1] = checksum(raw.subarray(0, -1));
  await page.evaluate(bytes => window.testNotify(bytes), Array.from(raw));
}
try {
  page = await app.firstWindow(); page.setDefaultTimeout(15000);
  await page.exposeFunction('testChoose', async active => {
    gesture = active;
    const id = await app.evaluate(({ BrowserWindow }) => new Promise(resolve => {
      BrowserWindow.getAllWindows()[0].webContents.emit('select-bluetooth-device', { preventDefault() {} }, [{ deviceId: 'simulated-d3200', deviceName: 'D3200 simulated' }], resolve);
    })); selected.push(id); return id;
  });
  await page.exposeFunction('testDisconnected', () => { disconnects++; });
  await page.exposeFunction('testWrite', async bytes => {
    assert.ok(bytes.length <= 20); buffer = Buffer.concat([buffer, Buffer.from(bytes)]);
    if (buffer.length < 9 || buffer.length < buffer.readUInt16LE(7)) return;
    const frame = buffer; buffer = Buffer.alloc(0); writes++;
    const type = frame[5], id = frame[6], payload = frame.subarray(9, -1);
    if (type === 46) {
      const ecdh = createECDH('prime256v1'); ecdh.generateKeys(); const shared = ecdh.computeSecret(payload);
      key = Buffer.from(hkdfSync('sha256', shared, Buffer.from([1,2,3]), Buffer.from([1,2,3]), 32));
      await reply(type, id, Buffer.concat([ecdh.getPublicKey(), shared]));
    } else if (type === 1 && id === 166) await reply(type, id);
    else if (type === 1) await reply(type, id, Buffer.concat([Buffer.from([1,5,0]), Buffer.from('04.92'), Buffer.alloc(16), le32(1000), le32(800)]));
    else if (type === 24 && id === 130) { await new Promise(resolve => setTimeout(resolve, 150)); await reply(type, id, payload); }
    else if (id === 14) await reply(27, 14, Buffer.concat([le16(2), le32(fileID), le32(0), le32(60), le32(activeID), le32(0), le32(60), le32(activeID)]));
    else if (id === 7) {
      const offset = payload.readUInt32LE(), fid = payload.readUInt32LE(4); assert.equal(fid, fileID);
      const nonce = Buffer.alloc(16,1), sn = Buffer.alloc(16,2), fk = Buffer.alloc(32,3);
      await reply(26,7,Buffer.concat([le32(fid),le32(0xffffffff),nonce,aesCTR(key,sn,Buffer.concat([Buffer.from('soundcored3200'),fk])),sn,Buffer.from([0])]));
      for (let seq = offset / 166; seq < 3; seq++) {
        if (mode === 'missing' && seq === 1) continue;
        const iv = Buffer.from(nonce); iv.writeUInt32BE(seq*10,12);
        await reply(26,8,Buffer.concat([le32(seq),Buffer.from([seq === 2 ? 1 : 0]),aesCTR(fk,iv,plain.subarray(seq*160,seq*160+160)),Buffer.from([0])]));
      }
      await reply(26,10,Buffer.concat([Buffer.from([0]),le32(60),le32(fid)]));
    }
  });
  await page.addInitScript(() => {
    const notify = new EventTarget(); notify.startNotifications = async () => notify;
    const device = new EventTarget(); device.id = 'simulated-d3200'; device.name = 'D3200 simulated';
    const write = { properties: { writeWithoutResponse: true }, writeValueWithoutResponse: bytes => window.testWrite(Array.from(bytes)) };
    const disconnect = () => { void window.testDisconnected(); };
    device.gatt = { connect: async () => ({ disconnect, getPrimaryService: async service => {
      if (service !== '020cf5da-0000-1000-8000-00805f9b34fb') throw new Error('Unexpected service');
      return { getCharacteristic: async id => id === 0x7777 ? write : notify };
    } }), disconnect };
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => {
      const id = await window.testChoose(navigator.userActivation.isActive);
      if (!id) throw new Error('Selection cancelled'); return device;
    } } });
    window.testNotify = bytes => { const array = Uint8Array.from(bytes); notify.value = new DataView(array.buffer); notify.dispatchEvent(new Event('characteristicvaluechanged')); };
  });
  await page.reload(); await page.click('#device-panel summary');
  await page.click('#device-connect'); await page.waitForSelector('#device-chooser:not([hidden])'); assert.equal(writes,0);
  await page.click('#device-cancel'); await page.waitForFunction(() => !document.getElementById('device-connect').disabled); assert.deepEqual(selected,['']); observations.push('PASS explicit chooser cancel connects to no device');
  async function connect() { await page.click('#device-connect'); await page.getByText('D3200 simulated',{exact:true}).click(); await page.waitForSelector('#device-files button'); }
  await connect();
  assert.equal(await page.locator('#device-recording-state').textContent(), '状态未知');
  for (const [operation, label] of [[1,'正在录音'],[2,'已暂停'],[0,'已停止']]) {
    await reply(24,130,Buffer.from([operation]));
    await page.waitForFunction(expected => document.getElementById('device-recording-state').textContent.includes(expected),label);
  }
  await reply(24,130,Buffer.from([9]));
  assert.match(await page.locator('#device-recording-state').innerText(), /已停止/);
  observations.push('PASS physical-button recording notifications update UI and malformed state does not replace confirmed state');
  for (const [id, label] of [['device-record-start', '正在录音'], ['device-record-pause', '已暂停'], ['device-record-start', '正在录音'], ['device-record-stop', '已停止']]) {
    if (await page.locator('#recording-stage').isVisible()) await page.click('#stage-collapse');
    const before = await page.locator('#device-recording-state').innerText();
    await page.click('#' + id); assert.equal(await page.locator('#device-record-start').isDisabled(),true);
    assert.equal(await page.locator('#device-recording-state').innerText(),before);
    await page.waitForFunction(expected => document.getElementById('device-recording-state').textContent.includes(expected),label);
    await page.waitForFunction(()=>!document.getElementById('device-record-start').disabled);
  }
  observations.push('PASS real renderer start, pause, resume and stop wait for simulated device ACK; controls disable while pending');
  assert.equal(gesture,true); assert.equal(await page.locator('#device-files button:disabled').count(),1); observations.push('PASS click retains gesture; explicit selection negotiates session and lists files; active file disabled');
  await assert.rejects(page.evaluate(id => window.beanpod.downloadDeviceFile(id), activeID), /仍在录制/); assert.equal((await library.list()).length,0); observations.push('PASS main process rejects active recording even if renderer invokes IPC directly');
  await page.locator(`#device-files button[data-id="${fileID}"]`).click(); await page.waitForFunction(() => document.getElementById('device-status').textContent.includes('已导入本机资料库'));
  let records = await library.list(); assert.equal(records.length,1); const first = records[0];
  assert.equal(first.duration,0.06); assert.deepEqual(first.marks,[0.04]); assert.equal(first.date,(fileID*1000-Date.UTC(2001,0,1))/1000); assert.notEqual(first.id,fileID);
  const audio = await readFile(await library.audioPath(first.id)); assert.equal(audio.subarray(0,4).toString(),'OggS'); observations.push('PASS verified complete encrypted download imports Ogg with fresh ID, device date, duration and marks');
  mode='missing'; await page.locator(`#device-files button[data-id="${fileID}"]`).click(); await page.waitForFunction(() => document.getElementById('device-status').textContent.includes('设备操作失败'));
  assert.equal((await library.list()).length,1); assert.deepEqual(await readFile(await library.audioPath(first.id)),audio); observations.push('PASS incomplete transfer imports nothing and preserves existing library audio');
  mode='complete'; await connect(); await page.locator(`#device-files button[data-id="${fileID}"]`).click(); await page.waitForFunction(() => document.getElementById('device-status').textContent.includes('已导入本机资料库'));
  records=await library.list(); assert.equal(records.length,2); assert.notEqual(records[0].audioFile,records[1].audioFile); observations.push('PASS repeat confirmed import creates separate audio rather than overwriting');
  const before = disconnects; await page.reload(); await page.waitForFunction(() => document.getElementById('count').textContent.includes('2 条'));
  assert.equal(await page.locator('#device-recording-state').textContent(), '状态未知'); assert.ok(disconnects>before); await assert.rejects(page.evaluate(()=>window.beanpod.listDeviceFiles()), /not ready/); observations.push('PASS reload cleans bridge and session; operations require fresh selection');
  await page.click('#device-panel summary'); await page.screenshot({path:path.join(out,'device-desktop.png')});
  await connect();
  await app.evaluate(({BrowserWindow}) => new Promise(resolve => { const window = BrowserWindow.getAllWindows()[0]; window.once('closed', resolve); window.close(); }));
  assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().length), 0);
  assert.equal(await app.evaluate(({ipcMain}) => ipcMain.listenerCount('beanpod:bluetooth')), 0);
  const newWindow = app.waitForEvent('window'); await app.evaluate(({app}) => app.emit('activate')); page = await newWindow; page.setDefaultTimeout(15000);
  await page.waitForFunction(() => document.getElementById('count').textContent.includes('2 条'));
  assert.equal(await app.evaluate(({ipcMain}) => ipcMain.listenerCount('beanpod:bluetooth')), 1);
  await assert.rejects(page.evaluate(() => window.beanpod.listDeviceFiles()), /not ready/);
  observations.push('PASS close disposes IPC without exception; reopening installs one bridge and requires fresh connection');
  await writeFile(path.join(out,'result.json'),JSON.stringify({invocation:'node Windows/client/device-controls-smoke.mjs',observations,directory,limitation:'Simulated Web Bluetooth and D3200 replies; physical BLE and Windows are unverified.'},null,2)); console.log(observations.join('\n'));
} catch(error) { console.error(error); if(page && !page.isClosed())console.error(await page.locator('body').innerText()); throw error; }
finally { await app.evaluate(({app})=>app.exit()); }
