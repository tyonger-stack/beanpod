import test from 'node:test';
import assert from 'node:assert/strict';
import { watch } from 'node:fs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RecordingLibrary, replaceFile, swiftDateToISO } from './index.mjs';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-library-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'library');
  await fs.mkdir(root);
  return { dir, root, library: new RecordingLibrary(root) };
}

test('Mac records survive edits including unknown fields and missing audio', async t => {
  const { root, library } = await fixture(t);
  const records = [{ id: 42, date: 0, title: 'Mac', unknown: { nested: [1, 2] }, videos: [{ file: 'clip.mp4' }] }];
  await fs.writeFile(path.join(root, 'library.json'), JSON.stringify(records));
  assert.equal(swiftDateToISO(0), '2001-01-01T00:00:00.000Z');
  assert.equal((await library.list()).length, 1);
  await assert.rejects(library.audioPath(42), { code: 'ENOENT' });
  await library.update(42, { title: 'Edited' });
  const reopened = await new RecordingLibrary(root).get(42);
  assert.deepEqual(reopened, { ...records[0], title: 'Edited' });
});

test('notes persist across restart and exports refuse overwrite', async t => {
  const { dir, root, library } = await fixture(t);
  const note = await library.importNote('会议记录\n你好', { title: 'Meeting' });
  assert.equal((await new RecordingLibrary(root).get(note.id)).transcript, '会议记录\n你好');
  const target = path.join(dir, 'note.md');
  await library.exportNote(note.id, target);
  assert.equal(await fs.readFile(target, 'utf8'), '# Meeting\n\n会议记录\n你好\n');
  await assert.rejects(library.exportNote(note.id, target), { code: 'EEXIST' });
  await assert.rejects(library.audioPath(note.id), /no audio/);
});

test('rejects malformed note metadata without changing the library', async t => {
  const { library } = await fixture(t);
  const note = await library.importNote('safe');
  for (const patch of [{ starred: 'yes' }, { summary: {} }, { todos: ['task'] }, { sections: [{ heading: 'a', items: [7] }] }]) {
    await assert.rejects(library.update(note.id, patch));
    assert.deepEqual(await library.get(note.id), note);
  }
});

test('Markdown export includes organized sections and task completion states', async t => {
  const { dir, library } = await fixture(t);
  const note = await library.importNote('原文', { title: '会议' });
  await library.update(note.id, { summary: '摘要', sections: [{ heading: '结论', items: ['第一项'] }], todos: [{ id: '01234567-89ab-cdef-0123-456789abcdef', text: '完成报告', done: true }] });
  const target = path.join(dir, 'summary.md');
  await library.exportNote(note.id, target);
  const exported = await fs.readFile(target, 'utf8');
  assert.match(exported, /## 结论\n- 第一项/);
  assert.match(exported, /## 待办\n- \[x\] 完成报告/);
  assert.match(exported, /原文/);
});

test('a todo can be completed and reopened without modifying its transcript', async t => {
  const { library } = await fixture(t);
  const note = await library.importNote('原文');
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  await library.update(note.id, { todos: [{ id, text: '报告', done: false }] });
  assert.equal((await library.toggleTodo(note.id, id)).todos[0].done, true);
  assert.equal((await library.get(note.id)).transcript, '原文');
  assert.equal((await library.toggleTodo(note.id, id)).todos[0].done, false);
  await assert.rejects(library.toggleTodo(note.id, 'bad'), /ID/);
});

test('star changes persist without affecting note content', async t => {
  const { root, library } = await fixture(t);
  const note = await library.importNote('原文');
  assert.equal((await library.toggleStar(note.id)).starred, true);
  const reopened = new RecordingLibrary(root);
  assert.equal((await reopened.get(note.id)).starred, true);
  assert.equal((await reopened.toggleStar(note.id)).starred, false);
  assert.equal((await reopened.get(note.id)).transcript, '原文');
});

test('analysis reconciles against the current todo and transcript within the write lock', async t => {
  const { library } = await fixture(t);
  const note = await library.importNote('原文');
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  await library.update(note.id, { todos: [{ id, text: '报告', done: false }] });
  const toggle = library.toggleTodo(note.id, id);
  const analyze = library.update(note.id, { todos: [{ id, text: '报告', done: false }] }, { checkSource: true, sourceTranscript: '原文', preserveAnalysis: true });
  await Promise.all([toggle, analyze]);
  assert.equal((await library.get(note.id)).todos[0].done, true);
  await library.update(note.id, { transcript: '新原文' });
  await assert.rejects(library.update(note.id, { summary: '旧摘要' }, { checkSource: true, sourceTranscript: '原文', preserveAnalysis: true }), /正文已修改/);
});

test('preserves timestamped Mac transcripts when asked to replace their text', async t => {
  const { root, library } = await fixture(t);
  const record = { id: 42, transcript: '旧文字', segments: [{ start: 3, text: '旧文字' }] };
  await fs.writeFile(path.join(root, 'library.json'), JSON.stringify([record]));
  await assert.rejects(library.update(42, { transcript: '新文字' }), /分句时间戳/);
  assert.deepEqual(await library.get(42), record);
  assert.equal((await library.update(42, { transcript: '旧文字', title: '新标题' })).title, '新标题');
});

test('audio import copies bytes and leaves source intact', async t => {
  const { dir, library } = await fixture(t);
  const source = path.join(dir, 'source.wav');
  const bytes = Buffer.from('RIFF-test-data');
  await fs.writeFile(source, bytes);
  const record = await library.importAudio(source, { duration: 4.5 });
  assert.equal(record.duration, 4.5);
  assert.equal(record.size, bytes.length);
  assert.deepEqual(await fs.readFile(await library.audioPath(record.id)), bytes);
  const exported = path.join(dir, 'export.wav');
  await library.exportAudio(record.id, exported);
  assert.deepEqual(await fs.readFile(exported), bytes);
  assert.deepEqual(await fs.readFile(source), bytes);
  await assert.rejects(library.exportAudio(record.id, exported), { code: 'EEXIST' });
});

test('device recording import preserves its date and marks', async t => {
  const { dir, library } = await fixture(t);
  const source = path.join(dir, 'source.ogg');
  await fs.writeFile(source, 'audio');
  const recordedAt = Date.UTC(2026, 0, 1);
  const item = await library.importAudio(source, { duration: 10, recordedAt, marks: [1.2, 9.5] });
  assert.equal(swiftDateToISO(item.date), new Date(recordedAt).toISOString());
  assert.deepEqual((await library.get(item.id)).marks, [1.2, 9.5]);
  await assert.rejects(library.importAudio(source, { duration: 10, marks: [12] }), /marks/);
});

test('corrupt or unsupported library is never silently reset', async t => {
  const { root, library } = await fixture(t);
  for (const bytes of ['{broken', '{"recordings":[]}', '[{"id":1},{"id":1}]']) {
    await fs.writeFile(path.join(root, 'library.json'), bytes);
    await assert.rejects(library.importNote('new'));
    assert.equal(await fs.readFile(path.join(root, 'library.json'), 'utf8'), bytes);
  }
});

test('concurrent instances serialize writes without lost records', async t => {
  const { root, library } = await fixture(t);
  await Promise.all(Array.from({ length: 20 }, (_, i) => new RecordingLibrary(root).importNote(`note ${i}`)));
  const records = await library.list();
  assert.equal(records.length, 20);
  assert.equal(new Set(records.map(record => record.id)).size, 20);
});

test('rejects traversal, unsafe IDs, and managed path edits', async t => {
  const { root, library } = await fixture(t);
  const note = await library.importNote('safe');
  await assert.rejects(library.get('../outside'), /ID/);
  await assert.rejects(library.update(note.id, { id: 4 }), /cannot be edited/);
  await assert.rejects(library.update(note.id, { audioFile: '../outside.wav' }), /cannot be edited/);
  for (const audioFile of ['../outside.wav', 'C:\\outside.wav', 'file.wav:secret', '/outside.wav']) {
    await fs.writeFile(path.join(root, 'library.json'), JSON.stringify([{ id: 1, audioFile }]));
    await assert.rejects(library.audioPath(1), /Unsafe/);
  }
});

test('symlink audio and symlink library index are refused', async t => {
  const { root, dir, library } = await fixture(t);
  const outside = path.join(dir, 'outside.wav');
  await fs.writeFile(outside, 'original');
  await fs.writeFile(path.join(root, 'library.json'), '[{"id":1}]');
  await fs.symlink(outside, path.join(root, '1.wav'));
  await assert.rejects(library.audioPath(1), /regular file/);
  await fs.unlink(path.join(root, 'library.json'));
  await fs.symlink(outside, path.join(root, 'library.json'));
  await assert.rejects(library.importNote('new'), /regular file/);
  assert.equal(await fs.readFile(outside, 'utf8'), 'original');
});

test('external lock refuses mutation without deleting lock', async t => {
  const { root, library } = await fixture(t);
  await fs.mkdir(path.join(root, '.library-write-lock'));
  await assert.rejects(library.importNote('new'), /busy/);
  assert.equal((await fs.stat(path.join(root, '.library-write-lock'))).isDirectory(), true);
  await assert.rejects(fs.stat(path.join(root, 'library.json')), { code: 'ENOENT' });
});

test('a leftover lock from a dead owner is cleared while a live owner still blocks writes', async t => {
  const { root, library } = await fixture(t);
  await fs.mkdir(path.join(root, '.library-write-lock'));
  await fs.writeFile(path.join(root, '.library-write-lock.owner'), JSON.stringify({ pid: 2147483647, at: Date.now() - 120000 }));
  const note = await library.importNote('recovered');
  assert.equal(note.transcript, 'recovered');
  await assert.rejects(fs.stat(path.join(root, '.library-write-lock')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(root, '.library-write-lock.owner')), { code: 'ENOENT' });
  await fs.mkdir(path.join(root, '.library-write-lock'));
  await fs.writeFile(path.join(root, '.library-write-lock.owner'), JSON.stringify({ pid: process.pid, at: Date.now() }));
  await assert.rejects(library.importNote('blocked'), /busy/);
  assert.equal((await fs.stat(path.join(root, '.library-write-lock'))).isDirectory(), true);
});

test('timestamp-only segment edits keep translation and study while text edits drop them', async t => {
  const { root, library } = await fixture(t);
  const record = { id: 1, transcript: '原句', segments: [{ start: 0, end: 1, text: '原句', clean: '润色' }], translation: { text: 'translation' }, study: { text: 'study' } };
  await fs.writeFile(path.join(root, 'library.json'), JSON.stringify([record]));
  const timed = await library.update(1, { segments: [{ ...record.segments[0], start: 0.5, end: 1.5 }] });
  assert.deepEqual(timed.translation, record.translation);
  assert.deepEqual(timed.study, record.study);
  const added = await library.update(1, { segments: [...timed.segments, { start: 2, text: '新增' }] });
  assert.equal(added.translation, undefined);
  assert.equal(added.study, undefined);
  await library.update(1, { translation: record.translation, study: record.study });
  const retexted = await library.update(1, { segments: [{ ...timed.segments[0], text: '改写' }, { start: 2, text: '新增' }] });
  assert.equal(retexted.translation, undefined);
  assert.equal(retexted.study, undefined);
});

test('Mac WAV naming works without Windows audioFile field', async t => {
  const { root, library } = await fixture(t);
  await fs.writeFile(path.join(root, 'library.json'), '[{"id":9,"downloaded":true}]');
  await fs.writeFile(path.join(root, '9.wav'), 'wav');
  assert.equal(await library.audioPath(9), await fs.realpath(path.join(root, '9.wav')));
});


test('Mac Ogg-only audio resolves and exports while WAV takes precedence', async t => {
  const { dir, root, library } = await fixture(t);
  await fs.writeFile(path.join(root, 'library.json'), '[{"id":10,"downloaded":true}]');
  await fs.writeFile(path.join(root, '10.ogg'), 'ogg-original');
  assert.equal(await library.audioPath(10), await fs.realpath(path.join(root, '10.ogg')));
  const destination = path.join(dir, 'export.ogg');
  await library.exportAudio(10, destination);
  assert.equal(await fs.readFile(destination, 'utf8'), 'ogg-original');
  await fs.writeFile(path.join(root, '10.wav'), 'wav-original');
  assert.equal(await library.audioPath(10), await fs.realpath(path.join(root, '10.wav')));
});

test('failed audio index commit retains copied bytes and original source', async t => {
  const { dir, root, library } = await fixture(t);
  const source = path.join(dir, 'source.wav');
  await fs.writeFile(source, 'source-bytes');
  const originalRead = library.read.bind(library);
  library.read = async directory => {
    const records = await originalRead(directory);
    await fs.mkdir(path.join(root, 'library.json'));
    return records;
  };
  await assert.rejects(library.importAudio(source));
  assert.equal(await fs.readFile(source, 'utf8'), 'source-bytes');
  const copied = (await fs.readdir(root)).filter(name => name.endsWith('.wav'));
  assert.equal(copied.length, 1);
  assert.equal(await fs.readFile(path.join(root, copied[0]), 'utf8'), 'source-bytes');
  assert.equal((await fs.readdir(root)).some(name => name.endsWith('.tmp')), false);
});

test('dictation audio and text fallback persist origin and metadata in their first write',async t=>{
 const {dir,library}=await fixture(t);const audio=path.join(dir,'input.wav');await fs.writeFile(audio,Buffer.from('RIFFfixture'));
 const details={title:'dictation',duration:1.25,origin:'语音输入',transcript:'polished',rawTranscript:'raw',typedInto:'native-target'};
 const record=await library.importAudio(audio,details);assert.equal(record.transcript,'polished');assert.equal(record.rawTranscript,'raw');assert.equal(record.typedInto,'native-target');assert.equal(record.origin,'语音输入');assert.equal(record.duration,1.25);
 const note=await library.importNote('polished',details);assert.equal(note.origin,'语音输入');assert.equal(note.duration,1.25);assert.equal(note.rawTranscript,'raw');assert.equal(note.typedInto,'native-target');assert.equal(note.textOnly,true);
});

test('an open transcript can be paused and a text edit keeps the run', async t => {
  const { root, library } = await fixture(t);
  await fs.writeFile(path.join(root, 'library.json'), JSON.stringify([{ id: 4, transcript: '半句', segments: [{ start: 0, end: 2, text: '半句' }], transcriptPartial: true }]));
  let saved = await library.update(4, { transcriptRun: 'paused', transcriptPartial: false });
  assert.equal(saved.transcriptRun, 'paused');
  assert.equal('transcriptPartial' in saved, false);
  saved = await library.update(4, { transcriptRun: null });
  assert.equal('transcriptRun' in saved, false);
  saved = await library.update(4, { transcriptRun: 'open' });
  saved = await library.update(4, { transcript: '用户改过', segments: [{ start: 0, text: '用户改过' }] });
  assert.equal(saved.transcriptRun, 'open');
});

test('replacing the library retries a brief Windows lock and keeps the old file when the lock stays', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-replace-'));
  try {
    const target = path.join(dir, 'library.json');
    const temporary = path.join(dir, 'new.tmp');
    await fs.writeFile(target, 'old');
    await fs.writeFile(temporary, 'new');
    let attempts = 0;
    await replaceFile(temporary, target, {
      attempts: 4, wait: async () => {},
      rename: async (from, to) => {
        attempts++;
        if (attempts < 3) throw Object.assign(new Error('locked'), { code: 'EPERM' });
        await fs.rename(from, to);
      },
    });
    assert.equal(attempts, 3);
    assert.equal(await fs.readFile(target, 'utf8'), 'new');

    await fs.writeFile(target, 'old');
    await fs.writeFile(temporary, 'moved');
    await replaceFile(temporary, target, {
      attempts: 2, wait: async () => {},
      rename: async (from, to) => { await fs.rename(from, to); throw Object.assign(new Error('late'), { code: 'EPERM' }); },
    });
    assert.equal(await fs.readFile(target, 'utf8'), 'moved');

    await fs.writeFile(target, 'old');
    await fs.writeFile(temporary, 'blocked');
    await assert.rejects(replaceFile(temporary, target, {
      attempts: 3, wait: async () => {},
      rename: async () => { throw Object.assign(new Error('locked'), { code: 'EPERM' }); },
    }), { code: 'EPERM' });
    assert.equal(await fs.readFile(target, 'utf8'), 'old');
    assert.equal(await fs.readFile(temporary, 'utf8'), 'blocked');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('repeated saves still land while the library directory is being watched', async t => {
  const { root, library } = await fixture(t);
  await fs.writeFile(path.join(root, 'library.json'), JSON.stringify([{ id: 3, transcript: '' }]));
  const changes = watch(root);
  t.after(() => changes.close());
  for (let i = 1; i <= 20; i++) {
    const saved = await library.update(3, { transcript: `第${i}句`, segments: [{ start: 0, end: 1, text: `第${i}句` }], transcriptPartial: i < 20 });
    assert.equal(saved.transcript, `第${i}句`);
  }
  assert.equal((await library.get(3)).transcriptPartial, undefined);
});
