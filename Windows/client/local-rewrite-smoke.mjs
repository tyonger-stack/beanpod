import { _electron as electron } from 'playwright';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { RecordingLibrary } from '../library/index.mjs';
import { waitForAppWindow } from './app-window-smoke.mjs';
const root = path.resolve(import.meta.dirname, '..');
const artifact = path.resolve(process.env.BEANPOD_TEST_ASAR || root);
const base = path.resolve(root, '../.omo/evidence/long-rewrite-023/ui');
const out = path.join(base, `run-${Date.now()}`);
await mkdir(out, { recursive: true });
const profile = path.join(out, 'profile');
await mkdir(profile);
const sourceFingerprint = {};
for (const name of ['client/main.mjs', 'local/cli.mjs', 'rewrite/local-material.mjs', 'rewrite/index.mjs', 'client/renderer.js']) {
  try { const bytes = await readFile(path.join(root, name)); sourceFingerprint[name] = createHash('sha256').update(bytes).digest('hex'); } catch {}
}
let artifactSha256; try { artifactSha256 = createHash('sha256').update(await readFile(artifact)).digest('hex'); } catch {}
await writeFile(path.join(out, 'source-fingerprint.json'), JSON.stringify({ artifact, artifactSha256, sourceFingerprint }, null, 2));
await writeFile(path.join(out, 'model.gguf'), 'explicit controlled CLI fixture, not a real model');
const config = { provider: 'llama', executable: path.join(root, 'scripts', 'test-fixtures', 'rewrite-cli.mjs'), modelPath: path.join(out, 'model.gguf'), model: 'controlled-ui-fixture.gguf', timeoutSeconds: 300 };
await writeFile(path.join(profile, 'models.json'), JSON.stringify({ analysis: config, analysisLocal: config }));
await writeFile(path.join(profile, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', llamaAcceleration: 'cpu', analysisMode: 'local', autoProcess: false, profession: '项目经理' }));
const library = new RecordingLibrary(path.join(out, 'library'));
const long = await library.importNote('待通过编辑器粘贴正文', { title: '长文改写验收' });
const short = await library.importNote('项目会议：请于周五交付。', { title: '短文对照' });
const facts = Array.from({ length: 40 }, (_, i) => `【事实${String(i + 1).padStart(3, '0')}】第${i + 1}组由李明负责，12月${i % 28 + 1}日交付${100 + i}件。`);
const material = facts.map((fact, i) => `${fact}\n${'讨论中反复确认项目进度，需要保留负责人、期限和具体数量，不增加未经记录的结论。'.repeat(28)}\n第${i + 1}段讨论结束。`).join('\n\n');
await writeFile(path.join(out, 'long-material.txt'), material);
await writeFile(path.join(out, 'control.json'), JSON.stringify({ scenario: 'setup' }));
const actions = [], results = [], errors = [];
let app, page, server;
function log(scenario, action, details = {}) { const row = { at: new Date().toISOString(), scenario, action, ...details }; actions.push(row); console.log(JSON.stringify(row)); }
async function calls(scenario) { try { return (await readFile(path.join(out, 'calls.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse).filter(row => row.scenario === scenario); } catch { return []; } }
async function control(scenario, options = {}) { await writeFile(path.join(out, 'control.json'), JSON.stringify({ scenario, ...options })); }
async function waitForCall(scenario) { for (let i = 0; i < 200; i++) { if ((await calls(scenario)).some(row => row.event === 'start')) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error('CLI did not start'); }
async function done() { await page.waitForFunction(() => document.getElementById('cloud-cancel').hidden, null, { timeout: 30000 }); return page.locator('#status').innerText(); }
async function snapshot(scenario) {
  await page.screenshot({ path: path.join(out, `${scenario}.png`), fullPage: true });
  const state = { status: await page.locator('#status').innerText(), records: await library.list(), selectedTitle: await page.inputValue('#title'), rewriteHeadings: await page.locator('#rewrite-results h3').allTextContents() };
  await writeFile(path.join(out, `${scenario}-state.json`), JSON.stringify(state, null, 2));
  return state;
}
async function scenario(id, criterion, invocation, fn) {
  log(id, 'surface and exact invocation', { surface: 'Electron desktop renderer, Playwright real controls', invocation });
  try { await fn(); const state = await snapshot(id); results.push({ scenarioId: id, criterion, surface: 'Electron desktop renderer', invocation, verdict: 'PASS', artifactRefs: [`${id}.png`, `${id}-state.json`, 'actions.json', 'calls.jsonl'], status: state.status }); }
  catch (error) { await snapshot(id).catch(() => {}); results.push({ scenarioId: id, criterion, surface: 'Electron desktop renderer', invocation, verdict: 'FAIL', error: error.stack, artifactRefs: [`${id}.png`, `${id}-state.json`, 'actions.json', 'calls.jsonl'] }); console.error(error); }
  await writeFile(path.join(out, 'actions.json'), JSON.stringify(actions, null, 2));
  await writeFile(path.join(out, 'result.json'), JSON.stringify({ artifact, out, platform: process.platform, materialBytes: Buffer.byteLength(material), materialCharacters: material.length, results, errors, limitation: 'External llama process uses a deterministic test fixture. No assertion of model semantic quality or Windows PE behavior.' }, null, 2));
}
async function launch() {
  app = await electron.launch({ ...(process.env.BEANPOD_QA_ELECTRON ? { executablePath: process.env.BEANPOD_QA_ELECTRON } : {}), args: [artifact], env: { ...process.env, BEANPOD_USER_DATA_DIR: profile, BEANPOD_LIBRARY_DIR: library.rootDir, BEANPOD_REWRITE_FIXTURE: out } });
  page = await waitForAppWindow(app); page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('index.html')); window.setSize(1440, 960); window.show(); window.focus(); });
  await page.click('#show-library');
}
async function openRecord(title) { await page.getByRole('button', { name: new RegExp('^' + title + ' 文字笔记') }).click(); await page.click('#tab-rewrite'); }
try {
  await launch();
  await openRecord('长文改写验收');
  await page.click('#tab-transcript');
  await page.fill('#transcript', material);
  await page.locator('#editor button[type=submit]').click();
  await page.waitForFunction(() => document.getElementById('status').textContent === '更改已保存。');
  await page.click('#tab-rewrite');
  await page.selectOption('#rewrite-mode', 'email');
  await page.fill('#rewrite-extra', '保留全部事实编号、负责人、日期和数量。不要补造事实。');
  log('setup', 'pasted and saved Chinese material via editor', { bytes: Buffer.byteLength(material), paragraphs: facts.length });
  await scenario('S1-long', 'C1 long local rewrite chunks and saves exactly once', 'select email; fill #rewrite-extra; click #rewrite-run; inspect all CLI prompts and saved rewrites', async () => {
    await control('S1-long'); await page.click('#rewrite-run'); assert.equal(await done(), '改写已保存。');
    const rows = await calls('S1-long'); const starts = rows.filter(row => row.event === 'start'); const finals = rows.filter(row => row.event === 'complete' && !row.extraction);
    assert.ok(starts.length > 2); assert.equal(finals.length, 1);
    for (const row of starts) { assert.equal(row.args[row.args.indexOf('-c') + 1], '16384'); assert.ok(row.args.includes('--no-context-shift')); }
    assert.match(finals[0].prompt, /会后跟进邮件/); assert.match(finals[0].prompt, /保留全部事实编号/);
    const saved = await library.get(long.id); assert.equal(saved.rewrites.length, 1); for (const fact of facts) assert.ok(saved.rewrites[0].text.includes(fact));
    assert.equal(await page.locator('#rewrite-results h3').count(), 1);
  });
  await scenario('S2-context', 'C2 context failure retries with a smaller prompt budget', 'set CLI first-call context overflow; click #rewrite-run; compare first and second CLI prompt sizes', async () => {
    const before = (await library.get(long.id)).rewrites?.length || 0;
    await control('S2-context', { failFirst: true }); await page.click('#rewrite-run'); assert.equal(await done(), '改写已保存。');
    const rows = await calls('S2-context'); assert.equal(rows.filter(row => row.event === 'context-error').length, 1);
    const starts = rows.filter(row => row.event === 'start'); assert.ok(starts[1].bytes < starts[0].bytes);
    const saved = await library.get(long.id); assert.equal(saved.rewrites.length, before + 1); for (const fact of facts) assert.ok(saved.rewrites.at(-1).text.includes(fact));
  });
  await scenario('S3-cancel', 'C3 cancellation preserves existing rewrites and transcript', 'delay CLI 1500ms; click #rewrite-run; wait first process; click #rewrite-cancel', async () => {
    const before = await library.get(long.id);
    await control('S3-cancel', { delay: 1500 }); await page.click('#rewrite-run'); await waitForCall('S3-cancel');
    await page.screenshot({ path: path.join(out, 'S3-inflight.png') });
    await page.click('#rewrite-cancel'); assert.match(await done(), /取消/); await new Promise(resolve => setTimeout(resolve, 1700));
    const after = await library.get(long.id); assert.deepEqual(after.rewrites, before.rewrites); assert.equal(after.transcript, before.transcript);
    assert.equal((await calls('S3-cancel')).filter(row => row.event === 'start').length, 1);
  });
  await scenario('S4-draft', 'C4 edits made during inference are preserved and stale output discarded', 'delay CLI 180ms; click #rewrite-run; wait first process; fill #title with unsaved draft', async () => {
    const before = await library.get(long.id);
    await control('S4-draft', { delay: 180 }); await page.click('#rewrite-run'); await waitForCall('S4-draft'); await page.fill('#title', '未保存的长文草稿标题');
    assert.match(await done(), /丢弃/); assert.equal(await page.inputValue('#title'), '未保存的长文草稿标题');
    await snapshot('S4-draft-preserved');
    log('S4-draft', 'observed discarded result and preserved unsaved title', { title: await page.inputValue('#title'), status: await page.locator('#status').innerText() });
    const after = await library.get(long.id); assert.deepEqual(after.rewrites, before.rewrites); assert.equal(after.title, before.title);
    await page.click('#rewrite-run'); assert.match(await page.locator('#status').innerText(), /请先保存/);
    await page.fill('#title', before.title); await page.locator('#editor button[type=submit]').click();
  });
  await scenario('S5-short', 'C5 short local rewrite uses a single final call', 'open 短文对照; select email; click #rewrite-run', async () => {
    await openRecord('短文对照'); await page.selectOption('#rewrite-mode', 'email'); await control('S5-short'); await page.click('#rewrite-run'); assert.equal(await done(), '改写已保存。');
    const rows = await calls('S5-short'); assert.equal(rows.filter(row => row.event === 'start').length, 1); assert.equal(rows.find(row => row.event === 'complete').extraction, false); assert.equal((await library.get(short.id)).rewrites.length, 1);
  });
  await scenario('S6-cap', 'C6 output capped by token budget never saves a truncated rewrite', 'set CLI eval runs equal to maxTokens minus one and emit fake EOS; click #rewrite-run', async () => {
    const before = await library.get(short.id); await control('S6-cap', { outputLimit: true }); await page.click('#rewrite-run'); const status = await done(); assert.notEqual(status, '改写已保存。'); assert.match(status, /长度|上限|完整|截断/); assert.deepEqual((await library.get(short.id)).rewrites, before.rewrites);
  });
  await scenario('S6-error', 'C6 non-context model failure does not retry or save', 'set CLI non-context error; click #rewrite-run', async () => {
    const before = await library.get(short.id); await control('S6-error', { failure: true }); await page.click('#rewrite-run'); assert.match(await done(), /failed to load model/); assert.equal((await calls('S6-error')).filter(row => row.event === 'start').length, 1); assert.deepEqual((await library.get(short.id)).rewrites, before.rewrites);
  });
  await app.evaluate(({ app }) => app.exit()); app = undefined;
  let requests = [];
  server = createServer(async (request, response) => { let body = ''; for await (const chunk of request) body += chunk; requests.push({ url: request.url, body: JSON.parse(body) }); response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ choices: [{ message: { content: '各位同事：请于周五交付。谢谢。' }, finish_reason: 'stop' }] })); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const cloud = { baseURL: `http://127.0.0.1:${server.address().port}/v1`, model: 'controlled-cloud', timeoutSeconds: 30 };
  await writeFile(path.join(profile, 'models.json'), JSON.stringify({ analysis: cloud, analysisCloud: cloud }));
  await writeFile(path.join(profile, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', analysisMode: 'cloud', autoProcess: false }));
  await launch(); await openRecord('短文对照');
  await scenario('S7-cloud', 'C7 normal cloud route remains one request and one saved rewrite', 'restart same isolated library with cloud profile; select email; click #rewrite-run', async () => {
    const before = await library.get(short.id); await page.selectOption('#rewrite-mode', 'email'); await page.click('#rewrite-run'); assert.equal(await done(), '改写已保存。'); assert.equal(requests.length, 1); assert.match(JSON.stringify(requests[0]), /会后跟进邮件/); assert.equal((await library.get(short.id)).rewrites.length, (before.rewrites?.length || 0) + 1); await writeFile(path.join(out, 'cloud-requests.json'), JSON.stringify(requests, null, 2));
  });
  if (process.env.BEANPOD_QA_NATIVE_HOLD === '1') {
    const before = (await library.get(short.id)).rewrites.length;
    await writeFile(path.join(base, 'native-ready.json'), JSON.stringify({ out, title: '短文对照', before, instruction: 'Use CUA to click the existing rewrite button once, capture AX and OS screenshots, then create native-done.' }, null, 2));
    log('S8-native', 'waiting for OS-level CUA click on existing rewrite button', { out, before });
    let finished = false;
    for (let i = 0; i < 600; i++) { try { await readFile(path.join(out, 'native-done')); finished = true; break; } catch {} await new Promise(resolve => setTimeout(resolve, 500)); }
    await scenario('S8-native', 'C8 native OS activation saves exactly one rewrite', 'Use native-click.swift TARGET_PID --click to AXPress 生成改写; capture target window with screencapture -l; inspect screenshot and disk', async () => {
      assert.ok(finished, 'Native CUA scenario completed within 300 seconds');
      assert.equal((await library.get(short.id)).rewrites.length, before + 1);
      assert.equal(await page.locator('#status').innerText(), '改写已保存。');
    });
  }
} catch (error) { errors.push(error.stack); console.error(error); }
finally { if (app) await app.evaluate(({ app }) => app.exit()).catch(() => {}); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } }
await writeFile(path.join(out, 'actions.json'), JSON.stringify(actions, null, 2));
await writeFile(path.join(out, 'result.json'), JSON.stringify({ artifact, out, platform: process.platform, materialBytes: Buffer.byteLength(material), results, errors, limitation: 'The real Electron renderer calls its unchanged IPC and llama subprocess path. The external process is a controlled fixture, so this proves orchestration and persistence, not model quality or Windows PE execution.' }, null, 2));
await writeFile(path.join(base, 'latest-run.txt'), out + '\n');
console.log(JSON.stringify({ out, results: results.map(row => ({ id: row.scenarioId, verdict: row.verdict })), errors }, null, 2));
if (errors.length || results.length !== (process.env.BEANPOD_QA_NATIVE_HOLD === '1' ? 9 : 8) || results.some(row => row.verdict !== 'PASS')) process.exitCode = 1;
