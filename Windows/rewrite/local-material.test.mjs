import assert from 'node:assert/strict';
import test from 'node:test';
import { REWRITE_MODES } from './index.mjs';
import { rewriteLocalMaterial, splitUTF8 } from './local-material.mjs';

const instruction = '保留所有金额和日期。';
const options = { instruction, promptBudget: 3000 };
const size = text => Buffer.byteLength(text, 'utf8');
const chunkText = message => message.replace(/^(文字稿片段|分段要点)：\n/, '').replace(/\n\n请逐条列出片段中特有的数字及对应事实，再简记其他要点。$/, '');
const failure = code => Object.assign(new Error(code), { code });

for (const mode of REWRITE_MODES) {
  test(`${mode.id} short material goes directly to one final request`, async () => {
    const material = '  开头 17 元。中间 29 万元。末尾 2030 年交付。\n';
    const calls = [];
    const requested = mode.prompt || '按自定义方式改写。';
    assert.equal(await rewriteLocalMaterial(material, { instruction: requested, profession: '记者', chat: async (...args) => { calls.push(args); return '完整成品'; } }), '完整成品');
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0][1].content, material);
    assert.ok(calls[0][0][0].content.includes(requested));
    assert.match(calls[0][0][0].content, /记者/);
    assert.equal(calls[0][1].maxTokens, 4096);
  });
  test(`${mode.id} long material extracts complete ordered source and retains task focus`, async () => {
    const material = '开头事实17元。\n' + '普通讨论😀 é。'.repeat(1000) + '结尾事实29万元。';
    const seen = [];
    const requested = mode.prompt || '自定义逐条列出';
    await rewriteLocalMaterial(material, { instruction: requested, promptBudget: 5000, chat: async (messages, { maxTokens }) => {
      assert.ok(size(messages[0].content) + size(messages[1].content) <= 5000);
      assert.ok(messages[0].content.includes(requested));
      if (maxTokens === 4096) return '完整成品';
      seen.push(chunkText(messages[1].content));
      return '中间事实';
    } });
    assert.equal(seen.join(''), material);
  });
}

test('UTF8 chunks preserve all scalars and prefer nearby punctuation boundaries', () => {
  const material = '一😀é。'.repeat(1000) + '尾\n';
  for (const budget of [4, 5, 31, 256, 11000]) {
    const chunks = splitUTF8(material, budget);
    assert.equal(chunks.join(''), material);
    assert.ok(chunks.every(chunk => size(chunk) <= budget && !chunk.includes('�')));
  }
  assert.equal(splitUTF8('aaaaaa.bcde', 8)[0], 'aaaaaa.');
  assert.deepEqual(splitUTF8('', 4), []);
});

test('multiple levels preserve beginning middle and end fact notes', async () => {
  const source = '开头17元。' + '中间29万元。'.repeat(1000) + '末尾2030年。';
  let levels = 0;
  let final;
  await rewriteLocalMaterial(source, { ...options, chat: async (messages, { maxTokens }) => {
    if (maxTokens === 4096) { final = messages[1].content; return '完整成品'; }
    const body = chunkText(messages[1].content);
    const facts = [...new Set(body.match(/开头17元|中间29万元|末尾2030年/g))].join('。');
    if (messages[1].content.startsWith('分段要点')) { levels++; return facts || '事实'; }
    return facts + '背景'.repeat(130);
  } });
  assert.ok(levels > 0);
  for (const fact of ['开头17元', '中间29万元', '末尾2030年']) assert.ok(final.includes(fact));
});

test('context overflow restarts from full source with smaller chunks', async () => {
  const material = '开头。' + '中间。'.repeat(4000) + '结尾。';
  const batches = [[], []];
  let attempt = 0;
  await rewriteLocalMaterial(material, { instruction, promptBudget: 11000, chat: async (messages, { maxTokens }) => {
    if (maxTokens === 4096) return '成品';
    batches[attempt].push(chunkText(messages[1].content));
    if (attempt === 0 && batches[0].length === 2) { attempt++; throw failure('CONTEXT_OVERFLOW'); }
    return '事实';
  } });
  assert.equal(batches[1].join(''), material);
  assert.ok(size(batches[1][0]) < size(batches[0][0]));
});

test('context retry count is bounded and unrelated HTTP errors never retry', async () => {
  for (const [error, expected] of [[failure('CONTEXT_OVERFLOW'), 4], [Object.assign(new Error('maximum context length'), { status: 400 }), 4], [Object.assign(new Error('unauthorized'), { status: 401 }), 1]]) {
    let calls = 0;
    await assert.rejects(rewriteLocalMaterial('短稿', { instruction, chat: async () => { calls++; throw error; } }), error);
    assert.equal(calls, expected);
  }
});

test('extraction length limit retries once using tighter instruction', async () => {
  let retries = 0;
  let previous;
  await rewriteLocalMaterial('长文。'.repeat(1000), { ...options, chat: async (messages, { maxTokens }) => {
    if (maxTokens === 4096) return '成品';
    if (!previous) {
      previous = messages;
      return { content: '截断要点', finishReason: 'length' };
    }
    assert.equal(messages[1].content, previous[1].content);
    assert.notEqual(messages[0].content, previous[0].content);
    previous = null;
    retries++;
    return '完整要点';
  } });
  assert.ok(retries > 0);
  assert.equal(previous, null);
  let failedCalls = 0;
  await assert.rejects(rewriteLocalMaterial('长文。'.repeat(1000), { ...options, chat: async () => { failedCalls++; throw failure('OUTPUT_LIMIT'); } }), { code: 'OUTPUT_LIMIT' });
  assert.equal(failedCalls, 2);
});

for (const reply of ['', '  ', '<think>unfinished', { content: 'partial', finishReason: 'length' }, { content: 'filtered', finishReason: 'content_filter' }]) {
  test(`invalid final reply rejects without returning partial output ${JSON.stringify(reply)}`, async () => {
    await assert.rejects(rewriteLocalMaterial('短文', { instruction, chat: async () => reply }));
  });
}

test('empty notes, nonconvergence and level exhaustion never generate a final rewrite', async () => {
  for (const behavior of ['empty', 'growing', 'levels']) {
    let finals = 0;
    await assert.rejects(rewriteLocalMaterial('事实。'.repeat(1000), { ...options, maxLevels: 1, chat: async (messages, { maxTokens }) => {
      if (maxTokens === 4096) finals++;
      if (behavior === 'empty') return ' ';
      if (behavior === 'growing') return messages[1].content;
      return chunkText(messages[1].content).slice(0, -10);
    } }));
    assert.equal(finals, 0);
  }
});

test('pre-abort and in-flight cancellation stop all subsequent requests', async () => {
  for (const preAbort of [true, false]) {
    const controller = new AbortController();
    if (preAbort) controller.abort();
    let calls = 0;
    await assert.rejects(rewriteLocalMaterial('长文。'.repeat(1000), { ...options, signal: controller.signal, chat: async (_messages, { signal }) => {
      assert.equal(signal, controller.signal);
      calls++;
      controller.abort();
      return '完整要点';
    } }), { name: 'AbortError' });
    assert.equal(calls, preAbort ? 0 : 1);
  }
});

test('oversized instruction is rejected before model use', async () => {
  let called = false;
  await assert.rejects(rewriteLocalMaterial('素材', { instruction: '长要求'.repeat(1500), chat: async () => { called = true; } }), { code: 'INPUT_LIMIT' });
  assert.equal(called, false);
});

for (const [noteLanguage, expected] of [['en', '英文（English）'], ['English', '英文（English）'], ['zh-Hans', '简体中文'], ['日本語', '日本語']]) {
  test(`extraction uses configured notes language ${noteLanguage}`, async () => {
    await rewriteLocalMaterial('长文。'.repeat(1000), { ...options, noteLanguage, chat: async (messages, { maxTokens }) => {
      if (maxTokens === 2048) assert.ok(messages[0].content.includes(expected));
      return '成品';
    } });
  });
}
