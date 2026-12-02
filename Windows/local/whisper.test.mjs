import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWhisperResult, runWhisper } from './whisper.mjs';
test('Whisper output converts actual millisecond offsets and preserves text', () => {
  assert.deepEqual(parseWhisperResult({ transcription: [{ offsets: { from: 1230, to: 4550 }, text: ' hello ' }] }), { transcript: 'hello', segments: [{ start: 1.23, end: 4.55, text: 'hello' }] });
});
test('Whisper rejects absent speech, malformed offsets and out of order output', () => {
  assert.throws(() => parseWhisperResult({ transcription: [] }), /没有识别/);
  assert.throws(() => parseWhisperResult({ transcription: [{ offsets: { from: -1, to: 100 }, text: 'x' }] }), /格式/);
  assert.throws(() => parseWhisperResult({ transcription: [{ offsets: { from: 100, to: 200 }, text: 'a' }, { offsets: { from: 0, to: 10 }, text: 'b' }] }), /顺序/);
});
test('Whisper rejects missing runtime and pre-cancelled work before process launch', async () => {
  await assert.rejects(runWhisper('clip.webm', {}), /请选择/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runWhisper('clip.wav', {}, { signal: controller.signal }), /取消/);
});
