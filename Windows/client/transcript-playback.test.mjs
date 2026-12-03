import test from 'node:test';
import assert from 'node:assert/strict';
import { createTranscriptPlayback, sentenceSpan } from './transcript-playback.mjs';
class Player extends EventTarget {
  currentTime = 0; duration = 12; paused = true; src = 'a.wav'; currentSrc = 'a.wav';
  async play() { this.paused = false; }
  pause() { this.paused = true; }
  tick(time) { this.currentTime = time; this.dispatchEvent(new Event('timeupdate')); }
}
const record = () => ({ id: 'a', audioAvailable: true, duration: 12, segments: [{ start: 0, text: 'one' }, { start: 4, text: 'two' }, { start: 8, text: 'three' }] });
test('sentence spans use next start and stop at the end of playable audio', () => {
  assert.deepEqual(sentenceSpan(record().segments, 0, 12), { start: 0, end: 4 });
  assert.deepEqual(sentenceSpan(record().segments, 2, 12), { start: 8, end: 12 });
  assert.deepEqual(sentenceSpan([{ start: 11.9 }], 0, 12), { start: 11.9, end: 12 });
  assert.equal(sentenceSpan([{ start: 12 }], 0, 12), null);
  assert.equal(sentenceSpan([], 0, 12), null);
});
test('replay once pauses at sentence end and ordinary linked seek clears it', async () => {
  const player = new Player(), controller = createTranscriptPlayback(player, record);
  await controller.playAt(4, { once: true }); assert.equal(controller.bound.mode, 'once');
  player.tick(8.1); assert.equal(player.paused, true); assert.equal(player.currentTime, 8); assert.equal(controller.bound, null);
  await controller.playAt(0, { once: true }); await controller.playAt(9); player.tick(10);
  assert.equal(controller.bound, null); assert.equal(player.paused, false); assert.equal(player.currentTime, 10);
});
test('sentence loop increments passes and clears on external seek, source or recording change', async () => {
  let item = record(); const player = new Player(), controller = createTranscriptPlayback(player, () => item);
  await controller.playAt(4, { loop: true }); player.tick(8); assert.equal(player.currentTime, 4); assert.equal(controller.bound.passes, 2);
  player.currentTime = 10; player.dispatchEvent(new Event('seeking')); assert.equal(controller.bound, null);
  await controller.playAt(4, { loop: true }); player.src = 'b.wav'; player.tick(8); assert.equal(controller.bound, null);
  player.src = 'a.wav'; await controller.playAt(4, { loop: true }); item = { ...item, id: 'b' }; player.tick(8); assert.equal(controller.bound, null);
  await controller.playAt(4, { loop: true }); player.dispatchEvent(new Event('emptied')); assert.equal(controller.bound, null);
});
test('enabling loop before playback does not start audio or move the current playhead', async () => {
  const player = new Player(), controller = createTranscriptPlayback(player, record);
  controller.setLoop(true);
  assert.equal(player.paused, true); assert.equal(controller.bound, null);
  await controller.playAt(5);
  player.pause();
  controller.setLoop(true);
  assert.equal(player.paused, true); assert.equal(player.currentTime, 5); assert.equal(controller.bound.index, 1);
});
test('audio unavailable does not play and repeated loop end replays terminal sentence', async () => {
  const player = new Player(); let item = { ...record(), audioAvailable: false };
  const controller = createTranscriptPlayback(player, () => item); await controller.playAt(0); assert.equal(player.paused, true);
  item.audioAvailable = true; await controller.playAt(8, { loop: true }); player.paused = true; player.currentTime = 12; player.dispatchEvent(new Event('ended'));
  assert.equal(player.paused, false); assert.equal(player.currentTime, 8); assert.equal(controller.bound.passes, 2);
});
