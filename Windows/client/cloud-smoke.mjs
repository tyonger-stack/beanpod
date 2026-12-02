import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { RecordingLibrary } from '../library/index.mjs';
const root = path.resolve(import.meta.dirname, '..');
const out = path.resolve(root, '../.omo/evidence/settings-parity/cloud');
await mkdir(out, { recursive: true });
const libraryDir = path.join(out, `library-${Date.now()}`);
const library = new RecordingLibrary(libraryDir);
const wav = Buffer.alloc(44 + 16000 * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
const wavPath = path.join(out, `source-${Date.now()}.wav`); await writeFile(wavPath, wav);
const item = await library.importAudio(wavPath, { title: '音频验收' });
let mode = 'ok'; const requests = []; const observations = [];
const server = createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString(); requests.push({ url: req.url, authenticated: req.headers.authorization === 'Bearer session-test-secret', audio: body.includes('filename='), text: body.includes('服务转写正文') });
  if (mode === 'error') { res.writeHead(503); res.end('{}'); return; }
  if (mode === 'slow') await new Promise(resolve => setTimeout(resolve, 1800));
  const data = req.url.endsWith('/audio/transcriptions') ? { text: '服务转写正文' } : { choices: [{ message: { content: JSON.stringify({ title: '模型标题', summary: '测试摘要', sections: [{ heading: '要点', items: ['核对事项'] }], todos: ['跟进任务'], tags: ['验收'], people: [] }) } }] };
  res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
const app = await electron.launch({ args: [root], env: { ...process.env, BEANPOD_LIBRARY_DIR: libraryDir } });
try {
  const page = await app.firstWindow(); page.setDefaultTimeout(12000);
  await page.getByText('音频验收', { exact: true }).click(); await page.waitForSelector('#editor:not([hidden])');
  await page.fill('#title', '用户标题'); await page.click('button[type=submit]'); await page.waitForFunction(() => document.getElementById('status').textContent === '更改已保存。');
  const opened = app.waitForEvent('window');
  await page.click('#model-settings');
  const settings = await opened;
  await settings.waitForURL('beanpod://app/settings.html');
  assert.ok(settings, 'model settings opens in a separate window');
  await settings.locator('[data-cloud-focus="cloud-asr"]').click();
  await settings.fill('#cloud-url', baseURL); await settings.fill('#cloud-asr', 'asr-test'); await settings.fill('#cloud-model', 'chat-test'); await settings.fill('#cloud-key', 'session-test-secret'); await settings.click('#cloud-configure');
  await settings.waitForFunction(() => !document.getElementById('cloud-dialog').open && document.getElementById('cloud-key').value === ''); await page.bringToFront(); assert.equal(requests.length, 0); observations.push('PASS configuration sends no data and clears password field');
  await page.click('#transcribe'); await page.waitForFunction(() => document.getElementById('status').textContent === '转写已保存。'); assert.equal(await page.inputValue('#transcript'), '服务转写正文'); assert.ok(requests[0].audio && requests[0].authenticated, JSON.stringify(requests)); observations.push('PASS explicit transcribe uploads audio using session key and persists returned transcript');
  await page.click('#analyze'); await page.waitForFunction(() => document.getElementById('status').textContent === '整理结果已保存。');
  assert.equal(await page.inputValue('#title'), '用户标题'); assert.match(await page.locator('#analysis').innerText(), /测试摘要[\s\S]*核对事项[\s\S]*跟进任务/);
  let stored = await library.get(item.id); assert.equal(stored.todos[0].done, false); assert.match(stored.todos[0].id, /^[0-9a-f-]{36}$/); assert.ok(requests[1].text); observations.push('PASS organize shows summary/sections/todos, preserves manual title and stores UUID todo');
  mode = 'slow'; await page.click('#analyze'); await page.fill('#transcript', '请求期间新增文字'); await page.waitForFunction(() => document.getElementById('status').textContent.includes('返回结果已丢弃'));
  assert.equal(await page.inputValue('#transcript'), '请求期间新增文字'); assert.equal((await library.get(item.id)).transcript, '服务转写正文'); observations.push('PASS unsaved edit while request runs discards response without overwriting editor');
  await page.click('button[type=submit]'); await page.waitForFunction(() => document.getElementById('status').textContent === '更改已保存。');
  mode = 'error'; await page.click('#analyze'); await page.waitForFunction(() => document.getElementById('status').textContent.includes('HTTP 503')); observations.push('PASS service error shown without altering stored result');
  await settings.bringToFront(); await settings.locator('[data-cloud-focus="cloud-model"]').click(); await settings.fill('#cloud-timeout', '1'); await settings.fill('#cloud-key', 'session-test-secret'); await settings.click('#cloud-configure'); await settings.waitForFunction(() => !document.getElementById('cloud-dialog').open && document.getElementById('cloud-key').value === ''); await page.bringToFront();
  mode = 'slow'; await page.click('#analyze'); await page.waitForFunction(() => document.getElementById('status').textContent.includes('超时')); observations.push('PASS configured timeout aborts request and reports failure');
  assert.ok(!(await readFile(path.join(libraryDir, 'library.json'), 'utf8')).includes('session-test-secret'));
  await settings.reload(); await settings.waitForSelector('#asr-status'); await settings.locator('[data-cloud-focus="cloud-asr"]').click(); assert.equal(await settings.inputValue('#cloud-key'), ''); assert.equal(await settings.inputValue('#cloud-url'), baseURL); assert.equal('key' in (await settings.evaluate(() => window.beanpod.getSettings())).cloud, false); await settings.click('#cloud-close'); await page.reload(); observations.push('PASS reload never restores key into settings; library never contains key; session service metadata survives reload');
  await page.getByText('用户标题', { exact: true }).click(); await page.screenshot({ path: path.join(out, 'cloud-desktop.png') });
  await writeFile(path.join(out, 'result.json'), JSON.stringify({ invocation: 'node Windows/client/cloud-smoke.mjs', observations, requests, libraryDir }, null, 2)); console.log(observations.join('\n'));
} catch (error) { console.error(error); const page = await app.firstWindow(); console.error(await page.locator('body').innerText()); throw error; }
finally { await app.evaluate(({ app }) => app.exit()); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
