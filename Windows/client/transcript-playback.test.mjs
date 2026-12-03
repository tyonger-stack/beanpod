import test from 'node:test';
import assert from 'node:assert/strict';
import { createTranscriptPlayback, sentenceSpan, spokenCharacterCount, playMedia } from './transcript-playback.mjs';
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

test('media time respects measured ends, silence and exact sentence boundaries without early bias', async () => {
  const player = new Player(), item = record();
  item.segments = [{ start: 0, end: 1, text: 'one' }, { start: 4, end: 6, text: 'two' }];
  const controller = createTranscriptPlayback(player, () => item);
  await controller.playAt(0);
  assert.deepEqual(sentenceSpan(item.segments, 0, 12), { start: 0, end: 1 });
  for (const [time, index] of [[0, 0], [1, -1], [3.99, -1], [4, 1], [6, -1]]) {
    player.tick(time); assert.equal(controller.currentIndex(), index);
  }
  await controller.playAt(4, { once: true }); player.tick(6);
  assert.equal(player.paused, true); assert.equal(player.currentTime, 6);
});
test('word progress uses measured token onsets, never interpolation or changed text', () => {
  const segment = { start: 11, end: 18, text: '那现在开始', words: [
    { word: '那', start: 11.5, end: 11.8 }, { word: '现在', start: 13, end: 14 }, { word: '开始', start: 16, end: 17 },
  ] };
  assert.equal(spokenCharacterCount({ start: 11, text: segment.text }, segment.text, 12), 0);
  for (const [time, count] of [[11, 0], [11.5, 1], [11.6, 1], [11.8, 1], [12, 1], [13, 3], [13.5, 3], [14, 3], [16, 5], [17, 5]]) {
    assert.equal(spokenCharacterCount(segment, segment.text, time), count);
  }
  assert.equal(spokenCharacterCount(segment, '现在开始', 14), 0);
  assert.equal(spokenCharacterCount({ ...segment, text: '那现在结束' }, '那现在结束', 14), 0);
  assert.equal(spokenCharacterCount({ ...segment, words: [{ word: '那现在开始', start: 0, end: 18 }] }, segment.text, 18), 0);
  assert.equal(spokenCharacterCount({ ...segment, words: [{ word: '那现在开始', start: 11, end: NaN }] }, segment.text, 18), 0);
});

test('punctuation absent from provider words does not defeat exact lexical alignment', () => {
  const segment = { start: 0, end: 4, text: '你好，现在。', words: [{ word: '你好', start: 0, end: 1 }, { word: '现在', start: 2, end: 3 }] };
  assert.equal(spokenCharacterCount(segment, segment.text, 3), 5);
  assert.equal(spokenCharacterCount({ ...segment, text: '你好，改了。' }, '你好，改了。', 3), 0);
  assert.deepEqual(sentenceSpan([{ start: 1, end: 0 }, { start: 3 }], 0, 5), { start: 1, end: 3 });
  assert.deepEqual(sentenceSpan([{ start: 1, end: NaN }], 0, 5), { start: 1, end: 5 });
});

test('intentional pause, changed source and superseded play suppress only interrupted requests', async () => {
  const player = new Player();
  const pending = [];
  player.play = () => { player.paused = false; return new Promise((resolve, reject) => pending.push({ resolve, reject })); };
  const abort = () => new DOMException('The play() request was interrupted', 'AbortError');
  const first = playMedia(player); player.pause(); pending.shift().reject(abort()); await first;
  const changed = playMedia(player); player.src = 'new.wav'; pending.shift().reject(abort()); await changed;
  const stale = playMedia(player), latest = playMedia(player);
  pending.shift().reject(abort()); pending.shift().resolve(); await Promise.all([stale, latest]);
  const unexpected = playMedia(player); pending.shift().reject(abort()); await assert.rejects(unexpected, { name: 'AbortError' });
  const unsupported = playMedia(player); player.pause(); pending.shift().reject(new DOMException('bad format', 'NotSupportedError'));
  await assert.rejects(unsupported, { name: 'NotSupportedError' });
});
test('sentence play cancellation does not reject and loop playback errors remain observable', async () => {
  const player = new Player(); let rejectPlay;
  player.play = () => { player.paused = false; return new Promise((_, reject) => { rejectPlay = reject; }); };
  const errors = [], controller = createTranscriptPlayback(player, record, () => {}, error => errors.push(error));
  const pending = controller.playAt(8, { loop: true }); player.pause(); rejectPlay(new DOMException('paused', 'AbortError')); await pending;
  player.play = async () => { throw new DOMException('bad format', 'NotSupportedError'); };
  player.currentTime = 12; player.dispatchEvent(new Event('ended'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(errors.length, 1); assert.equal(errors[0].name, 'NotSupportedError'); assert.equal(controller.bound, null);
});
