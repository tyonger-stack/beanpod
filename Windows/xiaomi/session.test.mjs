import test from 'node:test';
import assert from 'node:assert/strict';
import { XiaomiVoiceSession, XiaomiBluetoothClient } from './session.mjs';
function fixture() {
  const events = [], writes = [];
  const session = new XiaomiVoiceSession({ write: bytes => writes.push([...bytes]), onStart: name => events.push(['start', name]), onEnd: () => events.push(['end']), onSamples: samples => events.push(['audio', [...samples]]), onReady: name => events.push(['ready', name]), onError: error => events.push(['error', error.message]) });
  return { session, events, writes };
}
test('Xiaomi verified model negotiation, voice stream, release and resumed stream', async () => {
  const f = fixture();
  f.session.negotiate('RC003'); await Promise.resolve();
  assert.deepEqual(f.writes, [[10, 1, 0, 0, 3, 3]]);
  f.session.control([11, 1, 0, 2, 0, 0, 20]);
  f.session.control([8]); await Promise.resolve(); assert.deepEqual(f.writes.at(-1), [12, 0]);
  f.session.control([10, 2, 0, 0, 0x10, 0, 0]);
  f.session.control([4, 0, 2, 7]);
  f.session.audio([0]); assert.ok(f.events.at(-1)[1][0] > 0.1, 'sync predictor preserved at stream start');
  f.session.control([4, 0, 2, 7]); assert.equal(f.events.filter(e => e[0] === 'start').length, 1);
  f.session.control([0]); assert.equal(f.events.at(-1)[0], 'end');
  const length = f.events.length; f.session.audio([255]); assert.equal(f.events.length, length);
  f.session.control([8]); f.session.control([4, 0, 2, 8]); f.session.stop(); await Promise.resolve();
  assert.deepEqual(f.writes.at(-1), [13, 8]); assert.equal(f.events.at(-1)[0], 'end'); f.session.close();
});
test('unverified models, unsupported capabilities and codec fail without audio', () => {
  const f = fixture();
  assert.throws(() => f.session.negotiate('ARN9 RC001'), /不支持/);
  f.session.negotiate('RC001'); f.session.control([11, 1, 0, 1, 0, 0, 20]);
  assert.equal(f.session.ready, false); f.session.audio([255]); assert.equal(f.events.at(-1)[0], 'error');
  const g = fixture(); g.session.negotiate('RC001'); g.session.control([11, 1, 0, 2, 0, 0, 20]); g.session.control([4, 0, 1, 7]);
  assert.equal(g.session.ready, false); assert.equal(g.events.at(-1)[0], 'error'); g.session.close();
});


test('cancelled Xiaomi GATT completion cannot disconnect a newer selection', async () => {
  const gates = [], devices = [0, 1].map(index => {
    const device = new EventTarget(); device.disconnected = 0;
    device.gatt = { connect() { return new Promise(resolve => { gates[index] = resolve; }); }, disconnect() { device.disconnected++; } };
    return device;
  });
  let selected = 0;
  const client = new XiaomiBluetoothClient({ bluetooth: { requestDevice: async () => devices[selected++] } });
  const first = client.connect(); const rejected = assert.rejects(first, /已取消/);
  await Promise.resolve(); client.disconnect();
  const second = client.connect(); const secondRejected = assert.rejects(second, /fixture stop/);
  await Promise.resolve();
  gates[0]({}); await rejected;
  assert.equal(client.device, devices[1]); assert.equal(devices[1].disconnected, 0);
  gates[1]({ getPrimaryService() { throw new Error('fixture stop'); } }); await secondRejected;
  assert.equal(devices[1].disconnected, 1); client.disconnect();
});
