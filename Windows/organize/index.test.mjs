import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ProjectOrganizer, cleanTag } from './index.mjs';
import { RecordingLibrary } from '../library/index.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-organize-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const records = [{ id: 1, title: 'Original', tags: ['#客户', 'existing'], unknown: { nested: [1, 2] }, audioFile: '1.wav' }, { id: 2 }];
  await fs.writeFile(path.join(root, 'library.json'), JSON.stringify(records));
  await fs.writeFile(path.join(root, '1.wav'), 'audio untouched');
  return { root, organizer: new ProjectOrganizer(root), library: new RecordingLibrary(root) };
}

test('Mac project format, grapheme names, unknown fields and explicit safe removal', async t => {
  const { root, organizer, library } = await fixture(t);
  const project = await organizer.createProject('  工作  ');
  assert.match(project.id, /^[0-9A-F-]{36}$/);
  assert.ok(Math.abs(project.created - (Date.now() - Date.UTC(2001, 0, 1)) / 1000) < 5);
  assert.equal((await organizer.createProject('工作')).id, project.id);
  await fs.writeFile(path.join(root, 'projects.json'), JSON.stringify([{ ...project, unknown: { retained: true } }]));
  const renamed = await organizer.renameProject(project.id.toLowerCase(), '👨‍👩‍👧‍👦'.repeat(41));
  assert.equal(renamed.name, '👨‍👩‍👧‍👦'.repeat(40));
  assert.deepEqual(renamed.unknown, { retained: true });
  await organizer.moveRecordings([1], project.id.toLowerCase());
  assert.equal((await organizer.recordingsInProject(project.id)).length, 1);
  const before = await fs.readFile(path.join(root, 'projects.json'), 'utf8');
  await assert.rejects(organizer.removeProject(project.id), /not empty/);
  assert.equal(await fs.readFile(path.join(root, 'projects.json'), 'utf8'), before);
  await organizer.moveRecordings([1], null);
  assert.equal(await organizer.removeProject(project.id), true);
  assert.equal(await organizer.removeProject(project.id), false);
  assert.deepEqual((await library.get(1)).unknown, { nested: [1, 2] });
  assert.equal('project' in await library.get(1), false);
  assert.equal(await fs.readFile(path.join(root, '1.wav'), 'utf8'), 'audio untouched');
});

test('Mac tag normalization, duplicate suppression, rename merging and AI edit protection', async t => {
  const { organizer, library } = await fixture(t);
  assert.equal(cleanTag(' ＃#客户#\n'), '客户');
  await organizer.addTag(1, '＃客户');
  assert.deepEqual((await library.get(1)).tags, ['#客户', 'existing']);
  await organizer.addTag(2, ' 客户 ');
  assert.equal(await organizer.renameTag('客户', '#existing'), 2);
  assert.deepEqual((await library.get(1)).tags, ['existing']);
  assert.deepEqual(await organizer.listTags(), [{ name: 'existing', count: 2 }]);
  assert.equal((await organizer.recordingsTagged('#existing')).length, 2);
  await library.update(1, { tags: ['AI replacement'] }, { preserveAnalysis: true });
  assert.deepEqual((await library.get(1)).tags, ['existing']);
  await organizer.removeTag(1, '#existing');
  assert.equal(await organizer.deleteTag('existing'), 1);
  assert.deepEqual(await organizer.listTags(), []);
  assert.equal((await library.get(2)).tagsEdited, true);
});

test('multiple organizers and library updates serialize without lost changes', async t => {
  const { root, organizer, library } = await fixture(t);
  const other = new ProjectOrganizer(root);
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? other : organizer).createProject(`Project ${i}`)));
  assert.equal((await organizer.listProjects()).length, 20);
  await Promise.all([
    organizer.addTag(1, 'one'), other.addTag(1, 'two'),
    library.update(1, { title: 'New title' }),
    organizer.moveRecordings([1], results[0].id), other.setStar([1, 2], true),
  ]);
  const record = await library.get(1);
  assert.equal(record.title, 'New title');
  assert.equal(record.starred, true);
  assert.equal(record.project, results[0].id);
  assert.deepEqual(new Set(record.tags), new Set(['#客户', 'existing', 'one', 'two']));
  assert.deepEqual(record.unknown, { nested: [1, 2] });
  assert.equal((await fs.readdir(root)).some(name => name.endsWith('.tmp') || name.endsWith('-lock')), false);
});

test('invalid inputs and malformed files fail without replacing stored bytes', async t => {
  const { root, organizer } = await fixture(t);
  const file = path.join(root, 'library.json');
  const before = await fs.readFile(file, 'utf8');
  await assert.rejects(organizer.moveRecordings([1, 99], null), /not found/);
  await assert.rejects(organizer.moveRecordings([1], '00000000-0000-0000-0000-000000000001'), /not found/);
  await assert.rejects(organizer.addTag(1, ' # '), /empty/);
  assert.equal(await fs.readFile(file, 'utf8'), before);
  const projects = path.join(root, 'projects.json');
  await fs.writeFile(projects, '{broken');
  await assert.rejects(organizer.createProject('safe'));
  assert.equal(await fs.readFile(projects, 'utf8'), '{broken');
  assert.equal(await fs.readFile(file, 'utf8'), before);
  await fs.writeFile(file, JSON.stringify([{ id: 1, tags: ['x'] }, { id: 2, tags: 3 }]));
  const malformed = await fs.readFile(file, 'utf8');
  await assert.rejects(organizer.renameTag('x', 'y'), /Invalid recording tags/);
  assert.equal(await fs.readFile(file, 'utf8'), malformed);
});

test('existing write lock rejects safely and project symlinks are refused', async t => {
  const { root, organizer } = await fixture(t);
  await fs.mkdir(path.join(root, '.library-write-lock'));
  await assert.rejects(organizer.createProject('blocked'), /busy/);
  await fs.rmdir(path.join(root, '.library-write-lock'));
  const outside = path.join(root, 'outside.json');
  await fs.writeFile(outside, '[]');
  await fs.symlink(outside, path.join(root, 'projects.json'));
  await assert.rejects(organizer.createProject('blocked'), /regular/);
  assert.equal(await fs.readFile(outside, 'utf8'), '[]');
});

test('canonical Unicode equivalence matches Swift project and tag identity', async t => {
  const { root, organizer, library } = await fixture(t);
  const decomposed = 'Cafe\u0301';
  const composed = 'Café';
  const project = await organizer.createProject(decomposed);
  assert.equal((await organizer.createProject(composed)).id, project.id);
  assert.equal((await organizer.listProjects()).length, 1);
  await fs.writeFile(path.join(root, 'library.json'), JSON.stringify([
    { id: 1, tags: [decomposed, composed, 'target'] }, { id: 2, tags: [decomposed] },
  ]));
  assert.deepEqual(await organizer.listTags(), [{ name: composed, count: 2 }, { name: 'target', count: 1 }]);
  assert.equal((await organizer.recordingsTagged(composed)).length, 2);
  await organizer.addTag(2, composed);
  assert.deepEqual((await library.get(2)).tags, [decomposed]);
  await organizer.removeTag(2, composed);
  assert.deepEqual((await library.get(2)).tags, []);
  assert.equal(await organizer.renameTag(decomposed, 'target'), 1);
  assert.deepEqual((await library.get(1)).tags, ['target']);
  await organizer.addTag(2, decomposed);
  assert.equal(await organizer.deleteTag(composed), 1);
  assert.deepEqual((await library.get(2)).tags, []);
});

test('project operations do not attempt library writes and failed project commits preserve both files', async t => {
  const { root, organizer } = await fixture(t);
  const libraryFile = path.join(root, 'library.json');
  const before = await fs.readFile(libraryFile, 'utf8');
  const originalOpen = fs.open;
  t.mock.method(fs, 'open', async (file, ...args) => {
    if (path.basename(String(file)).startsWith('.library-')) throw new Error('Injected library write failure');
    return originalOpen.call(fs, file, ...args);
  });
  const project = await organizer.createProject('safe');
  await organizer.renameProject(project.id, 'renamed');
  assert.equal(await fs.readFile(libraryFile, 'utf8'), before);
  const projectFile = path.join(root, 'projects.json');
  const projectsBefore = await fs.readFile(projectFile, 'utf8');
  const originalRename = fs.rename;
  t.mock.method(fs, 'rename', async (source, destination) => {
    if (path.basename(String(destination)) === 'projects.json') throw new Error('Injected project commit failure');
    return originalRename.call(fs, source, destination);
  });
  await assert.rejects(organizer.createProject('must not persist'), /Injected project commit failure/);
  await assert.rejects(organizer.renameProject(project.id, 'must not persist'), /Injected project commit failure/);
  await assert.rejects(organizer.removeProject(project.id), /Injected project commit failure/);
  assert.equal(await fs.readFile(projectFile, 'utf8'), projectsBefore);
  assert.equal(await fs.readFile(libraryFile, 'utf8'), before);
  assert.equal((await fs.readdir(root)).some(name => name.endsWith('.tmp') || name.endsWith('-lock')), false);
  t.mock.restoreAll();
  assert.equal(await organizer.removeProject(project.id), true);
  assert.equal(await fs.readFile(libraryFile, 'utf8'), before);
});
