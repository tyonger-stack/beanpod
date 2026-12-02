import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createWindowsWiFiAdapter, runWindowsWlan } from './windows-wifi.mjs';
test('Windows WLAN adapter validates saved connection before any switch', async () => {
  assert.equal(createWindowsWiFiAdapter({ platform: 'darwin' }), null);
  const calls = [], original = { interfaceID: '12345678-1234-1234-1234-123456789abc', connected: true, profile: 'Office saved profile', ssid: '办公室' };
  const adapter = createWindowsWiFiAdapter({ platform: 'win32', invoke: async payload => { calls.push(payload); return payload.action === 'join' ? { connected:true, interfaceID:original.interfaceID, localAddress:'192.168.4.2' } : original; } });
  const snapshot = await adapter.snapshot(); await adapter.join({ ssid: 'WiFi-123', password: 'password' }, snapshot); await adapter.restore(snapshot);
  assert.deepEqual(calls.map(call => call.action), ['snapshot', 'join', 'restore']);
  assert.equal(calls[2].snapshot.ssid, '办公室');
  await assert.rejects(createWindowsWiFiAdapter({ platform: 'win32', invoke: async () => ({...original, profile: ''}) }).snapshot(), /未切换/);
});
test('WLAN secret is sent only on stdin and is absent from process arguments and errors', async () => {
  let args, stdin = '';
  const invoke = runWindowsWlan({ action: 'join', password: 'never-log-this', ssid: 'fixture' }, { spawnProcess(command, argv, options) {
    args = argv; assert.ok(command.endsWith('powershell.exe')); assert.equal(options.windowsHide, true);
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {};
    child.stdin.on('data', bytes => { stdin += bytes; });
    setImmediate(() => { child.stderr.write('never-log-this'); child.emit('close', 1); }); return child;
  } });
  await assert.rejects(invoke, error => !error.message.includes('never-log-this'));
  assert.ok(!args.join(' ').includes('never-log-this')); assert.equal(JSON.parse(stdin).password, 'never-log-this');
});

test('WLAN join rejects an address from another interface or a missing DHCP address', async () => {
 const snapshot={interfaceID:'12345678-1234-1234-1234-123456789abc'};
 for(const result of [{connected:true,interfaceID:snapshot.interfaceID},{connected:true,interfaceID:'other',localAddress:'192.168.4.2'}]) {
   const adapter=createWindowsWiFiAdapter({platform:'win32',invoke:async()=>result});
   await assert.rejects(adapter.join({ssid:'fixture',password:'fixture-password'},snapshot),/IPv4/);
 }
});
