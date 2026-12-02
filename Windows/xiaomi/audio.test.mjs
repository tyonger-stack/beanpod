import test from 'node:test';
import assert from 'node:assert/strict';
import { XiaomiRemoteAudio } from './audio.mjs';

test('decodes the reference stream in high-nibble order and resets on sync', () => {
  const decoder = new XiaomiRemoteAudio();
  assert.deepEqual([...decoder.ingest(Uint8Array.of(0x17, 0xf0, 0x28))], [1, 12, -18, -14, 4, 1].map(x => x / 32768));
  decoder.reset();
  assert.deepEqual([...decoder.ingest(Uint8Array.of(0x17, 0xf0, 0x28))], [1, 12, -18, -14, 4, 1].map(x => x / 32768));
  decoder.reset(-1000, 10);
  assert.deepEqual([...decoder.ingest(Uint8Array.of(0x1a))], [-994, -1004].map(x => x / 32768));
});

test('packet boundaries do not reset the decoder', () => {
  const stream = Uint8Array.from({ length: 256 }, (_, i) => i);
  const expected = [...new XiaomiRemoteAudio().ingest(stream)];
  for (let split = 0; split <= stream.length; split++) {
    const decoder = new XiaomiRemoteAudio();
    assert.deepEqual([...decoder.ingest(stream.slice(0, split)), ...decoder.ingest(stream.slice(split))], expected);
  }
});

test('saturates predictor and clamps index', () => {
  const decoder = new XiaomiRemoteAudio();
  decoder.reset(32767, 100);
  assert.ok([...decoder.ingest(new Uint8Array(50).fill(0x77))].every(x => x === 32767 / 32768));
  decoder.reset(-32768, 88);
  assert.ok([...decoder.ingest(new Uint8Array(50).fill(0xff))].every(x => x === -1));
});
