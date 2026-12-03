import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RecordingLibrary } from '../library/index.mjs';
import { polishAfterSummary } from './transcript-assist.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'beanpod-polish-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = new RecordingLibrary(root);
  const record = await library.importNote('今天开会\n请保留我的修改');
  const source = await library.update(record.id, { segments: [{ start: 1, end: 2, text: '今天开会', speaker: 1, future: true }, { start: 3, text: '请保留我的修改', clean: '手工修改' }], marks: [1], speakers: ['甲', '乙'] });
  const saved = await library.update(record.id, { summary: '已保存的摘要' });
  return { library, source, saved };
}
const config = { provider: 'llama', model: 'local', fallback: { baseURL: 'https://must-not-send.invalid', model: 'cloud' } };
const chat = async (route, _, payload) => {
  assert.equal(route.fallback, undefined);
  assert.equal(payload.lines.length, 1);
  return { lines: payload.lines.map(line => ({ ...line, text: line.text + '。' })) };
};

test('normal post-summary polish persists clean only and protects raw, timestamps and existing clean', async t => {
  const { library, source, saved } = await fixture(t);
  const result = await polishAfterSummary(library, saved, { source, config, chat });
  assert.equal(result.summary, saved.summary); assert.equal(result.transcript, source.transcript);
  assert.deepEqual(result.segments, [{ ...source.segments[0], clean: '今天开会。' }, source.segments[1]]);
  assert.deepEqual(result.marks, source.marks); assert.deepEqual(result.speakers, source.speakers);
  assert.deepEqual((await library.get(saved.id)).segments, result.segments);
});

test('explicit assistance skips automatic polish and failed model keeps persisted summary', async t => {
  const { library, source, saved } = await fixture(t);
  for (const mode of ['local', 'analysis']) assert.deepEqual(await polishAfterSummary(library, saved, { mode, source, config, chat: () => { throw Error('must not call'); } }), saved);
  assert.deepEqual(await polishAfterSummary(library, saved, { source, config, chat: async () => { throw Error('offline'); } }), saved);
  assert.equal((await library.get(saved.id)).summary, '已保存的摘要');
});

test('concurrent user clean edit wins over stale model response', async t => {
  const { library, source, saved } = await fixture(t);
  await polishAfterSummary(library, saved, { source, config, chat: async (...args) => {
    await library.update(saved.id, { segments: [{ ...source.segments[0], clean: '用户刚改的句子' }, source.segments[1]] });
    return chat(...args);
  } });
  assert.equal((await library.get(saved.id)).segments[0].clean, '用户刚改的句子');
});
