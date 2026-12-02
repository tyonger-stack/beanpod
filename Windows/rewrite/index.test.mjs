import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import test from 'node:test';
import { REWRITE_MODES, REWRITE_LIMITS, buildRewriteMaterial, rewriteTranscript } from './index.mjs';

function reply(content = '改写成品。', finish_reason = 'stop') {
  return { choices: [{ message: { role: 'assistant', content }, finish_reason }] };
}

async function mockServer(t, handler) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ path: request.url, method: request.method, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
    handler(request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  });
  const config = { baseURL: `http://127.0.0.1:${server.address().port}/v1/`, model: 'synthetic-text-model', key: 'synthetic-key' };
  return { requests, config };
}

const send = value => (_request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.end(typeof value === 'string' ? value : JSON.stringify(value));
};
const code = expected => error => error.code === expected;

for (const mode of REWRITE_MODES) {
  test(`Mac ${mode.id} mode sends the exact template and additional instruction to the configured text endpoint`, async t => {
    const { requests, config } = await mockServer(t, send(reply(' <think>中间分析</think>\n三项待办，总计 42 元。 ')));
    const source = await readFile(new URL('../../Shared/Domain.swift', import.meta.url), 'utf8');
    const promptSource = source.slice(source.indexOf('var prompt: String {', source.indexOf('enum RewriteTemplate')));
    const swiftPrompt = promptSource.match(new RegExp(`case \\.${mode.id}: "([^"\\n]*)"`))?.[1];
    assert.notEqual(swiftPrompt, undefined, 'mode exists in the Mac prompt registry');
    const result = await rewriteTranscript('会议素材，预算 42 元。', config, { mode: mode.id, extra: '保留金额。', profession: '销售与商务' });
    assert.equal(result, '三项待办，总计 42 元。');
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.path, '/v1/chat/completions');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.authorization, 'Bearer synthetic-key');
    assert.equal(request.body.model, 'synthetic-text-model');
    assert.equal(request.body.temperature, 0.2);
    assert.equal(request.body.response_format, undefined);
    assert.equal(request.body.messages.length, 2);
    assert.equal(request.body.messages[0].role, 'system');
    assert.ok(request.body.messages[0].content.includes(`要求：${swiftPrompt}${swiftPrompt ? '\n另外：' : ''}保留金额。`));
    assert.ok(request.body.messages[0].content.includes('使用者的职业是「销售与商务」'));
    assert.ok(request.body.messages[0].content.includes('不要编造数据或经历'));
    assert.ok(request.body.messages[0].content.includes('保留准确的数值、单位和对应的事实'));
    assert.deepEqual(request.body.messages[1], { role: 'user', content: '会议素材，预算 42 元。' });
  });
}

test('material uses cleaned segments and title/summary without mutating its recording', () => {
  const record = { title: '周会', summary: '讨论预算', transcript: '旧稿', segments: [{ text: '嗯，42 元', clean: '42 元' }, { text: '下周交付' }] };
  const original = structuredClone(record);
  assert.equal(buildRewriteMaterial(record), '标题：周会\n摘要：讨论预算\n\n内容：\n42 元\n下周交付');
  assert.deepEqual(record, original);
  assert.equal(buildRewriteMaterial({ title: '周会', transcript: '新稿', segments: [] }), '标题：周会\n\n内容：\n新稿');
  for (const invalid of [{ title: '只有标题' }, { transcript: '  ' }, { segments: [null] }, { segments: [{}] }, { segments: {} }, { transcript: '稿', summary: {} }]) {
    assert.throws(() => buildRewriteMaterial(invalid), code('INVALID_INPUT'));
  }
});

test('invalid configuration and input are rejected before any request', async () => {
  let requests = 0;
  const options = { fetchImpl: () => { requests++; throw new Error('unexpected request'); } };
  for (const config of [undefined, {}, { baseURL: 'https://example.invalid/v1', model: '' }, { baseURL: '', model: 'model' }, ...['file:///tmp', 'https://user:pass@example.invalid/v1', 'https://example.invalid/v1?x=1', 'https://example.invalid/#fragment'].map(baseURL => ({ baseURL, model: 'model' }))]) {
    await assert.rejects(rewriteTranscript('素材', config, options), code('NOT_CONFIGURED'));
  }
  const config = { baseURL: 'http://127.0.0.1:1/v1', model: 'model' };
  for (const [material, more, expected] of [
    ['', {}, 'INVALID_INPUT'], ['素材', { mode: 'missing' }, 'INVALID_INPUT'], ['素材', { mode: 'custom', extra: ' ' }, 'INVALID_INPUT'],
    ['素材', { extra: {} }, 'INVALID_INPUT'], ['素材', { profession: '' }, 'INVALID_INPUT'], ['素材', { timeoutMs: 0 }, 'INVALID_INPUT'],
    ['素'.repeat(REWRITE_LIMITS.materialBytes), {}, 'INPUT_LIMIT'], ['素材', { extra: 'a'.repeat(REWRITE_LIMITS.instructionBytes + 1) }, 'INPUT_LIMIT'],
  ]) await assert.rejects(rewriteTranscript(material, config, { ...options, ...more }), code(expected));
  assert.equal(requests, 0);
});

for (const [name, body, expected] of [
  ['invalid JSON', '<html>error</html>', 'BAD_REPLY'], ['null envelope', 'null', 'BAD_REPLY'],
  ['missing choices', {}, 'BAD_REPLY'], ['object choices', { choices: { 0: { message: { content: 'wrong' } } } }, 'BAD_REPLY'],
  ['empty choices', { choices: [] }, 'BAD_REPLY'], ['nontext content', reply([{ type: 'text', text: 'not supported' }]), 'BAD_REPLY'],
  ['empty content', reply('  '), 'BAD_REPLY'], ['thinking only', reply('<think>analysis</think>'), 'BAD_REPLY'],
  ['unfinished thinking', reply('<think>analysis'), 'BAD_REPLY'], ['token truncation', reply('partial', 'length'), 'OUTPUT_LIMIT'],
  ['content filtering', reply('partial', 'content_filter'), 'BAD_REPLY'], ['tool call', reply('partial', 'tool_calls'), 'BAD_REPLY'],
  ['refusal', { choices: [{ message: { content: 'refused', refusal: 'synthetic refusal' }, finish_reason: 'stop' }] }, 'BAD_REPLY'],
  ['oversized content', reply('字'.repeat(Math.floor(REWRITE_LIMITS.outputBytes / 3) + 1)), 'OUTPUT_LIMIT'],
  ['oversized response', { padding: 'x'.repeat(REWRITE_LIMITS.responseBytes + 1), ...reply() }, 'OUTPUT_LIMIT'],
]) {
  test(`rejects ${name} without retry or fallback`, async t => {
    const { config, requests } = await mockServer(t, send(body));
    await assert.rejects(rewriteTranscript('合成素材', config), code(expected));
    assert.equal(requests.length, 1);
  });
}

test('long material reaches the configured model whole in one request', async t => {
  const { config, requests } = await mockServer(t, send(reply('长稿成品')));
  delete config.key;
  const material = '开头事实 123 元。\n' + '中间事实 456 元。\n'.repeat(2000) + '结尾事实 789 元。';
  assert.equal(await rewriteTranscript(material, config), '长稿成品');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.messages[1].content, material);
  assert.equal(requests[0].headers.authorization, undefined);
});

test('HTTP failures expose only status, never response bodies or secrets', async t => {
  const { config, requests } = await mockServer(t, (_request, response) => {
    response.writeHead(401);
    response.end('synthetic-key and echoed transcript');
  });
  await assert.rejects(rewriteTranscript('合成素材', config), error => error.code === 'HTTP_ERROR' && /401/.test(error.message) && !/synthetic-key|echoed/.test(error.message));
  assert.equal(requests.length, 1);
});

test('redirects are rejected without following their target', async t => {
  const { config, requests } = await mockServer(t, (_request, response) => {
    response.writeHead(307, { Location: '/unexpected-target' });
    response.end();
  });
  await assert.rejects(rewriteTranscript('合成素材', config), code('UNREACHABLE'));
  assert.equal(requests.length, 1);
});

test('connection loss returns a safe error and never retries', async t => {
  const { config, requests } = await mockServer(t, (request) => request.socket.destroy());
  await assert.rejects(rewriteTranscript('合成素材', config), code('UNREACHABLE'));
  assert.equal(requests.length, 1);
});

test('pre-cancelled requests never reach the model', async t => {
  const { config, requests } = await mockServer(t, send(reply()));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(rewriteTranscript('合成素材', config, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(requests.length, 0);
});

test('cancellation during a response rejects without accepting a partial rewrite', async t => {
  const controller = new AbortController();
  const { config, requests } = await mockServer(t, (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.write('{"choices":');
    setImmediate(() => controller.abort());
  });
  await assert.rejects(rewriteTranscript('合成素材', config, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(requests.length, 1);
});

test('timeout aborts a stalled response without retry', async t => {
  const { config, requests } = await mockServer(t, (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.write('{');
  });
  await assert.rejects(rewriteTranscript('合成素材', config, { timeoutMs: 100 }), { name: 'TimeoutError' });
  assert.equal(requests.length, 1);
});
