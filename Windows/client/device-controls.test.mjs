import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createECDH, hkdfSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { installDeviceController } from './device-controller.mjs';
import { checksum, encodeFrame, aesCTR } from '../protocol/index.mjs';

function setup(t, { library = {list:async()=>[]}, preferences = {}, wifiAdapter = null } = {}) {
  const ipcMain = new EventEmitter(), handlers = new Map();
  ipcMain.handle = (channel, fn) => { assert.equal(handlers.has(channel), false, 'duplicate IPC handler ' + channel); handlers.set(channel, fn); };
  ipcMain.removeHandler = channel => handlers.delete(channel);
  const webContents = new EventEmitter();
  webContents.mainFrame = { url: 'beanpod://app/index.html' };
  webContents.isDestroyed = () => false;
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  const f = { handlers, events: [], operations: [], deleted: [], activeFileID: 0, hold: false, reject: false, wrong: false, onControl: () => {} };
  const incoming = message => ipcMain.emit('beanpod:bluetooth', event, message);
  f.reply = (type, id, payload = [], status = 1) => {
    const raw = encodeFrame(type, id, payload);
    raw[0] = 9; raw[1] = 255; raw[4] = status;
    raw[raw.length - 1] = checksum(raw.subarray(0, -1));
    incoming({ type: 'data', bytes: [...raw] });
  };
  webContents.send = (channel, message) => {
    if (channel === 'device:event') { f.events.push(message); return; }
    incoming({ type: 'reply', id: message.id, ok: true });
    if (message.method !== 'write') return;
    const bytes = Buffer.from(message.bytes), type = bytes[5], id = bytes[6], payload = bytes.subarray(9, -1);
    if (type === 46) {
      const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
      const shared = ecdh.computeSecret(payload); f.key = Buffer.from(hkdfSync('sha256', shared, Buffer.from([1, 2, 3]), Buffer.from([1, 2, 3]), 32));
      f.reply(type, id, Buffer.concat([ecdh.getPublicKey(), shared]));
    } else if (type === 1 && id === 166) f.reply(type, id);
    else if (type === 1 && id === 1) f.reply(type, id, Buffer.concat([Buffer.from([1, 5, 0]), Buffer.from('04.92'), Buffer.from('fixture-serial'.padEnd(16,'\0')), Buffer.alloc(8)]));
    else if (type === 27 && id === 14) {
      const listing = Buffer.alloc(18); listing.writeUInt16LE(1); listing.writeUInt32LE(42, 2); listing.writeUInt32LE(60, 10); listing.writeUInt32LE(f.activeFileID, 14); f.reply(27, 14, listing);
    } else if (type === 26 && id === 16) { f.deleted.push(payload.readUInt32LE(0)); f.reply(26, 16); }
    else if (type === 26 && id === 5) f.reply(26, 5, [1, 4, 168, 192, 187, 1]);
    else if (type === 26 && id === 7) {
      const u32 = value => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };
      const file = payload.readUInt32LE(4), nonce = Buffer.alloc(16, 1), sessionNonce = Buffer.alloc(16, 2), key = Buffer.alloc(32, 3);
      f.reply(26, 7, Buffer.concat([u32(file), u32(498), nonce, aesCTR(f.key, sessionNonce, Buffer.concat([Buffer.from('soundcored3200'), key])), sessionNonce, Buffer.from([0])]));
      for (let sequence = 0; sequence < 3; sequence++) {
        const iv = Buffer.from(nonce); iv.writeUInt32BE(sequence * 10, 12);
        f.reply(26, 8, Buffer.concat([u32(sequence), Buffer.from([sequence === 1 ? 1 : 0]), aesCTR(key, iv, Buffer.alloc(160, sequence + 1)), Buffer.from([0])]));
      }
      f.reply(26, 10, Buffer.concat([Buffer.from([0]), u32(60), u32(file)]));
    }
    else if (type === 24 && id === 130) {
      f.operations.push(payload[0]); f.onControl();
      if (!f.hold) f.reply(type, id, [f.wrong ? (payload[0] + 1) % 3 : payload[0]], f.reject ? 0 : 1);
    }
  };
  f.invoke = (channel, ...args) => handlers.get(channel)(event, ...args);
  f.invokeUntrusted = channel => handlers.get(channel)({ sender: {}, senderFrame: {} });
  f.dispose = installDeviceController({ ipcMain, webContents, library, wifiAdapter, getPreferences: () => preferences, authorize(received) {
    if (received.sender !== webContents || received.senderFrame !== webContents.mainFrame) throw new Error('Unauthorized');
  } });
  t.after(f.dispose);
  return f;
}

test('device recording IPC returns acknowledged start, pause, resume and stop state', async t => {
  const f = setup(t);
  await f.invoke('device:connect');
  for (const [operation, recordingState] of [['start', 'recording'], ['pause', 'paused'], ['start', 'recording'], ['stop', 'idle']]) {
    assert.deepEqual(await f.invoke(`device:record-${operation}`), { recordingState });
  }
  assert.deepEqual(f.operations, [1, 2, 1, 0]);
});

test('device recording IPC waits for device ACK and rejects concurrent operations', async t => {
  const f = setup(t); await f.invoke('device:connect'); f.hold = true;
  const written = new Promise(resolve => { f.onControl = resolve; });
  let resolved = false;
  const recording = f.invoke('device:record-start').then(result => { resolved = true; return result; });
  await written;
  assert.equal(resolved, false);
  await assert.rejects(f.invoke('device:record-pause'), /其他操作/);
  await assert.rejects(f.invoke('device:list'), /其他操作/);
  assert.deepEqual(f.operations, [1]);
  f.reply(24, 130, [1]);
  assert.deepEqual(await recording, { recordingState: 'recording' });
});

for (const operation of ['start', 'pause', 'stop']) {
  for (const mode of ['reject', 'wrong']) test(`${operation} IPC rejects ${mode} ACK and reports disconnection`, async t => {
    const f = setup(t); await f.invoke('device:connect'); f[mode] = true;
    await assert.rejects(f.invoke(`device:record-${operation}`), /rejected command|acknowledgement/);
    assert.equal(f.events.at(-1).connected, false);
    await assert.rejects(f.invoke('device:record-start'), /先连接/);
  });

  test(`${operation} IPC requires authorization, connected state and no arguments`, async t => {
    const f = setup(t), channel = `device:record-${operation}`;
    await assert.rejects(f.invokeUntrusted(channel), /Unauthorized/);
    await assert.rejects(f.invoke(channel), /先连接/);
    await f.invoke('device:connect');
    await assert.rejects(f.invoke(channel, 1), /Invalid recording control arguments/);
    assert.deepEqual(f.operations, []);
  });
}

test('disconnect cancels pending recording IPC and dispose removes recording channels', async t => {
  const f = setup(t); await f.invoke('device:connect'); f.hold = true;
  const written = new Promise(resolve => { f.onControl = resolve; });
  const recording = f.invoke('device:record-start');
  const rejected = assert.rejects(recording, /disconnected|disposed|取消/);
  await written;
  await f.invoke('device:disconnect');
  await rejected;
  await assert.rejects(f.invoke('device:record-start'), /先连接/);
  f.dispose();
  for (const operation of ['start', 'pause', 'stop']) assert.equal(f.handlers.has(`device:record-${operation}`), false);
});

test('client preload exposes fixed recording control IPC with no forwarded arguments', async () => {
  const exposed = {}, calls = [], ipcRenderer = new EventEmitter();
  ipcRenderer.invoke = (...args) => { calls.push(args); return Promise.resolve({ recordingState: 'recording' }); };
  const source = await readFile(new URL('./preload.cjs', import.meta.url), 'utf8');
  vm.runInNewContext(source, { process:{platform:'win32'}, require(name) {
    assert.equal(name, 'electron');
    return { ipcRenderer, contextBridge: { exposeInMainWorld(name, api) { exposed[name] = api; } } };
  } });
  for (const [method, operation] of [['startDeviceRecording', 'start'], ['pauseDeviceRecording', 'pause'], ['stopDeviceRecording', 'stop']]) {
    assert.equal((await exposed.beanpod[method]('ignored')).recordingState, 'recording');
    assert.deepEqual(calls.at(-1), [`device:record-${operation}`]);
  }
  await exposed.beanpod.toggleTodo('record-id', 'todo-id');
  assert.deepEqual(calls.at(-1), ['library:toggleTodo', 'record-id', 'todo-id']);
  const events = [];
  const unsubscribe = exposed.beanpod.onDeviceEvent(message => events.push(JSON.parse(JSON.stringify(message))));
  for (const recordingState of ['recording', 'paused', 'idle']) ipcRenderer.emit('device:event', {}, { type: 'recording', recordingState, extra: 'discarded' });
  for (const recordingState of [null, 'unknown', 1]) ipcRenderer.emit('device:event', {}, { type: 'recording', recordingState });
  assert.deepEqual(events, ['recording', 'paused', 'idle'].map(recordingState => ({ type: 'recording', recordingState })));
  unsubscribe();
  assert.equal(ipcRenderer.listenerCount('device:event'), 0);
});

test('physical recording actions reach device events and invalid or disconnected notifications do not', async t => {
  const f = setup(t); await f.invoke('device:connect');
  await f.invoke('device:record-start');
  f.events.length = 0;
  for (const operation of [2, 1, 0]) f.reply(24, 130, [operation]);
  assert.deepEqual(f.events, ['paused', 'recording', 'idle'].map(recordingState => ({ type: 'recording', recordingState })));
  for (const payload of [[], [3], [0, 1]]) f.reply(24, 130, payload);
  f.reply(24, 130, [1], 0);
  assert.equal(f.events.length, 3);
  await f.invoke('device:disconnect');
  f.events.length = 0;
  f.reply(24, 130, [1]);
  assert.deepEqual(f.events, []);
});

test('recording command result preserves a newer physical notification after its ACK', async t => {
  const f = setup(t); await f.invoke('device:connect'); f.hold = true;
  const written = new Promise(resolve => { f.onControl = resolve; });
  const recording = f.invoke('device:record-start');
  await written;
  f.reply(24, 130, [1]);
  f.reply(24, 130, [0]);
  assert.deepEqual(await recording, { recordingState: 'idle' });
  assert.deepEqual(f.events.at(-1), { type: 'recording', recordingState: 'idle' });
});


test('device deletion verifies complete membership and refuses an active recording', async t => {
  const f = setup(t); await f.invoke('device:connect');
  await assert.rejects(f.invoke('device:delete', 99), /完整文件列表/);
  f.activeFileID = 42; await assert.rejects(f.invoke('device:delete', 42), /录音结束/);
  f.activeFileID = 0; assert.equal(await f.invoke('device:delete', 42), true);
  assert.deepEqual(f.deleted, [42]);
});
test('device synchronization skips a persistently imported serial and file identity', async t => {
  let imports = 0;
  const existing = { id: 100, origin: 'D3200 fixture-serial · 设备文件 42' };
  const f = setup(t, { library: { async list() { return [existing]; }, async importAudio() { imports++; } } });
  await f.invoke('device:connect');
  assert.deepEqual(await f.invoke('device:sync'), []);
  assert.equal((await f.invoke('device:download', 42)).alreadyImported, true);
  assert.equal(imports, 0);
});


test('device marks require a live file and suppress duplicate marks within two seconds', async t => {
  const f = setup(t); await f.invoke('device:connect');
  await assert.rejects(f.invoke('device:mark', 1), /当前不能/);
  await f.invoke('device:record-start'); f.activeFileID = 42;
  assert.deepEqual(await f.invoke('device:mark', 1), [1]);
  assert.deepEqual(await f.invoke('device:mark', 2), [1]);
  assert.deepEqual(await f.invoke('device:mark', 3), [1, 3]);
  await assert.rejects(f.invoke('device:mark', -1), /当前不能/);
});


test('device synchronization imports complete encrypted audio once and emits a keep-card item', async t => {
  const records = [];
  const library = { async list() { return records; }, async importAudio(source, metadata) {
    const bytes = await readFile(source); assert.equal(bytes.toString('ascii', 0, 4), 'OggS');
    const item = { id: 101, ...metadata }; records.push(item); return item;
  } };
  const f = setup(t, { library, preferences: { askKeep: true } });
  await f.invoke('device:connect');
  const imported = await f.invoke('device:sync');
  assert.equal(imported.length, 1); assert.equal(imported[0].askKeep, true); assert.deepEqual(imported[0].marks, [.02]);
  assert.equal(f.events.filter(event => event.type === 'imported').length, 1);
  assert.deepEqual(await f.invoke('device:sync'), []); assert.equal(records.length, 1);
});


test('Windows Wi-Fi preparation snapshots before join and cancellation restores exactly once', async t => {
  const calls = [], snapshot = { interfaceID: 'fixture', profile: 'office', ssid: 'Office', connected: true };
  const adapter = { async snapshot() { calls.push('snapshot'); return snapshot; }, async join(credentials, original) { assert.equal(original, snapshot); assert.match(credentials.ssid, /^WiFi-/); calls.push('join'); }, async restore(original) { assert.equal(original, snapshot); calls.push('restore'); } };
  const f = setup(t, { wifiAdapter: adapter }); await f.invoke('device:connect');
  const result = await f.invoke('device:wifi-prepare'); assert.equal(result.automatic, true);
  await f.invoke('device:wifi-cancel'); await f.invoke('device:wifi-cancel');
  assert.deepEqual(calls, ['snapshot', 'join', 'restore']);
});
test('failed Windows hotspot join still restores the original profile', async t => {
  const calls = [];
  const f = setup(t, { wifiAdapter: { async snapshot() { return { profile: 'office' }; }, async join() { calls.push('join'); throw new Error('join failed'); }, async restore() { calls.push('restore'); } } });
  await f.invoke('device:connect'); await assert.rejects(f.invoke('device:wifi-prepare'), /join failed/);
  assert.deepEqual(calls, ['join', 'restore']);
});
test('cancel during an outstanding Windows join restores after the join settles', async t => {
  const calls = []; let finishJoin;
  const joinStarted = new Promise(resolve => {
    finishJoin = { started: resolve };
  });
  const f = setup(t, { wifiAdapter: { async snapshot() { return { profile: 'office' }; }, join() { calls.push('join'); finishJoin.started(); return new Promise(resolve => { finishJoin.resolve = resolve; }); }, async restore() { calls.push('restore'); } } });
  await f.invoke('device:connect'); const prepare = f.invoke('device:wifi-prepare');
  const rejected = assert.rejects(prepare, /已取消/); await joinStarted;
  const cancel = f.invoke('device:wifi-cancel'); await Promise.resolve(); assert.deepEqual(calls, ['join']);
  finishJoin.resolve(); await cancel; await rejected; assert.deepEqual(calls, ['join', 'restore']);
});

test('device deletion is bound to listing serial and device ID, never local library ID', async t => {
  const f = setup(t); await f.invoke('device:connect');
  const listing = await f.invoke('device:list'); assert.ok(listing.serial);
  await assert.rejects(f.invoke('device:delete', {serial:'another-device',id:42}), /设备来源不符/);
  await assert.rejects(f.invoke('device:delete', {serial:listing.serial,id:999}), /完整文件列表/);
  f.activeFileID=42;await assert.rejects(f.invoke('device:delete', {serial:listing.serial,id:42}), /录音结束/);
  assert.deepEqual(f.deleted,[]);f.activeFileID=0;
  assert.equal(await f.invoke('device:delete',{serial:listing.serial,id:42}),true);assert.deepEqual(f.deleted,[42]);
});
