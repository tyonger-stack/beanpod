import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { parseSpeakerTurns, runQwenDiarization, runSpeakerRelabel, alignSpeakerLabels, validateSpeakerCount, speakerDiarizationArguments } from './speaker-diarization.mjs';
import { RecordingLibrary } from '../library/index.mjs';
import { automationDefaults, validatePreferences } from '../cloud/settings.mjs';

test('default-off preference accepts only booleans', () => {
  assert.equal(automationDefaults.qwenSpeakerDiarization, false);
  assert.doesNotThrow(() => validatePreferences({ qwenSpeakerDiarization: true }));
  assert.throws(() => validatePreferences({ qwenSpeakerDiarization: 'true' }));
});

test('first onset determines dense speaker IDs and diagnostics are ignored', () => {
  assert.deepEqual(parseSpeakerTurns('diagnostic model loaded\n4 -- 5 speaker_02\n0.031 -- 3.119 speaker_09\n', 6), {
    speakers: ['说话人 1', '说话人 2'],
    windows: [{ start: 0.031, end: 3.119, speaker: 0 }, { start: 4, end: 5, speaker: 1 }],
  });
});

test('overlap is emitted once without a guessed speaker', () => {
  const { windows } = parseSpeakerTurns('0 -- 3 speaker_01\n0.5 -- 2.5 speaker_01\n2 -- 4 speaker_02', 4);
  assert.deepEqual(windows, [{ start: 0, end: 2, speaker: 0 }, { start: 2, end: 3, speaker: null }, { start: 3, end: 4, speaker: 1 }]);
});

test('short silence merges only adjacent same-speaker turns', () => {
  const { windows } = parseSpeakerTurns('0 -- 1 speaker_01\n1.4 -- 2 speaker_01\n2.1 -- 2.2 speaker_02\n2.3 -- 3 speaker_01\n3.6 -- 4 speaker_01', 4);
  assert.deepEqual(windows, [{ start: 0, end: 2, speaker: 0 }, { start: 2.1, end: 2.2, speaker: 1 }, { start: 2.3, end: 3, speaker: 0 }, { start: 3.6, end: 4, speaker: 0 }]);
});

test('invalid intervals and empty output fail before transcription', () => {
  for (const output of ['', '-1 -- 2 speaker_01', '3 -- 2 speaker_01', '0 -- 9 speaker_01', '4.01 -- 4.04 speaker_01', '0 -- NaN speaker_01']) assert.throws(() => parseSpeakerTurns(output, 4));
});

test('an end beyond the audio duration is truncated instead of discarding the whole result', () => {
  const { windows, speakers } = parseSpeakerTurns('0.031 -- 0.638 speaker_02\n1.685 -- 4.773 speaker_01', 4.72);
  assert.deepEqual(windows, [{ start: 0.031, end: 0.638, speaker: 0 }, { start: 1.685, end: 4.72, speaker: 1 }]);
  assert.deepEqual(speakers, ['说话人 1', '说话人 2']);
  assert.deepEqual(parseSpeakerTurns('0 -- 5.4 speaker_01', 5).windows, [{ start: 0, end: 5, speaker: 0 }]);
  assert.throws(() => parseSpeakerTurns('0 -- 5.6 speaker_01', 5));
});

test('non-Qwen and missing assets fail locally', async () => {
  await assert.rejects(runQwenDiarization('unused', { provider: 'cloud' }), /仅支持本机/);
  await assert.rejects(runQwenDiarization('unused', { provider: 'qwen-asr' }, { runtimeDirectory: '/does-not-exist' }), /组件缺失/);
});

test('transcript, segments and names persist together; concurrent changes reject without replacing old content', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'beanpod-speaker-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = { id: 1, transcript: 'old', segments: [{ start: 0, end: 1, text: 'old', speaker: 0 }], speakers: ['Alice'] };
  await writeFile(path.join(root, 'library.json'), JSON.stringify([original]));
  const library = new RecordingLibrary(root);
  const patch = { transcript: 'new', segments: [{ start: 0, end: 2, text: 'new', speaker: 0 }], speakers: ['说话人 1'] };
  const source = { checkSource: true, sourceTranscript: original.transcript, sourceSpeakerState: JSON.stringify([original.segments, original.speakers]) };
  for (const edit of [{ speakers: ['renamed'] }, { segments: [{ start: 0, end: 1.5, text: 'old', speaker: 0 }] }, { transcript: 'edited', segments: [{ start: 0, text: 'edited', speaker: 0 }] }]) {
    await writeFile(path.join(root, 'library.json'), JSON.stringify([original]));
    await library.update(1, edit);
    const before = await readFile(path.join(root, 'library.json'), 'utf8');
    await assert.rejects(library.update(1, patch, source), /已修改/);
    assert.equal(await readFile(path.join(root, 'library.json'), 'utf8'), before);
  }
  await writeFile(path.join(root, 'library.json'), JSON.stringify([original]));
  await library.update(1, patch, source);
  const reopened = await new RecordingLibrary(root).get(1);
  for (const key of ['transcript', 'segments', 'speakers']) assert.deepEqual(reopened[key], patch[key]);
});


test('Auto omits fixed clustering arguments and positive Int32 counts pass unchanged', () => {
  for (const count of [undefined, null]) {
    assert.equal(validateSpeakerCount(count), null);
    assert.equal(speakerDiarizationArguments('/音频/input-16k.wav', count).some(arg => arg.startsWith('--clustering.num-clusters=')), false);
  }
  for (const count of [1, 3, 2147483647]) assert.ok(speakerDiarizationArguments('/音频/input-16k.wav', count).includes(`--clustering.num-clusters=${count}`));
  assert.equal(speakerDiarizationArguments('/音频/input-16k.wav', 3).at(-1), 'input-16k.wav');
  for (const count of [0, -1, 1.5, 2147483648, NaN, Infinity, '3', true, {}, []]) assert.throws(() => validateSpeakerCount(count), /整数/);
});

test('relabel excludes silence gaps from coverage and preserves every field except speaker', () => {
  const segments = [{ start: 0, end: 1.5, text: '原话', clean: '原文', speaker: 8, custom: { value: '保留' } }];
  const before = structuredClone(segments);
  const turns = parseSpeakerTurns('0 -- 0.1 speaker_01\n0.5 -- 0.6 speaker_01\n0.6 -- 1 speaker_02', 1.5, { mergeSilence: false });
  assert.deepEqual(turns.windows, [{ start: 0, end: 0.1, speaker: 0 }, { start: 0.5, end: 0.6, speaker: 0 }, { start: 0.6, end: 1, speaker: 1 }]);
  assert.throws(() => alignSpeakerLabels(segments, { ...turns, duration: 1.5 }), /未能/);
  const clear = parseSpeakerTurns('0 -- 0.1 speaker_01\n0.5 -- 0.6 speaker_01\n0.6 -- 1.3 speaker_02', 1.5, { mergeSilence: false });
  assert.deepEqual(alignSpeakerLabels(segments, { ...clear, duration: 1.5 }), { speakers: ['说话人 1', '说话人 2'], segments: [{ ...segments[0], speaker: 1 }] });
  assert.deepEqual(segments, before);
});

test('explicit ends, next strictly later starts and final audio end bound existing rows', () => {
  const segments = [
    { start: 0, end: 1, text: 'short', speaker: 9 },
    { start: 0, end: 99, text: 'duplicate start', speaker: 9 },
    { start: 2, end: 2, text: 'invalid end', speaker: 9 },
    { start: 3, text: 'last', speaker: 9 },
  ];
  const turns = parseSpeakerTurns('0 -- 1 speaker_09\n1 -- 2 speaker_03\n2 -- 3 speaker_03\n3 -- 4 speaker_09', 4, { mergeSilence: false });
  assert.deepEqual(alignSpeakerLabels(segments, { ...turns, duration: 4 }).segments.map(segment => segment.speaker), [0, null, 1, 0]);
  assert.deepEqual(alignSpeakerLabels([{ start: 1, end: 0, text: 'bad end' }, { start: 3, text: 'last' }], { ...turns, duration: 4 }).segments.map(segment => segment.speaker), [1, 0]);
});

test('70 percent is inclusive and ambiguous overlap remains in the denominator', () => {
  const turns = parseSpeakerTurns('0 -- 10 speaker_01\n7 -- 10 speaker_02\n10 -- 20 speaker_01\n16.9 -- 20 speaker_02', 20, { mergeSilence: false });
  const result = alignSpeakerLabels([{ start: 0, end: 10, text: '70 percent' }, { start: 10, text: '69 percent' }], { ...turns, duration: 20 });
  assert.deepEqual(result.segments.map(segment => segment.speaker), [0, null]);
});

test('no speech assignments, missing timecodes and missing runtime fail without transcription', async () => {
  const turns = { windows: [], speakers: [], duration: 4 };
  for (const segments of [[], [{ text: 'no time' }], [{ start: NaN, text: 'bad time' }], [{ start: 2, text: 'a' }, { start: 1, text: 'b' }]]) assert.throws(() => alignSpeakerLabels(segments, turns), /时间戳/);
  assert.throws(() => alignSpeakerLabels([{ start: 0, text: 'quiet' }], turns), /未能/);
  await assert.rejects(runSpeakerRelabel('unused', [{ start: 0, text: 'old' }], { runtimeDirectory: '/does-not-exist' }), /组件缺失/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runSpeakerRelabel('unused', [{ start: 0, text: 'old' }], { signal: controller.signal }), /abort/i);
});

test('label-only atomic update preserves transcript, translations, notes, audio and every other row field on reopen', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'beanpod-relabel-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = { id: 1, audioFile: '1.wav', transcript: '文字稿保持原样', summary: '摘要', notes: '笔记', translation: { text: 'translation' }, study: { text: 'study' }, transcribedBy: 'other-ASR', segments: [{ start: 0, end: 1, text: 'original', clean: 'clean', speaker: 8, extra: 'untouched' }], speakers: ['姓名'] };
  await writeFile(path.join(root, 'library.json'), JSON.stringify([original]));
  await writeFile(path.join(root, '1.wav'), 'audio unchanged');
  const patch = alignSpeakerLabels(original.segments, { windows: [{ start: 0, end: 1, speaker: 0 }], speakers: ['说话人 1'], duration: 1 });
  const library = new RecordingLibrary(root);
  const source = { checkSource: true, sourceTranscript: original.transcript, sourceSpeakerState: JSON.stringify([original.segments, original.speakers]) };
  await library.update(1, patch, source);
  assert.deepEqual(await new RecordingLibrary(root).get(1), { ...original, ...patch });
  assert.equal(await readFile(path.join(root, '1.wav'), 'utf8'), 'audio unchanged');
  const committed = await readFile(path.join(root, 'library.json'), 'utf8');
  await assert.rejects(library.update(1, patch, source), /已修改/);
  assert.equal(await readFile(path.join(root, 'library.json'), 'utf8'), committed);
});

test('cancellation while queued or after temporary write cannot commit a label-only result', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'beanpod-relabel-cancel-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = { id: 1, transcript: 'old', segments: [{ start: 0, text: 'old', speaker: 0 }], speakers: ['Alice'] };
  const originalBytes = JSON.stringify([original]);
  await writeFile(path.join(root, 'library.json'), originalBytes);
  const library = new RecordingLibrary(root);
  const patch = { segments: [{ ...original.segments[0], speaker: 1 }], speakers: ['说话人 1', '说话人 2'] };
  let release;
  const blocker = library.withLock(() => new Promise(resolve => { release = resolve; }));
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const controller = new AbortController();
  const pending = library.update(1, patch, { beforeCommit: () => controller.signal.throwIfAborted() });
  controller.abort(); release();
  await blocker;
  await assert.rejects(pending, /abort/i);
  assert.equal(await readFile(path.join(root, 'library.json'), 'utf8'), originalBytes);
  let checks = 0;
  await assert.rejects(library.update(1, patch, { beforeCommit: () => { if (++checks === 2) throw new Error('cancel before rename'); } }), /cancel before rename/);
  assert.equal(checks, 2);
  assert.equal(await readFile(path.join(root, 'library.json'), 'utf8'), originalBytes);
});
