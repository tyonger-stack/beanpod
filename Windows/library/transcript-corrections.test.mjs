import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RecordingLibrary } from './index.mjs';
import { registerTranscriptCorrections } from './transcript-corrections.mjs';
import { correctTranscript, validatePreferences } from '../cloud/settings.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'beanpod-corrections-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const records = [
    { id: 1, transcript: 'a.b a.b', segments: [{ start: 1, end: 3, text: 'a.b a.b', clean: 'a.b', speaker: 0, future: true }], speakers: ['甲'], marks: [2], source: 'source', rawTranscript: 'original', translation: { text: 'translation' }, study: { text: 'study' }, future: { value: 42 } },
    { id: 2, transcript: 'a.b', translation: { text: 'translation' }, study: { text: 'study' } },
    { id: 3, transcript: 'unchanged', segments: [{ start: 0, text: 'unchanged' }], translation: { text: 'translation' }, study: { text: 'study' } },
  ];
  await writeFile(path.join(root, 'library.json'), JSON.stringify(records));
  return { library: new RecordingLibrary(root), root, records };
}

test('literal replacement persists raw and clean, counts every replaced hit and preserves metadata', async t => {
  const { library, root, records } = await fixture(t);
  const result = await library.replaceTranscriptWords(1, { from: 'a.b', to: '$&' });
  assert.equal(result.count, 3);
  assert.deepEqual(result.changedIds, [1]);
  const persisted = await new RecordingLibrary(root).get(1);
  const { translation, study, ...metadata } = records[0];
  assert.deepEqual(persisted, { ...metadata, transcript: '$& $&', segments: [{ ...records[0].segments[0], text: '$& $&', clean: '$&' }] });
});

test('all active recordings and concurrent writers share mutation lock', async t => {
  const { library, root, records } = await fixture(t);
  await Promise.all([
    library.replaceTranscriptWords(1, { from: 'a.b', to: 'correct', everywhere: true }),
    new RecordingLibrary(root).update(1, { title: 'Concurrent title' }),
    library.toggleStar(1),
  ]);
  const saved = JSON.parse(await readFile(path.join(root, 'library.json'), 'utf8'));
  assert.equal(saved[0].title, 'Concurrent title'); assert.equal(saved[0].starred, true);
  assert.equal(saved[0].transcript, 'correct correct'); assert.equal(saved[1].transcript, 'correct');
  assert.deepEqual(saved[2], records[2]);
});

test('speaker, timing and name edits preserve translation/study but text edits invalidate', async t => {
  const { library, records } = await fixture(t);
  let saved = await library.update(1, { speakers: ['新名字'], segments: [{ ...records[0].segments[0], speaker: 1 }] });
  assert.deepEqual(saved.translation, records[0].translation); assert.deepEqual(saved.study, records[0].study);
  saved = await library.update(1, { segments: [{ ...saved.segments[0], start: 2 }] });
  assert.deepEqual(saved.translation, records[0].translation); assert.deepEqual(saved.study, records[0].study);
  saved = await library.update(1, { segments: [{ ...saved.segments[0], text: '改写后的原话' }] });
  assert.equal(saved.translation, undefined); assert.equal(saved.study, undefined);
});

test('handler remembers in existing validated preferences storage and future ASR consumes it', async t => {
  const { library, root } = await fixture(t);
  let handler, preferences = { corrections: [{ from: 'a.b', to: 'old' }, { from: 'other', to: 'kept' }] };
  const invalidated = [];
  registerTranscriptCorrections({ handle: (channel, callback) => { assert.equal(channel, 'library:replaceTranscriptWords'); handler = callback; }, library, invalidate: id => invalidated.push(id), savePreferences: async update => {
    const patch = update(preferences); validatePreferences(patch); preferences = { ...preferences, ...patch };
    await writeFile(path.join(root, 'preferences.json'), JSON.stringify(preferences));
  } });
  const result = await handler(1, { from: 'a.b', to: 'new', everywhere: true, remember: true });
  assert.equal(result.count, 4); assert.equal(result.remembered, true); assert.equal(result.recording.id, 1);
  assert.deepEqual(invalidated, [1, 2]);
  const loaded = JSON.parse(await readFile(path.join(root, 'preferences.json'), 'utf8'));
  assert.deepEqual(loaded.corrections, [{ from: 'other', to: 'kept' }, { from: 'a.b', to: 'new' }]);
  assert.equal(correctTranscript('a.b other', loaded.corrections), 'new kept');
  for (const value of [{ from: '', to: 'x' }, { from: 'x', to: 'x' }, { from: 'x', to: 'y', everywhere: 1 }, { from: 'x', to: 'y', unexpected: true }]) await assert.rejects(handler(1, value));
  await assert.rejects(handler(-1, { from: 'x', to: 'y' }));
});

test('clean-only replacement invalidates and reports the polished match; no match preserves analysis', async t => {
  const { library, records } = await fixture(t);
  await library.update(3, { segments: [{ start: 0, text: 'unchanged', clean: 'a.b' }] });
  await library.update(3, { translation: records[2].translation, study: records[2].study });
  const changed = await library.replaceTranscriptWords(3, { from: 'a.b', to: '' });
  assert.equal(changed.count, 1); assert.deepEqual(changed.changedIds, [3]); assert.equal(changed.recording.segments[0].clean, '');
  const noChange = await library.replaceTranscriptWords(2, { from: 'missing', to: 'new' });
  assert.deepEqual(noChange.recording, records[1]);
});

test('word replacement keeps the stored transcript separator and rebuilds a missing transcript with spaces', async t => {
  const { root, library } = await fixture(t);
  await writeFile(path.join(root, 'library.json'), JSON.stringify([
    { id: 1, transcript: '你好 世界', segments: [{ start: 0, text: '你好 世界' }] },
    { id: 2, transcript: '你好 地球', segments: [{ start: 0, text: '你好 地球', clean: '你好 世界' }] },
    { id: 3, segments: [{ start: 0, text: '你好 世界' }] },
  ]));
  const flat = await library.replaceTranscriptWords(1, { from: '世界', to: '星球' });
  assert.equal(flat.count, 1);
  assert.equal(flat.recording.transcript, '你好 星球');
  assert.equal(flat.recording.segments[0].text, '你好 星球');
  const polished = await library.replaceTranscriptWords(2, { from: '世界', to: '星球' });
  assert.equal(polished.count, 1);
  assert.equal(polished.recording.segments[0].clean, '你好 星球');
  assert.equal(polished.recording.transcript, '你好 地球');
  const rebuilt = await library.replaceTranscriptWords(3, { from: '世界', to: '星球' });
  assert.equal(rebuilt.recording.transcript, '你好 星球');
});

test('removing one rewrite preserves concurrent additions and unrelated metadata', async t => {
  const { library, records } = await fixture(t);
  const first = '00000000-0000-0000-0000-000000000001';
  const second = '00000000-0000-0000-0000-000000000002';
  await library.mutate(items => { items[0].rewrites = [{ id: first, text: 'first' }]; });
  await Promise.all([
    library.mutate(items => { items[0].rewrites.push({ id: second, text: 'second' }); }),
    library.removeRewrite(1, first),
  ]);
  const saved = await library.get(1);
  assert.deepEqual(saved, { ...records[0], rewrites: [{ id: second, text: 'second' }] });
  assert.deepEqual(await library.removeRewrite(1, first), saved);
  await assert.rejects(library.removeRewrite(1, '../bad'));
});
