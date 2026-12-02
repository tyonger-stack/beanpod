import { _electron as electron } from 'playwright';
import { RecordingLibrary } from '../library/index.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
const root = path.resolve(import.meta.dirname, '..');
const out = path.resolve(root, '../.omo/evidence/client/regressions'); await mkdir(out, { recursive: true });
const dir = path.join(out, `library-${Date.now()}`);
const lib = new RecordingLibrary(dir);
const note = await lib.importNote('original', { title: 'review' });
await writeFile(path.join(dir, 'library.json'), JSON.stringify([{ ...note, tagsEdited: true, tags: ['manual'], todos: [{ id: '01234567-89ab-cdef-0123-456789abcdef', text: 'task', done: true }] }]));
const observations = [];
const server = createServer(async (req, res) => {
  for await (const chunk of req) {}
  res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 'generated', summary: 'summary', sections: [], todos: ['task', 'new task'], tags: ['model'], people: [] }) } }] }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const app = await electron.launch({ args: [root], env: { ...process.env, BEANPOD_USER_DATA_DIR: path.join(out, `profile-${Date.now()}`), BEANPOD_LIBRARY_DIR: dir } });
try {
  const page = await app.firstWindow(); await page.waitForFunction(() => window.beanpodUI); await page.evaluate(() => window.beanpodI18n.setLanguage('zh-Hans')); await page.click('#show-library'); page.setDefaultTimeout(12000);
  await page.getByText('review', { exact: true }).click(); await page.waitForSelector('#editor:not([hidden])');
  await app.evaluate(() => { const fs = process.getBuiltinModule('fs').promises; const rename = fs.rename; fs.rename = async (...args) => { await new Promise(resolve => setTimeout(resolve, 700)); return rename(...args); }; });
  await page.fill('#transcript', 'submitted'); await page.click('#editor button[type=submit]'); await page.fill('#transcript', 'new unsaved text after clicking Save');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('之后的编辑仍未保存'));
  assert.equal(await page.inputValue('#transcript'), 'new unsaved text after clicking Save'); assert.equal((await lib.get(note.id)).transcript, 'submitted');
  observations.push('PASS edit during delayed save remains in editor; only submitted snapshot is persisted');
  await page.click('#editor button[type=submit]'); await page.waitForFunction(() => document.getElementById('status').textContent === '更改已保存。');
  assert.equal((await lib.get(note.id)).transcript, 'new unsaved text after clicking Save'); observations.push('PASS second explicit save persists retained newer draft');
  await page.evaluate(async baseURL => { await window.beanpod.configureCloud({ baseURL, key: '', transcriptionModel: 'test', analysisModel: 'test', timeoutSeconds: 10 }); }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.click('#analyze'); await page.waitForFunction(() => document.getElementById('status').textContent === '整理结果已保存。');
  const stored = await lib.get(note.id);
  assert.equal(stored.tagsEdited, true); assert.deepEqual(stored.tags, ['manual']); assert.equal(stored.todos.find(todo => todo.text === 'task').done, true); assert.equal(stored.todos.find(todo => todo.text === 'new task').done, false);
  observations.push('PASS reanalysis preserves manually edited tags and completed matching todo; new todo starts incomplete');
  const token = await page.evaluate(async id => window.beanpod.runCloud(id, 'analyze'), note.id);
  await lib.update(note.id, { todos: stored.todos.map(todo => ({ ...todo, done: true })) });
  await page.evaluate(async token => window.beanpod.applyCloud(token), token);
  assert.ok((await lib.get(note.id)).todos.every(todo => todo.done)); observations.push('PASS completed todos are reconciled from current record when applying result');
  await page.screenshot({ path: path.join(out, 'regression-desktop.png') });
  await writeFile(path.join(out, 'result.json'), JSON.stringify({ invocation: 'node Windows/client/regression-smoke.mjs', observations, dir }, null, 2)); console.log(observations.join('\n'));
} catch (error) { console.error(error); const page = await app.firstWindow(); await page.waitForFunction(() => window.beanpodUI); await page.evaluate(() => window.beanpodI18n.setLanguage('zh-Hans')); await page.click('#show-library'); console.error(await page.locator('body').innerText()); throw error; }
finally { await app.evaluate(({ app }) => app.exit()); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
