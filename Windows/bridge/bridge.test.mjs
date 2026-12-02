import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { WebBluetoothBridge } from './renderer.mjs';
import { BluetoothTransport, bindBluetoothIPC, installDeviceChooser } from './main.mjs';

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
class Target extends EventEmitter {
  addEventListener(type, fn) { this.on(type, fn); }
  removeEventListener(type, fn) { this.off(type, fn); }
}
function setup({ timeoutMs = 100, connect, write } = {}) {
  const chunks = [];
  const notify = new Target();
  notify.startNotifications = async () => notify;
  const characteristic = { properties: { writeWithoutResponse: true }, writeValueWithoutResponse: write || (async bytes => { chunks.push([...bytes]); }) };
  const device = new Target();
  device.id = 'chosen'; device.name = 'D3200';
  let disconnected = 0;
  const server = { disconnect() { disconnected++; }, async getPrimaryService(uuid) { assert.equal(uuid, '020cf5da-0000-1000-8000-00805f9b34fb'); return { async getCharacteristic(id) { return id === 0x7777 ? characteristic : notify; } }; } };
  device.gatt = { connect: connect || (async () => server), disconnect: () => server.disconnect() };
  let receive;
  const sent = [];
  const renderer = new WebBluetoothBridge({ timeoutMs, bluetooth: { requestDevice(options) { assert.equal(options.optionalServices.length, 1); return Promise.resolve(device); } }, send(message) { sent.push(message); receive?.(message); } });
  const main = new BluetoothTransport({ timeoutMs: timeoutMs + 100, send: message => { void renderer.receive(message); }, subscribe(fn) { receive = fn; return () => { receive = null; }; } });
  return { renderer, main, notify, device, server, chunks, sent, disconnected: () => disconnected };
}

test('explicit selection, subscription, copied notifications, sequential 20-byte writes', async () => {
  const f = setup();
  await assert.rejects(f.main.connect(), /Select a device/);
  assert.deepEqual(await f.renderer.selectDevice(), { id: 'chosen', name: 'D3200' });
  await f.main.connect();
  const data = []; f.main.onData(bytes => data.push(bytes));
  const backing = Uint8Array.of(99, 1, 2, 88);
  f.notify.emit('characteristicvaluechanged', { target: { value: new DataView(backing.buffer, 1, 2) } });
  backing[1] = 9;
  assert.deepEqual([...data[0]], [1, 2]);
  await Promise.all([f.main.write(Buffer.alloc(45, 1)), f.main.write(Buffer.alloc(21, 2))]);
  assert.deepEqual(f.chunks.map(chunk => chunk.length), [20, 20, 5, 20, 1]);
  assert.deepEqual(f.chunks.map(chunk => chunk[0]), [1, 1, 1, 2, 2]);
  await f.main.disconnect(); await f.main.disconnect(); f.main.dispose(); f.main.dispose();
  assert.equal(f.notify.listenerCount('characteristicvaluechanged'), 0);
  assert.equal(f.device.listenerCount('gattserverdisconnected'), 0);
});

test('user gesture calls requestDevice synchronously and cancellation rejects pending selection', async () => {
  const choice = deferred(); let called = false;
  const renderer = new WebBluetoothBridge({ bluetooth: { requestDevice() { called = true; return choice.promise; } }, send() {} });
  const selecting = renderer.selectDevice(); assert.equal(called, true);
  renderer.disconnect(); await assert.rejects(selecting, /cancelled/);
  choice.resolve({}); await Promise.resolve(); assert.equal(renderer.link, null);
});

test('late connect cannot resurrect a disconnected link', async () => {
  const gate = deferred(); const f = setup({ connect: () => gate.promise });
  await f.renderer.selectDevice();
  const connecting = f.main.connect();
  const rejected = assert.rejects(connecting, /disconnected/);
  await f.main.disconnect(); await rejected;
  gate.resolve(f.server); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.renderer.link, null); assert.ok(f.disconnected() >= 2);
  f.main.dispose();
});

test('write timeout rejects current and queued frames and removes notification listener', async () => {
  const f = setup({ timeoutMs: 15, write: () => new Promise(() => {}) });
  await f.renderer.selectDevice(); await f.main.connect();
  await Promise.all([assert.rejects(f.main.write([1]), /timed out/), assert.rejects(f.main.write([2]), /timed out|cancelled/)]);
  assert.equal(f.renderer.link, null); assert.equal(f.notify.listenerCount('characteristicvaluechanged'), 0);
  f.main.dispose();
});

test('physical link loss rejects pending write and prevents stale notifications', async () => {
  const f = setup({ write: () => new Promise(() => {}) });
  await f.renderer.selectDevice(); await f.main.connect();
  let notifications = 0; f.main.onData(() => notifications++);
  const writing = assert.rejects(f.main.write([1]), /disconnected/);
  f.device.emit('gattserverdisconnected'); await writing;
  f.notify.emit('characteristicvaluechanged', { target: { value: new DataView(new ArrayBuffer(1)) } });
  assert.equal(notifications, 0); f.main.dispose();
});

test('main timeout sends cleanup and drops malformed notifications', async () => {
  let receive; const sent = []; let data = 0;
  const transport = new BluetoothTransport({ timeoutMs: 15, send: message => sent.push(message), subscribe(fn) { receive = fn; return () => {}; } });
  transport.onData(() => data++);
  receive({ type: 'data', bytes: [256] }); receive({ type: 'data', bytes: [-1] });
  await assert.rejects(transport.connect(), /timed out/);
  assert.equal(sent.at(-1).method, 'disconnect'); assert.equal(data, 0);
  transport.dispose();
});

test('Electron IPC rejects other windows and child frames', async () => {
  const ipcMain = new EventEmitter(); const mainFrame = {};
  const webContents = { mainFrame, send() {} };
  const transport = bindBluetoothIPC({ ipcMain, webContents }); let data = 0;
  transport.onData(() => data++);
  const message = { type: 'data', bytes: [1] };
  ipcMain.emit('beanpod:bluetooth', { sender: {}, senderFrame: mainFrame }, message);
  ipcMain.emit('beanpod:bluetooth', { sender: webContents, senderFrame: {} }, message);
  assert.equal(data, 0);
  ipcMain.emit('beanpod:bluetooth', { sender: webContents, senderFrame: mainFrame }, message);
  assert.equal(data, 1);
  transport.dispose(); assert.equal(ipcMain.listenerCount('beanpod:bluetooth'), 0);
});

test('chooser requires known explicit ID and cancels cleanly', () => {
  const webContents = new EventEmitter(); let select; const results = [];
  const dispose = installDeviceChooser(webContents, (_, choose) => { select = choose; });
  webContents.emit('select-bluetooth-device', { preventDefault() {} }, [{ deviceId: 'a', deviceName: 'D3200' }], id => results.push(id));
  assert.deepEqual(results, []); select('unknown'); assert.deepEqual(results, []);
  select('a'); select('a'); assert.deepEqual(results, ['a']);
  webContents.emit('select-bluetooth-device', { preventDefault() {} }, [], id => results.push(id));
  dispose(); dispose(); assert.deepEqual(results, ['a', '']);
});

test('preload exposes fixed-channel messages without Electron event or extra fields', async () => {
  const { createBluetoothAPI } = await import('./preload.cjs');
  const ipc = new EventEmitter(); const sent = []; ipc.send = (...args) => sent.push(args);
  const api = createBluetoothAPI(ipc); const received = [];
  const stop = api.subscribe(message => received.push(message));
  ipc.emit('beanpod:bluetooth', { secret: true }, { type: 'request', id: 1, method: 'write', bytes: [1], secret: true });
  assert.deepEqual(received, [{ type: 'request', id: 1, method: 'write', bytes: [1] }]);
  assert.throws(() => api.send({ type: 'request', id: 1, method: 'connect' }), /Invalid/);
  assert.throws(() => api.send({ type: 'data', bytes: [1.5] }), /Invalid/);
  api.send({ type: 'data', bytes: [7], secret: true });
  assert.deepEqual(sent, [['beanpod:bluetooth', { type: 'data', bytes: [7] }]]);
  stop(); stop(); assert.equal(ipc.listenerCount('beanpod:bluetooth'), 0);
});

test('chooser refresh does not cancel selection and rejects IDs removed by refresh', () => {
  const contents = new EventEmitter(); const callbacks = []; const results = [];
  const dispose = installDeviceChooser(contents, (_, select) => callbacks.push(select));
  contents.emit('select-bluetooth-device', { preventDefault() {} }, [{ deviceId: 'a' }], id => results.push(['old', id]));
  contents.emit('select-bluetooth-device', { preventDefault() {} }, [{ deviceId: 'b' }], id => results.push(['new', id]));
  assert.deepEqual(results, []); callbacks[0]('a'); assert.deepEqual(results, []);
  callbacks[1]('b'); assert.deepEqual(results, [['new', 'b']]); dispose();
});

test('subscription failure closes the connection and allows a new selection', async () => {
  const f = setup(); f.notify.startNotifications = async () => { throw new Error('subscribe failed'); };
  await f.renderer.selectDevice(); await assert.rejects(f.main.connect(), /subscribe failed/);
  assert.equal(f.renderer.link, null); assert.equal(f.notify.listenerCount('characteristicvaluechanged'), 0);
  f.notify.startNotifications = async () => f.notify;
  await f.renderer.selectDevice(); await f.main.connect(); await f.main.disconnect(); f.main.dispose();
});

test('synchronous permission failure rejects cleanly and cleanup can repeat', async () => {
  const renderer = new WebBluetoothBridge({ bluetooth: { requestDevice() { throw new Error('User activation required'); } }, send() {} });
  await assert.rejects(renderer.selectDevice(), /User activation/);
  renderer.disconnect(); renderer.disconnect(); assert.equal(renderer.link, null);
});

test('selection timeout cancels the Electron chooser through authenticated IPC', async () => {
  const contents = new EventEmitter(); contents.mainFrame = {}; contents.send = () => {};
  const ipcMain = new EventEmitter();
  const transport = bindBluetoothIPC({ ipcMain, webContents: contents });
  let choose; const resolved = [];
  const disposeChooser = installDeviceChooser(contents, (_, select) => { choose = select; }, { timeoutMs: 1000 });
  const bridge = new WebBluetoothBridge({ timeoutMs: 5,
    send: message => ipcMain.emit('beanpod:bluetooth', { sender: contents, senderFrame: contents.mainFrame }, message),
    bluetooth: { requestDevice() { return new Promise((resolve, reject) => {
      contents.emit('select-bluetooth-device', { preventDefault() {} }, [{ deviceId: 'a' }], id => {
        resolved.push(id); if (id) resolve({ id }); else reject(new Error('Cancelled'));
      });
    }); } },
  });
  const first = bridge.selectDevice();
  await assert.rejects(bridge.selectDevice(), /still pending/);
  await assert.rejects(first, /timed out/);
  assert.deepEqual(resolved, ['']); choose('a'); assert.deepEqual(resolved, ['']);
  assert.equal(bridge.link, null); disposeChooser(); transport.dispose();
});

test('old connect completion preserves a new ready connection to the same device', async () => {
  const old = deferred(); let calls = 0;
  const f = setup({ connect: () => ++calls === 1 ? old.promise : Promise.resolve(f.server) });
  await f.renderer.selectDevice(); const first = assert.rejects(f.renderer.connect(), /disconnected/);
  f.renderer.disconnect(); await first;
  await f.renderer.selectDevice(); await f.renderer.connect();
  const before = f.disconnected(); old.resolve(f.server);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.disconnected(), before); assert.equal(f.renderer.link.state, 'ready');
  f.main.dispose();
});

test('dispose rejects pending work and unsubscribes even when IPC send throws', async () => {
  let destroyed = false; let unsubscribed = 0;
  const transport = new BluetoothTransport({ send() { if (destroyed) throw new Error('Object destroyed'); }, subscribe() { return () => unsubscribed++; } });
  const pending = assert.rejects(transport.connect(), /disposed/);
  destroyed = true;
  transport.dispose(); transport.dispose(); await pending;
  assert.equal(transport.closed, true); assert.equal(unsubscribed, 1); assert.equal(transport.pending.size, 0);
  await assert.rejects(transport.connect(), /disposed/);
});

test('previously selected device reconnects after link loss without another chooser', async () => {
  const f = setup();
  await f.renderer.selectDevice(); await f.main.connect();
  f.device.emit('gattserverdisconnected');
  assert.equal(f.renderer.link, null);
  await f.main.connect();
  assert.equal(f.renderer.link.state, 'ready');
  await f.main.write([1]); assert.deepEqual(f.chunks, [[1]]);
  await f.main.disconnect(); f.main.dispose();
});
