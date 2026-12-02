import test from 'node:test';
import assert from 'node:assert/strict';
import { privateDeviceHost, websocketFrame, WebSocketMessages, DeviceWiFiTransport, authenticatedWiFiSession, startWiFiHeartbeat } from './wifi.mjs';
import { encodeFrame, checksum } from '../protocol/index.mjs';
const le32 = value => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };
const reply = (id, payload) => { const b = encodeFrame(26, id, payload); b[0] = 9; b[1] = 255; b[4] = 1; b[b.length - 1] = checksum(b.subarray(0, -1)); return b; };
function serverFrame(opcode, data, final = true) { const body = Buffer.from(data); assert.ok(body.length < 126); return Buffer.concat([Buffer.from([(final ? 128 : 0) | opcode, body.length]), body]); }
test('Wi-Fi message framing handles fragments and ping without corrupting binary data', () => {
  const received = [], pings = [];
  const parser = new WebSocketMessages({ onBinary: value => received.push([...value]), onPing: value => pings.push([...value]) });
  const frames = Buffer.concat([serverFrame(2, [1, 2], false), serverFrame(9, [9]), serverFrame(0, [3]), serverFrame(1, Buffer.from('ok'))]);
  for (const byte of frames) parser.feed(Buffer.from([byte]));
  assert.deepEqual(received, [[1, 2, 3]]); assert.deepEqual(pings, [[9]]);
  assert.throws(() => parser.feed(Buffer.from([0x82, 0xff, 0, 0, 0, 0, 0, 0, 0, 1])), /Invalid device/);
});
test('outbound device messages are masked and target only private IPv4 endpoints', () => {
  for (const host of ['192.168.4.1', '10.0.0.1', '172.16.1.2']) assert.equal(privateDeviceHost(host), true);
  for (const host of ['127.0.0.1', '8.8.8.8', 'localhost', '192.168.999.1', '172.32.1.2']) assert.equal(privateDeviceHost(host), false);
  assert.throws(() => new DeviceWiFiTransport({ host: '8.8.8.8', port: 443 }), /Invalid/);
  for (const size of [5, 130, 65536]) {
    const frame = websocketFrame(1, Buffer.alloc(size, 7));
    const offset = size < 126 ? 2 : size <= 65535 ? 4 : 10;
    const mask = frame.subarray(offset, offset + 4), data = frame.subarray(offset + 4);
    assert.equal(frame[1] & 128, 128); assert.equal(data.length, size);
    assert.ok([...data].every((byte, i) => (byte ^ mask[i % 4]) === 7));
  }
});
test('Wi-Fi download consumes native frames, preserves marks and refuses missing slices', async () => {
  for (const missing of [false, true]) {
    let receive, disconnect;
    const transport = { onData(fn) { receive = fn; return () => {}; }, onDisconnect(fn) { disconnect = fn; return () => {}; }, async disconnect() {}, write(command) {
      assert.equal(command[5], 26); assert.equal(command[6], 7);
      receive(reply(7, Buffer.concat([le32(42), le32(332), Buffer.alloc(16), Buffer.alloc(46), Buffer.alloc(16), Buffer.from([0])])));
      receive(reply(8, Buffer.concat([le32(0), Buffer.from([1]), Buffer.alloc(160, 3), Buffer.from([0])])));
      if (!missing) receive(reply(8, Buffer.concat([le32(1), Buffer.from([0]), Buffer.alloc(160, 4), Buffer.from([0])])));
      receive(reply(10, Buffer.concat([Buffer.from([0]), le32(40), le32(42)])));
    } };
    const crypto = { fileDecryptor: () => ({ decrypt: bytes => bytes }) };
    const session = authenticatedWiFiSession(transport, crypto, { maxResumes: 0 });
    if (missing) await assert.rejects(session.downloadFile(42, { audioBytes: 320 }), /Incomplete/);
    else { const result = await session.downloadFile(42, { audioBytes: 320 }); assert.equal(result.raw.length, 320); assert.deepEqual(result.marks, [0]); assert.equal(result.ogg.toString('ascii', 0, 4), 'OggS'); }
    await session.disconnect();
  }
});

function recoveryFixture({ onPull, connect = async () => {} }) {
  let receive = () => {}, lost = () => {};
  const offsets = [];
  const transport = {
    onData(fn) { receive = fn; return () => { receive = () => {}; }; },
    onDisconnect(fn) { lost = fn; return () => { lost = () => {}; }; },
    connect, async disconnect() {},
    write(command) { const offset = command.readUInt32LE(9); offsets.push(offset); onPull({ offset, receive, lose: () => lost(new Error('fixture TLS drop')) }); },
  };
  const head = () => reply(7, Buffer.concat([le32(42), le32(498), Buffer.alloc(16), Buffer.alloc(46), Buffer.alloc(16), Buffer.from([0])]));
  const slice = (sequence, value = sequence + 1) => reply(8, Buffer.concat([le32(sequence), Buffer.from([sequence === 2 ? 1 : 0]), Buffer.alloc(160, value), Buffer.from([0])]));
  const done = () => reply(10, Buffer.concat([Buffer.from([0]), le32(60), le32(42)]));
  return { transport, offsets, head, slice, done };
}
test('TLS reconnect resumes first gap with original authentication and preserves ordered bytes and marks', async () => {
  let connects = 0, keys = 0;
  const fixture = recoveryFixture({connect:async()=>{connects++;},onPull({offset,receive,lose}) {
    receive(fixture.head());
    if (!offset) { receive(fixture.slice(0)); receive(fixture.slice(2)); queueMicrotask(lose); }
    else { receive(fixture.slice(1)); receive(fixture.slice(2)); receive(fixture.done()); }
  }});
  const crypto = {fileDecryptor(){keys++;return {decrypt:bytes=>bytes};}};
  const session = authenticatedWiFiSession(fixture.transport, crypto);
  const result = await session.downloadFile(42,{audioBytes:480});
  assert.deepEqual(fixture.offsets,[0,166]); assert.equal(connects,1); assert.equal(keys,2); assert.equal(session.crypto,crypto);
  assert.deepEqual(result.raw,Buffer.concat([Buffer.alloc(160,1),Buffer.alloc(160,2),Buffer.alloc(160,3)])); assert.deepEqual(result.marks,[.04]);
  await session.disconnect();
});
test('WiFi recovery is bounded and cancellation during reconnect cannot restart a transfer', async () => {
  let attempts=0;
  const fixture=recoveryFixture({connect:async()=>{attempts++;throw new Error('TLS refused');},onPull({receive,lose}){receive(fixture.head());queueMicrotask(lose);}});
  const session=authenticatedWiFiSession(fixture.transport,{fileDecryptor:()=>({decrypt:bytes=>bytes})});
  await assert.rejects(session.downloadFile(42,{audioBytes:480}),/反复中断/); assert.equal(attempts,2); assert.equal(session.crypto,null);
  let release, entered;
  const starting=new Promise(resolve=>{entered=resolve;});
  const blocked=recoveryFixture({connect:()=>{entered();return new Promise(resolve=>{release=resolve;});},onPull({receive,lose}){receive(blocked.head());queueMicrotask(lose);}});
  const cancelled=authenticatedWiFiSession(blocked.transport,{fileDecryptor:()=>({decrypt:bytes=>bytes})});
  const pending=cancelled.downloadFile(42,{audioBytes:480});const rejected=assert.rejects(pending,/disconnected/);
  await starting; await cancelled.disconnect(); release(); await rejected; await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(blocked.offsets,[0]);assert.equal(cancelled.crypto,null);
});
test('idle WiFi transfer timeout reconnects while conflicting retransmitted data is rejected', async () => {
  let pulls=0;
  const fixture=recoveryFixture({onPull({receive}) { pulls++;receive(fixture.head());receive(fixture.slice(0,pulls));if(pulls>1)receive(fixture.done()); }});
  const session=authenticatedWiFiSession(fixture.transport,{fileDecryptor:()=>({decrypt:bytes=>bytes})},{timeoutMs:15});
  await assert.rejects(session.downloadFile(42,{audioBytes:480}),/Conflicting duplicate/);assert.deepEqual(fixture.offsets,[0,166]);
});

test('native UDP heartbeat uses device port and cleanup does not await network', async () => {
 let binding, callback, sends=0, closes=0;
 const stop=startWiFiHeartbeat({host:'192.168.4.1',localAddress:'192.168.4.2',createSocket:()=>({on(){},unref(){},bind(port,address,ready){binding={port,address};callback=ready;},send(data,port,host,done){assert.equal(data.toString(),'ping');assert.equal(port,32003);assert.equal(host,'192.168.4.1');sends++;done();},close(){closes++;}})});
 callback();await new Promise(resolve=>setTimeout(resolve,120));stop();stop();const before=sends;await new Promise(resolve=>setTimeout(resolve,120));
 assert.deepEqual(binding,{port:0,address:'192.168.4.2'});assert.equal(closes,1);assert.ok(sends>0);assert.equal(sends,before);
});
