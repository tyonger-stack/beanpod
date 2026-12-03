import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeTranscript, transcribeFile } from './index.mjs';

test('audio and notes reach the configured service and validated results return', async t => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ url: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString() });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/audio/transcriptions') res.end(JSON.stringify({ text: '  会议记录  ' }));
    else res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: '会议', summary: '讨论', sections: [], todos: [], tags: [], people: [] }) } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const dir = await mkdtemp(join(tmpdir(), 'beanpod-cloud-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, '录音.wav');
  await writeFile(file, 'audio-data');
  const config = { baseURL: `http://127.0.0.1:${server.address().port}/v1`, model: 'test', key: 'secret' };
  assert.equal(await transcribeFile(file, config, { language: 'zh' }), '会议记录');
  assert.equal((await analyzeTranscript('会议记录', config)).title, '会议');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].auth, 'Bearer secret');
  assert.match(requests[0].body, /audio-data/);
  assert.equal(JSON.parse(requests[1].body).messages[1].content, '会议记录');
});

test('rejects credentials in URL and invalid models before uploading', async () => {
  await assert.rejects(transcribeFile('no-file', { baseURL: 'https://user:pass@example.com/v1', model: 'm' }), /账号/);
  await assert.rejects(analyzeTranscript('text', { baseURL: 'https://example.com/v1', model: '' }), /模型/);
});

test('MiMo uses its audio chat endpoint and refuses unsupported formats before upload', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'beanpod-mimo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const wav = join(dir, 'audio.wav');
  const webm = join(dir, 'audio.webm');
  await writeFile(wav, 'sound');
  await writeFile(webm, 'sound');
  let called = 0;
  const fetchImpl = async (url, options) => {
    called++;
    assert.equal(url.href, 'https://api.xiaomimimo.com/v1/chat/completions');
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'mimo-v2.5-asr');
    assert.equal(body.messages[0].content[0].input_audio.data, Buffer.from('sound').toString('base64'));
    assert.equal(body.messages[0].content[0].input_audio.format, 'wav');
    return new Response(JSON.stringify({ choices: [{ message: { content: ' 转写结果 ' } }] }));
  };
  const config = { baseURL: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.6-pro', key: 'secret' };
  assert.equal(await transcribeFile(wav, config, { fetchImpl }), '转写结果');
  await assert.rejects(transcribeFile(webm, config, { fetchImpl }), /WAV 或 MP3/);
  assert.equal(called, 1);
});

test('detailed transcription preserves real timestamps and rejects malformed segments', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'beanpod-segments-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'audio.wav'); await writeFile(file, 'audio');
  const config = { baseURL: 'http://127.0.0.1/v1', model: 'whisper-1' };
  const result = await transcribeFile(file, config, { detailed: true, fetchImpl: async (_, options) => {
    assert.equal(options.body.get('response_format'), 'verbose_json');
    assert.equal(options.body.get('timestamp_granularities[]'), 'segment');
    return new Response(JSON.stringify({ text: 'hello', segments: [{ start: 1.25, end: 2.5, text: ' hello ' }] }));
  } });
  assert.deepEqual(result, { transcript: 'hello', segments: [{ start: 1.25, end: 2.5, text: 'hello' }] });
  await assert.rejects(transcribeFile(file, config, { detailed: true, fetchImpl: async () => new Response(JSON.stringify({ text: 'hello', segments: [{ start: -1, end: 2, text: 'hello' }] })) }), /时间分段/);
});

test('analysis prompt carries selected language, profession and scene', async () => {
  const result = await analyzeTranscript('meeting', { baseURL: 'http://localhost/v1', model: 'local' }, { noteLanguage: 'English', profession: '教师', scene: '课堂', fetchImpl: async (_, options) => {
    const message = JSON.parse(options.body).messages[0].content;
    assert.match(message, /English/); assert.match(message, /教师/); assert.match(message, /课堂/);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 'Meeting', summary: '', sections: [], todos: [], people: [], tags: [] }) } }] }));
  } });
  assert.equal(result.title, 'Meeting');
});

test('optional provider word times survive detailed transcription without inventing alignment', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'beanpod-words-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'audio.wav'); await writeFile(file, 'audio');
  const words = [{ word: '那', start: 11.5, end: 11.8 }, { word: '现在', start: 13, end: 14 }];
  const segment = { start: 11, end: 15, text: '那现在' };
  const transcribe = payload => transcribeFile(file, { baseURL: 'http://127.0.0.1/v1', model: 'fixture' }, {
    detailed: true, fetchImpl: async () => new Response(JSON.stringify({ text: segment.text, ...payload })),
  });
  assert.deepEqual((await transcribe({ segments: [segment], words })).segments[0].words, words);
  assert.deepEqual((await transcribe({ segments: [{ ...segment, words }] })).segments[0].words, words);
  assert.equal((await transcribe({ segments: [{ ...segment, words: [null] }] })).segments[0].words, undefined);
});

test('word timestamp request is restricted to the supported official Whisper endpoint', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'beanpod-word-request-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'audio.wav'); await writeFile(file, 'audio');
  for (const [baseURL, model, timestamps, expected] of [
    ['https://api.openai.com/v1', 'whisper-1', true, ['segment', 'word']],
    ['https://other.example/v1', 'whisper-1', true, ['segment']],
    ['https://api.openai.com/v1', 'custom', true, ['segment']],
    ['https://api.openai.com/v1', 'whisper-1', false, []],
  ]) await transcribeFile(file, { baseURL, model, timestamps }, { detailed: true, fetchImpl: async (_, options) => {
    assert.deepEqual(options.body.getAll('timestamp_granularities[]'), expected);
    return new Response(JSON.stringify({ text: 'hello' }));
  } });
});
