import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RecordingLibrary } from '../library/index.mjs';
import { RecordingTrash } from './index.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-trash-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const record = { id: 123, downloaded: true, audioFile: '123.ogg', title: '保留完整元数据', transcript: '正文', tags: ['标签'], extra: { futureField: true }, marks: [2], date: 1234 };
  const assets = { '123.ogg': Buffer.from([0, 255, 1, 2]), '123.webm': Buffer.from('webm'), '123-video-cover.jpg': Buffer.from('cover') };
  await fs.writeFile(path.join(root, 'library.json'), JSON.stringify([record]));
  for (const [name, data] of Object.entries(assets)) await fs.writeFile(path.join(root, name), data);
  const library = new RecordingLibrary(root);
  return { root, record, assets, library, trash: new RecordingTrash(library) };
}

test('move, list, restore preserves every metadata field and asset byte', async t => {
  const { root, record, assets, library, trash } = await fixture(t);
  const entry = await trash.moveToTrash(record.id);
  assert.deepEqual(await library.list(), []);
  assert.equal((await trash.list())[0].recoveryRequired, false);
  for (const [name, data] of Object.entries(assets)) {
    await assert.rejects(fs.stat(path.join(root, name)), { code: 'ENOENT' });
    assert.deepEqual(await fs.readFile(path.join(root, 'WindowsTrash', entry.id, name)), data);
  }
  assert.deepEqual(await trash.restore(entry.id), record);
  assert.deepEqual(await library.list(), [record]);
  for (const [name, data] of Object.entries(assets)) assert.deepEqual(await fs.readFile(path.join(root, name)), data);
  assert.deepEqual(await trash.list(), []);
});

test('text-only entries and explicit permanent delete', async t => {
  const { library, trash, root } = await fixture(t);
  const note = await library.importNote('note');
  const entry = await trash.moveToTrash(note.id);
  assert.deepEqual(entry.files, []);
  await trash.deleteForever(entry.id);
  await assert.rejects(fs.stat(path.join(root, 'WindowsTrash', entry.id)), { code: 'ENOENT' });
});

test('existing IDs and case-insensitive destination names never overwritten', async t => {
  const { library, trash, record, root } = await fixture(t);
  const entry = await trash.moveToTrash(record.id);
  await library.mutate(records => records.push({ id: record.id, title: 'new' }));
  await assert.rejects(trash.restore(entry.id), /ID already exists/);
  assert.equal((await library.get(record.id)).title, 'new');
  await library.mutate(records => records.splice(0));
  await fs.writeFile(path.join(root, '123.OGG'), 'existing');
  await assert.rejects(trash.restore(entry.id), /destination already exists/);
  assert.equal(await fs.readFile(path.join(root, '123.OGG'), 'utf8'), 'existing');
  assert.equal((await trash.list())[0].state, 'trashed');
});

for (const stage of ['move:prepared', 'move:copied', 'move:before-library', 'move:after-library', 'move:unlinked']) {
  test(`injected failure at ${stage} retains complete recoverable data`, async t => {
    const { root, assets, library, record } = await fixture(t);
    const trash = new RecordingTrash(library, { checkpoint: async point => { if (point === stage) throw new Error('injected failure'); } });
    await assert.rejects(trash.moveToTrash(record.id), /injected failure/);
    const [entry] = await new RecordingTrash(library).list();
    assert.deepEqual(entry.recording, record);
    assert.equal(entry.recoveryRequired, true);
    for (const [name, bytes] of Object.entries(assets)) {
      const candidates = await Promise.all([path.join(root, name), path.join(root, 'WindowsTrash', entry.id, name)].map(file => fs.readFile(file).catch(() => null)));
      assert.ok(candidates.some(data => data?.equals(bytes)), `${name} has intact recoverable copy`);
    }
  });
}

for (const stage of ['restore:copied', 'restore:before-library', 'restore:after-library']) {
  test(`injected failure at ${stage} preserves original trash backup`, async t => {
    const { root, assets, library, trash, record } = await fixture(t);
    const entry = await trash.moveToTrash(record.id);
    const failing = new RecordingTrash(library, { checkpoint: async point => { if (point === stage) throw new Error('injected failure'); } });
    await assert.rejects(failing.restore(entry.id), /injected failure/);
    for (const [name, bytes] of Object.entries(assets)) assert.deepEqual(await fs.readFile(path.join(root, 'WindowsTrash', entry.id, name)), bytes);
    assert.equal((await trash.list())[0].recoveryRequired, true);
    await assert.rejects(trash.restore(entry.id), /requires inspection/);
  });
}

test('concurrent move and restore use shared library lock without overwriting', async t => {
  const { library, record, trash } = await fixture(t);
  const second = new RecordingTrash(new RecordingLibrary(library.rootDir));
  const moved = await Promise.allSettled([trash.moveToTrash(record.id), second.moveToTrash(record.id)]);
  assert.equal(moved.filter(result => result.status === 'fulfilled').length, 1);
  const [entry] = await trash.list();
  const restored = await Promise.allSettled([trash.restore(entry.id), second.restore(entry.id), library.importNote('concurrent note')]);
  assert.equal(restored.filter(result => result.status === 'fulfilled').length, 2);
  assert.equal((await library.list()).length, 2);
});

test('symlink assets and corrupted metadata fail without removing source', async t => {
  const { root, record, trash, library } = await fixture(t);
  await fs.symlink(path.join(root, '123.ogg'), path.join(root, '123.wav'));
  await assert.rejects(trash.moveToTrash(record.id), /regular file/);
  assert.deepEqual(await library.list(), [record]);
  await fs.unlink(path.join(root, '123.wav'));
  const entry = await trash.moveToTrash(record.id);
  const file = path.join(root, 'WindowsTrash', entry.id, 'entry.json');
  const invalid = JSON.parse(await fs.readFile(file, 'utf8'));
  invalid.files[0].name = '../library.json';
  await fs.writeFile(file, JSON.stringify(invalid));
  await assert.rejects(trash.deleteForever(entry.id), /Unsafe trash filename/);
  assert.deepEqual(await library.list(), []);
});

test('explicit deletion is retryable after partial failure', async t => {
  const { library, trash, record } = await fixture(t);
  const entry = await trash.moveToTrash(record.id);
  const failing = new RecordingTrash(library, { checkpoint: async point => { if (point === 'delete:unlinked') throw new Error('injected'); } });
  await assert.rejects(failing.deleteForever(entry.id), /injected/);
  assert.equal((await trash.list())[0].state, 'deleting');
  await trash.deleteForever(entry.id);
  assert.deepEqual(await trash.list(), []);
});

test('actual process exit after index commit retains every asset and leaves lock for inspection', async t => {
  const { spawnSync } = await import('node:child_process');
  const { root, record, assets, library } = await fixture(t);
  const moduleURL = new URL('./index.mjs', import.meta.url).href;
  const source = `import { RecordingTrash } from ${JSON.stringify(moduleURL)}; const trash = new RecordingTrash(${JSON.stringify(root)}, { checkpoint: async stage => { if (stage === 'move:after-library') process.exit(71); } }); await trash.moveToTrash(123);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' });
  assert.equal(result.status, 71, result.stderr);
  assert.deepEqual(await library.list(), []);
  const [id] = await fs.readdir(path.join(root, 'WindowsTrash'));
  const entry = JSON.parse(await fs.readFile(path.join(root, 'WindowsTrash', id, 'entry.json'), 'utf8'));
  assert.deepEqual(entry.recording, record);
  for (const [name, bytes] of Object.entries(assets)) assert.deepEqual(await fs.readFile(path.join(root, 'WindowsTrash', id, name)), bytes);
  await assert.rejects(new RecordingTrash(library).restore(id), /stale .library-write-lock/);
});

for (const [label, corrupt] of [
  ['audio traversal', entry => { entry.recording.audioFile = '../outside.ogg'; }],
  ['non-string audio filename', entry => { entry.recording.audioFile = 12; }],
  ['invalid record ID', entry => { entry.recording.id = -1; }],
  ['non-object recording', entry => { entry.recording = []; }],
  ['missing referenced audio', entry => { entry.recording.audioFile = '123.missing.ogg'; }],
  ['invalid deletion date', entry => { entry.deletedAt = {}; }],
]) {
  test(`malformed journal ${label} rejects restore before any index or asset change`, async t => {
    const { root, assets, library, trash, record } = await fixture(t);
    const entry = await trash.moveToTrash(record.id);
    await library.importNote('keep existing library intact');
    const libraryBefore = await fs.readFile(path.join(root, 'library.json'));
    const dir = path.join(root, 'WindowsTrash', entry.id);
    const file = path.join(dir, 'entry.json');
    const invalid = JSON.parse(await fs.readFile(file, 'utf8'));
    corrupt(invalid);
    await fs.writeFile(file, JSON.stringify(invalid));
    const manifestBefore = await fs.readFile(file);
    await assert.rejects(trash.restore(entry.id));
    assert.deepEqual(await fs.readFile(path.join(root, 'library.json')), libraryBefore);
    assert.deepEqual(await fs.readFile(file), manifestBefore);
    for (const [name, bytes] of Object.entries(assets)) {
      assert.deepEqual(await fs.readFile(path.join(dir, name)), bytes);
      await assert.rejects(fs.stat(path.join(root, name)), { code: 'ENOENT' });
    }
    assert.equal((await library.list()).length, 1);
  });
}

test('process exit during explicit deletion keeps manifest for deliberate retry', async t => {
  const { spawnSync } = await import('node:child_process');
  const { root, trash, record } = await fixture(t);
  const entry = await trash.moveToTrash(record.id);
  const moduleURL = new URL('./index.mjs', import.meta.url).href;
  const source = `import { RecordingTrash } from ${JSON.stringify(moduleURL)}; const trash = new RecordingTrash(${JSON.stringify(root)}, { checkpoint: async stage => { if (stage === 'delete:unlinked') process.exit(72); } }); await trash.deleteForever(${JSON.stringify(entry.id)});`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' });
  assert.equal(result.status, 72, result.stderr);
  const file = path.join(root, 'WindowsTrash', entry.id, 'entry.json');
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).state, 'deleting');
  await assert.rejects(trash.deleteForever(entry.id), /stale .library-write-lock/);
  await fs.rmdir(path.join(root, '.library-write-lock'));
  await trash.deleteForever(entry.id);
  assert.deepEqual(await trash.list(), []);
});

test('EPERM at final directory removal leaves harmless empty entry and explicit retry succeeds', async t => {
  const { root, trash, library, record } = await fixture(t);
  const entry = await trash.moveToTrash(record.id);
  const dir = path.join(root, 'WindowsTrash', entry.id);
  const canonicalDir = await fs.realpath(dir);
  const originalRmdir = fs.rmdir;
  fs.rmdir = async function (target, ...args) {
    if (target === canonicalDir) throw Object.assign(new Error('injected final rmdir EPERM'), { code: 'EPERM' });
    return originalRmdir.call(fs, target, ...args);
  };
  try { await assert.rejects(trash.deleteForever(entry.id), { code: 'EPERM' }); }
  finally { fs.rmdir = originalRmdir; }
  assert.deepEqual(await fs.readdir(dir), []);
  const restarted = new RecordingTrash(new RecordingLibrary(root));
  assert.deepEqual(await restarted.list(), []);
  const note = await library.importNote('another recording');
  const next = await restarted.moveToTrash(note.id);
  assert.equal((await restarted.list())[0].id, next.id);
  assert.deepEqual(await restarted.deleteForever(entry.id), { id: entry.id, deleted: true });
  await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
});

test('missing manifest with remaining evidence is never treated as terminal empty entry', async t => {
  const { root, trash, record } = await fixture(t);
  const entry = await trash.moveToTrash(record.id);
  const dir = path.join(root, 'WindowsTrash', entry.id);
  await fs.unlink(path.join(dir, 'entry.json'));
  const before = await fs.readFile(path.join(dir, '123.ogg'));
  await assert.rejects(trash.list(), { code: 'ENOENT' });
  await assert.rejects(trash.deleteForever(entry.id), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(path.join(dir, '123.ogg')), before);
});
