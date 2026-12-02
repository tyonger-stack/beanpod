import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, hkdfSync } from 'node:crypto';
import { Command, Packet, Reassembler, checksum, encodeFrame, parseDeviceInfo, parseFileList, CryptoSession, aesCTR, parseFileHead, parseSlices, OggOpus, oggCRC } from './index.mjs';
import { le16, le32 } from './frame.mjs';
const hex = value => Buffer.from(value.replaceAll(' ', ''), 'hex');
function reply(type, id, payload = [], status = 1) {
  const raw = encodeFrame(type, id, payload); raw[0] = 9; raw[1] = 255; raw[4] = status;
  raw[raw.length - 1] = checksum(raw.subarray(0, -1));
  return new Packet(raw);
}
test('Swift command fixtures and captured D3200 wire vectors', () => {
  assert.equal(Command.deviceInfo().toString('hex'), '08ee00000001010a0002');
  assert.equal(Command.startRecording().toString('hex'), '08ee00000018820b00019c');
  assert.equal(Command.listFiles(0).toString('hex'), '08ee0000001b0e0c0000002b');
  assert.deepEqual(Command.pullFile(0x66010203, { offset: 320 }).subarray(9, -1), hex('400100000302016600'));
  assert.equal(Command.wifiPullText(0x6af51234, { offset: 166 }), '08ee0000001a071200a60000003412f56a1b');
  assert.equal(Command.wifiDoneText(), '08ee0000001a0a0b000126');
  assert.deepEqual(Command.wifiConfig({ ssid: 'WiFi-1', password: '12345678' }).subarray(9, -1), Buffer.concat([Buffer.from([6]), Buffer.from('WiFi-1'), Buffer.from([8]), Buffer.from('12345678')]));
  for (const [offset, expected] of [[480, 40], [330, 35], [-480, 8]]) {
    const result = Command.syncTime(new Date(1800000000000), offset);
    assert.equal(result.readUInt32LE(9), 1800000000); assert.equal(result[13], expected);
  }
  assert.throws(() => Command.listFiles(-1));
  assert.throws(() => encodeFrame(1, 1, Buffer.alloc(65526)));
});
test('split headers, coalesced notifications, corruption, reset, and Wi-Fi unchecked frames', () => {
  const a = reply(1, 3, [5, 9]), b = reply(26, 16);
  const stream = Buffer.concat([hex('0011'), a.raw, b.raw]);
  for (let width = 1; width <= stream.length; width++) {
    const r = new Reassembler(), packets = [];
    for (let i = 0; i < stream.length; i += width) packets.push(...r.feed(stream.subarray(i, i + width)));
    assert.deepEqual(packets.map(p => p.raw), [a.raw, b.raw]);
    assert.equal(packets[1].isSuccess, true);
  }
  const bad = Buffer.from(a.raw); bad[bad.length - 1] ^= 255;
  assert.deepEqual(new Reassembler().feed(Buffer.concat([bad, b.raw])).map(p => p.raw), [b.raw]);
  assert.equal(new Reassembler({ validateChecksum: false }).feed(bad).length, 1);
  const r = new Reassembler(); r.feed(a.raw.subarray(0, 9)); r.reset();
  assert.deepEqual(r.feed(b.raw).map(p => p.raw), [b.raw]);
  assert.equal(reply(1, 1, [], 0x11).isSuccess, true);
  assert.equal(reply(1, 1, [], 2).isSuccess, false);
});
test('captured recording list preserves milliseconds and byte count', () => {
  const raw = hex('09ff0000011b0e20000100d41ff56a0000000078640000000000000000000081');
  const [packet] = new Reassembler().feed(raw);
  const result = parseFileList(packet);
  assert.equal(result.files[0].id, 1794449364);
  assert.equal(result.files[0].duration, 25.72);
  assert.equal(result.files[0].audioBytes, 205760);
  assert.equal(result.activeFileID, 0); assert.equal(result.hasMore, false);
  assert.equal(parseFileList(reply(27, 14, [1, 0])), null);
});
test('device information fields and optional firmware tail', () => {
  const payload = Buffer.concat([Buffer.from([1, 6, 1]), Buffer.from('04.92'), Buffer.from('007F1D04CCA3'), Buffer.alloc(4), le32(7000000), le32(5000000), Buffer.from([0]), Buffer.from('01.10'), Buffer.from([9, 1, 2, 3, 4, 5, 6, 0, 1, 2, 1, 1, 1])]);
  const info = parseDeviceInfo(reply(1, 1, payload));
  assert.equal(info.micBattery, 70); assert.equal(info.micCharging, true);
  assert.equal(info.serial, '007f1d04cca3'); assert.equal(info.usedKB, 2000000);
  assert.equal(info.caseBattery, 100); assert.equal(info.caseFirmware, '01.10'); assert.equal(info.recording, true);
  assert.equal(parseDeviceInfo(reply(1, 1, payload.subarray(0, 32))).recording, false);
});
test('AES-256 CTR matches NIST SP 800-38A F.5.5 independently known vector', () => {
  assert.equal(aesCTR(hex('603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4'), hex('f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff'), hex('6bc1bee22e409f96e93d7e117393172a')).toString('hex'), '601ec313775789a5b7a7f504bbf3d228');
});
test('ECDH handshake, wrapped file key and indexed AES slices reproduce Swift round trip', () => {
  const app = new CryptoSession(hex('01'.padStart(64, '0')));
  const device = createECDH('prime256v1'); device.setPrivateKey(hex('02'.padStart(64, '0')));
  assert.equal(app.publicKey.toString('hex'), '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5');
  const shared = device.computeSecret(app.publicKey);
  assert.equal(shared.toString('hex'), '7cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc47669978');
  const hs = reply(46, 1, Buffer.concat([device.getPublicKey(), shared]));
  assert.equal(app.completeHandshake(hs), true);
  const key = Buffer.from(hkdfSync('sha256', shared, Buffer.from([1, 2, 3]), Buffer.from([1, 2, 3]), 32));
  const fileKey = Buffer.from(Array.from({ length: 32 }, (_, i) => i * 7 + 1));
  const nonce = Buffer.from(Array.from({ length: 16 }, (_, i) => 160 + i));
  const sessionNonce = Buffer.from(Array.from({ length: 16 }, (_, i) => 16 + i));
  const wrapped = aesCTR(key, sessionNonce, Buffer.concat([Buffer.from('soundcored3200'), fileKey]));
  const head = parseFileHead(reply(26, 7, Buffer.concat([le32(1790000000), le32(480), nonce, wrapped, sessionNonce, Buffer.from([0])])));
  assert.equal(head.audioBytes, 320); assert.equal(head.fileID, 1790000000);
  const dec = app.fileDecryptor(head); assert.ok(dec);
  const plain = Buffer.from(Array.from({ length: 480 }, (_, i) => (i * 3) & 255));
  const chunks = [];
  for (let seq = 0; seq < 3; seq++) {
    const iv = Buffer.from(nonce); iv.writeUInt32BE(seq * 10, 12);
    chunks.push(le32(seq), Buffer.from([seq === 1 ? 1 : 0]), aesCTR(fileKey, iv, plain.subarray(seq * 160, seq * 160 + 160)));
    if (seq < 2) chunks.push(Buffer.from([0]));
  }
  const slices = parseSlices(reply(26, 8, Buffer.concat(chunks)));
  assert.deepEqual(slices.map(s => s.offset), [0, 160, 320]);
  assert.deepEqual(slices.map(s => s.marked), [false, true, false]);
  assert.deepEqual(Buffer.concat(slices.map(s => dec.decrypt(s.data, s.sequence))), plain);
  assert.equal(app.completeHandshake(reply(46, 1, Buffer.concat([device.getPublicKey(), Buffer.alloc(32)]))), false);
  assert.equal(app.isReady, false); assert.equal(app.fileDecryptor(head), null);
  assert.equal(app.completeHandshake(reply(46, 1, Buffer.alloc(97))), false);
});
test('Ogg Swift CRC vector, lacing, granules, packet count and EOS', () => {
  assert.equal(oggCRC(Buffer.from('123456789')), 0x89a1897f);
  const ogg = OggOpus.mux(Buffer.from(Array.from({ length: 160 * 120 + 30 }, (_, i) => i & 255)));
  let offset = 0, pages = 0, packets = 0, flags = 0, granule = 0n;
  while (offset < ogg.length) {
    assert.equal(ogg.subarray(offset, offset + 4).toString(), 'OggS');
    const count = ogg[offset + 26], lacing = ogg.subarray(offset + 27, offset + 27 + count);
    const size = 27 + count + lacing.reduce((a, b) => a + b, 0);
    const page = Buffer.from(ogg.subarray(offset, offset + size));
    const crc = page.readUInt32LE(22); page.fill(0, 22, 26);
    assert.equal(oggCRC(page), crc); assert.equal(page.readUInt32LE(18), pages);
    if (pages >= 2) packets += [...lacing].filter(v => v < 255).length;
    flags = page[5]; granule = page.readBigUInt64LE(6); pages++; offset += size;
  }
  assert.equal(pages, 5); assert.equal(packets, 120); assert.equal(flags, 4); assert.equal(granule, 115512n);
  const empty = OggOpus.mux(Buffer.alloc(0));
  assert.equal(empty[47 + 5], 4);
  assert.throws(() => OggOpus.muxPackets([Buffer.alloc(65025)]));
});
