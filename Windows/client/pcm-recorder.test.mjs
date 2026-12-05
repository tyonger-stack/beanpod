import test from 'node:test';
import assert from 'node:assert/strict';
import { PCMRecorder } from './pcm-recorder.mjs';

function recorder() {
  const clips = [];
  const audio = { context: { sampleRate: 16000 } };
  const target = new PCMRecorder(audio, { onClip: (bytes, start, committed) => clips.push({ bytes: bytes.length, start, committed }) });
  target.state = 'recording';
  return { target, clips };
}

test('dropPendingCaption forgets the in-progress window so the next clip starts now', () => {
  const { target, clips } = recorder();
  target.addSamples(new Float32Array(8000).fill(0.2));
  assert.equal(clips.length, 1);
  target.dropPendingCaption();
  target.addSamples(new Float32Array(8000).fill(0.2));
  assert.equal(clips.length, 2);
  assert.equal(clips[1].start, 0.5);
  assert.equal(clips[1].bytes, 44 + 8000 * 2);
});

test('first caption leaves after half a second and the next waits for 0.6 seconds of new audio', () => {
  const { target, clips } = recorder();
  target.addSamples(new Float32Array(8000).fill(0.2));
  assert.equal(clips.length, 1);
  assert.equal(clips[0].committed, false);
  assert.equal(clips[0].start, 0);
  assert.equal(clips[0].bytes, 44 + 8000 * 2);
  target.addSamples(new Float32Array(4000).fill(0.2));
  assert.equal(clips.length, 1);
  target.addSamples(new Float32Array(9600).fill(0.2));
  assert.equal(clips.length, 2);
  assert.equal(clips[1].committed, false);
  assert.equal(clips[1].start, 0);
  assert.equal(clips[1].bytes, 44 + (8000 + 4000 + 9600) * 2);
});

test('a provisional caption keeps the phrase from its start so the line can grow', () => {
  const { target, clips } = recorder();
  target.addSamples(new Float32Array(16000 * 5).fill(0.2));
  const preview = clips.at(-1);
  assert.equal(preview.committed, false);
  assert.equal(preview.start, 0);
  assert.equal(preview.bytes, 44 + 16000 * 5 * 2);
});

test('a pause commits the phrase and keeps the audio that follows it provisional', () => {
  const { target, clips } = recorder();
  const loud = new Float32Array(16000 * 1.6).fill(0.2);
  const quiet = new Float32Array(16000 * 0.4);
  const tail = new Float32Array(16000 * 0.4).fill(0.2);
  target.addSamples(loud);
  target.addSamples(quiet);
  target.addSamples(tail);
  const committed = clips.filter(clip => clip.committed);
  assert.ok(committed.length >= 1);
  assert.ok(committed[0].start === 0);
  assert.ok(committed[0].bytes < 44 + 16000 * 2 * 2.2);
});

test('stopping commits the open phrase instead of waiting for twelve seconds', () => {
  const { target, clips } = recorder();
  target.addSamples(new Float32Array(16000).fill(0.2));
  assert.equal(clips.at(-1).committed, false);
  target.stop();
  assert.equal(clips.at(-1).committed, true);
});
