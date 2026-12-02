import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, hkdfSync } from 'node:crypto';
import { D3200Session } from './session.mjs';
import { aesCTR, checksum, encodeFrame } from '../protocol/index.mjs';
import { le16, le32 } from '../protocol/frame.mjs';

class Device {
  constructor(mode = 'normal') { this.mode = mode; this.pulls = []; this.plain = Buffer.alloc(mode.startsWith('segmented') ? 1600 : 480, 0x78); this.writes = []; }
  onData(fn) { this.data = fn; return () => { this.data = null; }; }
  onDisconnect(fn) { this.drop = fn; return () => { this.drop = null; }; }
  async connect() {}
  async disconnect() { this.disconnected = true; }
  reply(type, id, payload = [], status = 1) {
    const raw = encodeFrame(type, id, payload); raw[0] = 9; raw[1] = 255; raw[4] = status;
    raw[raw.length - 1] = checksum(raw.subarray(0, -1));
    for (let i = 0; i < raw.length; i += 17) this.data?.(raw.subarray(i, i + 17));
  }
  async write(bytes) {
    this.writes.push(bytes);
    const type = bytes[5], id = bytes[6], p = bytes.subarray(9, -1);
    if (type === 46) {
      if (this.mode === 'timeout') return;
      const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
      const shared = ecdh.computeSecret(p);
      this.key = Buffer.from(hkdfSync('sha256', shared, Buffer.from([1, 2, 3]), Buffer.from([1, 2, 3]), 32));
      this.reply(type, id, Buffer.concat([ecdh.getPublicKey(), this.mode === 'bad-key' ? Buffer.alloc(32) : shared]));
    } else if (type === 1 && id === 166) this.reply(type, id);
    else if (type === 1) this.reply(type, id, Buffer.concat([Buffer.from([1, 5, 0]), Buffer.from('04.92'), Buffer.alloc(16), le32(1000), le32(800)]));
    else if (type === 24 && id === 130) this.reply(type, id, p);
    else if (id === 14) {
      const page = p.readUInt16LE();
      const count = page === 0 || this.mode === 'repeat-page' ? 10 : 1;
      this.reply(27, 14, Buffer.concat([le16(count), ...Array.from({ length: count }, (_, i) => Buffer.concat([le32((this.mode === 'repeat-page' ? 0 : page * 10) + i + 1), le32(0), le32(60)])), le32(0), le32(0)]));
    } else if (id === 7) {
      const offset = p.readUInt32LE(), fid = p.readUInt32LE(4);
      this.pulls.push(offset);
      if (this.mode === 'disconnect') { this.drop(); return; }
      const nonce = Buffer.alloc(16, 1), sn = Buffer.alloc(16, 2), fk = Buffer.alloc(32, 3);
      this.reply(26, 7, Buffer.concat([le32(fid), le32(['unknown-size', 'segmented-unknown'].includes(this.mode) ? 0xffffffff : this.plain.length / 160 * 166), nonce, aesCTR(this.key, sn, Buffer.concat([Buffer.from('soundcored3200'), fk])), sn, Buffer.from([0])]));
      const end = this.mode.startsWith('segmented') ? offset / 166 + 1 : this.plain.length / 160;
      for (let seq = offset / 166; seq < end; seq++) {
        if (seq === 1 && (this.mode === 'missing' || (this.mode === 'resume' && this.pulls.length === 1))) continue;
        const iv = Buffer.from(nonce); iv.writeUInt32BE(seq * 10, 12);
        this.reply(26, 8, Buffer.concat([le32(seq), Buffer.from([seq === 2 ? 1 : 0]), aesCTR(fk, iv, this.plain.subarray(seq * 160, seq * 160 + 160)), Buffer.from([0])]));
      }
      this.reply(26, 10, Buffer.concat([Buffer.from([0]), le32(end * 20), le32(this.mode === 'wrong-done' ? 0 : fid)]));
    }
  }
}

for (const mode of ['normal', 'resume', 'unknown-size']) test(`encrypted download ${mode} returns ordered complete audio and Ogg`, async () => {
  const device = new Device(mode), session = new D3200Session(device);
  const info = await session.connect();
  assert.equal(info.firmware, '04.92'); assert.equal(info.usedKB, 200);
  const list = await session.listFiles(); assert.equal(list.complete, true); assert.equal(list.files.length, 11);
  const result = await session.downloadFile(42, mode === 'unknown-size' ? { audioBytes: device.plain.length } : {});
  assert.deepEqual(result.raw, device.plain); assert.equal(result.ogg.subarray(0, 4).toString(), 'OggS');
  assert.deepEqual(result.marks, [0.04]);
  assert.deepEqual(device.pulls, mode === 'resume' ? [0, 166] : [0]);
  await session.disconnect(); assert.equal(session.state, 'disconnected');
});
for (const [mode, message] of [['missing', /Incomplete/], ['wrong-done', /completion/], ['disconnect', /disconnected/]]) test(`${mode} rejects without returning partial Ogg`, async () => {
  const session = new D3200Session(new Device(mode)); await session.connect();
  await assert.rejects(session.downloadFile(42), message);
  assert.equal(session.state, 'disconnected');
});
test('handshake failure and timeout never become ready', async () => {
  for (const mode of ['bad-key', 'timeout']) {
    const session = new D3200Session(new Device(mode), { timeoutMs: 15 });
    await assert.rejects(session.connect(), mode === 'timeout' ? /timed out/ : /key exchange/);
    assert.equal(session.state, 'disconnected');
  }
});
test('repeated list page rejects instead of reporting complete', async () => {
  const session = new D3200Session(new Device('repeat-page')); await session.connect();
  await assert.rejects(session.listFiles(), /no progress/);
});
test('concurrent operations reject instead of stealing replies', async () => {
  const session = new D3200Session(new Device()); await session.connect();
  const first = session.listFiles();
  await assert.rejects(session.getDeviceInfo(), /busy/);
  await first;
  assert.equal(session.state, 'ready');
  await session.disconnect();
});
test('disconnect while connecting rejects pending connect', async () => {
  const device = new Device();
  let finishConnect;
  device.connect = () => new Promise(resolve => { finishConnect = resolve; });
  const session = new D3200Session(device);
  const connecting = session.connect();
  await new Promise(resolve => setImmediate(resolve));
  const rejected = assert.rejects(connecting, /disconnected/);
  await session.disconnect();
  finishConnect();
  await rejected;
  assert.equal(session.state, 'disconnected'); assert.equal(device.writes.length, 0);
});
test('download rejects wrong expected length and write failure', async () => {
  const device = new Device(), session = new D3200Session(device);
  await session.connect();
  await assert.rejects(session.downloadFile(42, { audioBytes: 160 }), /disagrees/);
  await session.connect();
  device.write = async () => { throw new Error('GATT write failed'); };
  await assert.rejects(session.getDeviceInfo(), /GATT write failed/);
  assert.equal(session.state, 'disconnected');
});
test('stalled download times out and disconnects without producing a file', async () => {
  const device = new Device(), session = new D3200Session(device, { timeoutMs: 15 });
  await session.connect();
  device.write = async () => {};
  await assert.rejects(session.downloadFile(42), /timed out/);
  assert.equal(session.state, 'disconnected'); assert.equal(device.disconnected, true);
});

test('unknown-length segmented transfer requires an authoritative total instead of returning its first segment', async () => {
  const device = new Device('segmented-unknown'), session = new D3200Session(device);
  await session.connect();
  await assert.rejects(session.downloadFile(42), /authoritative.*length/);
  assert.equal(session.state, 'disconnected');
});
for (const mode of ['segmented-known', 'segmented-unknown']) test(`${mode} continues ten pause segments to the complete recording`, async () => {
  const device = new Device(mode), session = new D3200Session(device);
  await session.connect();
  const result = await session.downloadFile(42, mode === 'segmented-unknown' ? { audioBytes: device.plain.length } : {});
  assert.deepEqual(result.raw, device.plain);
  assert.deepEqual(device.pulls, Array.from({ length: 10 }, (_, i) => i * 166));
  assert.equal(result.ogg.subarray(0, 4).toString(), 'OggS');
  await session.disconnect();
});
test('explicit resume ceiling still rejects an incomplete segmented transfer', async () => {
  const session = new D3200Session(new Device('segmented-known'), { maxResumes: 2 });
  await session.connect();
  await assert.rejects(session.downloadFile(42), /Incomplete/);
  assert.equal(session.state, 'disconnected');
});

test('recording controls acknowledge start, pause, resume and stop in order', async () => {
  const device = new Device(), session = new D3200Session(device);
  await session.connect();
  for (const [method, operation] of [['startRecording', 1], ['pauseRecording', 2], ['startRecording', 1], ['stopRecording', 0]]) {
    const reply = await session[method]();
    assert.equal(reply.matches(24, 130), true);
    assert.equal(reply.isSuccess, true);
    assert.equal(reply.payload[0], operation);
    assert.deepEqual([...device.writes.at(-1).subarray(5, 7)], [24, 130]);
    assert.deepEqual([...device.writes.at(-1).subarray(9, -1)], [operation]);
    assert.equal(session.state, 'ready');
  }
  await session.disconnect();
});

for (const [method, operation] of [['startRecording', 1], ['pauseRecording', 2], ['stopRecording', 0]]) {
  for (const failure of ['rejected', 'wrong-operation', 'empty', 'unrelated', 'disconnect', 'write-failure']) {
    test(`${method} rejects ${failure} instead of confirming recording control`, async () => {
      const device = new Device(), session = new D3200Session(device, { timeoutMs: 25 });
      await session.connect();
      device.write = async () => {
        if (failure === 'rejected') device.reply(24, 130, [operation], 0);
        else if (failure === 'wrong-operation') device.reply(24, 130, [(operation + 1) % 3]);
        else if (failure === 'empty') device.reply(24, 130);
        else if (failure === 'unrelated') device.reply(26, 6, [operation]);
        else if (failure === 'disconnect') device.drop();
        else throw new Error('GATT write failed');
      };
      const message = {
        rejected: /rejected command/,
        'wrong-operation': /acknowledgement/,
        empty: /acknowledgement/,
        unrelated: /timed out/,
        disconnect: /disconnected/,
        'write-failure': /GATT write failed/,
      }[failure];
      await assert.rejects(session[method](), message);
      assert.equal(session.state, 'disconnected');
      assert.equal(device.disconnected, true);
    });
  }

  test(`${method} requires readiness and cannot overlap another operation`, async () => {
    const device = new Device(), session = new D3200Session(device);
    await assert.rejects(session[method](), /not ready/);
    assert.equal(device.writes.length, 0);
    await session.connect();
    const list = session.listFiles();
    await assert.rejects(session[method](), /busy/);
    await list;
    assert.equal(device.writes.some(bytes => bytes[5] === 24 && bytes[6] === 130), false);
    await session.disconnect();
  });
}

test('pending recording control blocks other operations and explicit disconnect cancels it', async () => {
  const device = new Device(), session = new D3200Session(device);
  await session.connect();
  device.write = async () => {};
  const recording = session.startRecording();
  await assert.rejects(session.listFiles(), /busy/);
  await assert.rejects(session.pauseRecording(), /busy/);
  const rejected = assert.rejects(recording, /disconnected/);
  await session.disconnect();
  await rejected;
  assert.equal(session.state, 'disconnected');
  assert.equal(device.disconnected, true);
});

test('unrelated notifications cannot acknowledge a pending recording control', async () => {
  const device = new Device(), session = new D3200Session(device);
  await session.connect();
  let writeComplete;
  const written = new Promise(resolve => { writeComplete = resolve; });
  device.write = async () => {
    device.reply(26, 6, [1]);
    device.reply(24, 129, [1]);
    writeComplete();
  };
  let acknowledged = false;
  const recording = session.startRecording().then(reply => { acknowledged = true; return reply; });
  await written;
  assert.equal(acknowledged, false);
  device.reply(24, 130, [1]);
  assert.equal((await recording).payload[0], 1);
  assert.equal(acknowledged, true);
  await session.disconnect();
});

test('physical recording notifications update state without a pending command', async () => {
  const device = new Device(), states = [];
  const session = new D3200Session(device, { onRecordingState: state => states.push(state) });
  await session.connect();
  await session.startRecording();
  device.reply(24, 130, [2]);
  device.reply(24, 130, [1]);
  device.reply(24, 130, [0]);
  assert.deepEqual(states, ['recording', 'paused', 'recording', 'idle']);
  assert.equal(session.recordingState, 'idle');
  await session.disconnect();
  assert.equal(session.recordingState, null);
});

test('invalid, failed and stale recording notifications cannot alter current state', async () => {
  const device = new Device(), states = [];
  const session = new D3200Session(device, { onRecordingState: state => states.push(state) });
  await session.connect();
  device.reply(24, 130, [1]);
  for (const payload of [[], [3], [1, 0]]) device.reply(24, 130, payload);
  device.reply(24, 130, [0], 0);
  device.reply(26, 6, [0]);
  assert.deepEqual(states, ['recording']);
  const oldData = device.data;
  await session.disconnect();
  await session.connect();
  const currentData = device.data;
  device.data = oldData; device.reply(24, 130, [2]); device.data = currentData;
  assert.equal(session.recordingState, 'idle');
  assert.deepEqual(states, ['recording']);
  device.reply(24, 130, [1]);
  await session.disconnect();
  device.data = currentData; device.reply(24, 130, [0]); device.data = null;
  assert.equal(session.recordingState, null);
  assert.deepEqual(states, ['recording', 'recording']);
});

test('recording notifications during an unrelated pending request preserve that request', async () => {
  const device = new Device(), states = [];
  const session = new D3200Session(device, { onRecordingState: state => states.push(state) });
  await session.connect();
  const write = device.write.bind(device);
  device.write = async bytes => { device.reply(24, 130, [2]); await write(bytes); };
  assert.equal((await session.getDeviceInfo()).firmware, '04.92');
  assert.deepEqual(states, ['paused']);
  await session.disconnect();
});

test('disconnect immediately after recording ACK prevents success and clears observed state', async () => {
  const device = new Device(), session = new D3200Session(device);
  await session.connect();
  device.write = async () => { device.reply(24, 130, [1]); device.drop(); };
  await assert.rejects(session.startRecording(), /disconnected/);
  assert.equal(session.recordingState, null);
  assert.equal(session.state, 'disconnected');
});

test('native record-status notification initializes physical recording file and state', async () => {
  const device = new Device(), states = [];
  const session = new D3200Session(device, { onRecordingState: value => states.push(value) });
  await session.connect();
  device.reply(26, 6, le32(42));
  assert.equal(session.activeFileID, 42); assert.equal(session.recordingState, 'recording');
  assert.deepEqual(states, ['recording']); await session.disconnect();
});

test('D3200 realtime pull decrypts bounded Opus chunks while recording controls remain available', async () => {
  const device = new Device(), chunks = [];
  const session = new D3200Session(device, { onLiveChunk: chunk => chunks.push(chunk) });
  await session.connect(); await session.startRecording();
  await session.startLive(42);
  const pull = device.writes.find(frame => frame[5] === 26 && frame[6] === 7);
  assert.equal(pull[17], 1, 'native realtime flag is set');
  assert.equal(chunks.length, 1); assert.equal(chunks[0].start, 0); assert.equal(chunks[0].ogg.toString('ascii', 0, 4), 'OggS');
  await assert.rejects(session.downloadFile(99), /实时音频/);
  await session.pauseRecording(); assert.equal(session.recordingState, 'paused');
  await session.stopLive(); assert.ok(device.writes.some(frame => frame[5] === 26 && frame[6] === 169));
  await session.startRecording(); await session.startLive(42); assert.equal(device.pulls.at(-1), 498);
  await session.stopLive(); await session.stopRecording(); await session.disconnect();
});
