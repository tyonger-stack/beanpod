import { executeWithFallback } from './router.mjs';
import { runLlama } from '../local/cli.mjs';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';

function endpoint(baseURL, path) {
  let url;
  try {
    url = new URL(baseURL.trim().replace(/\/+$/, '') + path);
  } catch {
    throw new Error('请输入有效的服务地址');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('服务地址必须是 HTTP 或 HTTPS 地址，不能包含账号、密码、查询参数或片段');
  }
  return url;
}

function headers(key) {
  return key ? { Authorization: `Bearer ${key}` } : {};
}

async function readResponse(response) {
  const body = await response.text();
  if (!response.ok) throw new Error(`服务返回 HTTP ${response.status}`);
  try { return JSON.parse(body); } catch { throw new Error('服务返回的内容不是有效 JSON'); }
}

function checkConfig(config) {
  if (!config || (config.provider !== 'llama' && typeof config.baseURL !== 'string') || typeof config.model !== 'string' || !config.model.trim()) {
    throw new Error('请先填写服务地址和模型名称');
  }
  if (config.key != null && typeof config.key !== 'string') throw new Error('密钥格式不正确');
}

function timedSegments(data) {
  if (!Array.isArray(data.segments)) return [];
  // Verbose ASR responses may put all the recording's words in one sorted list.
  const words = Array.isArray(data.words) && data.words.every((word, i, all) =>
    Number.isFinite(word?.start) && (i === 0 || word.start >= all[i - 1].start)) ? data.words : [];
  let firstWord = 0;
  let previousStart = -1;
  return data.segments.map(segment => {
    if (!segment || !Number.isFinite(segment.start) || !Number.isFinite(segment.end)
      || segment.start < 0 || segment.end < segment.start || typeof segment.text !== 'string') {
      throw new Error('转写服务返回的时间分段格式不正确');
    }
    const { start, end } = segment;
    if (start < previousStart) throw new Error('转写分段时间顺序不正确');
    previousStart = start;
    let candidates = segment.words;
    if (!Array.isArray(candidates)) {
      while (firstWord < words.length && words[firstWord].start < start) firstWord++;
      candidates = [];
      for (let w = firstWord; w < words.length && words[w].start < end; w++) {
        if (words[w].end <= end) candidates.push(words[w]);
      }
    }
    const result = { start, end, text: segment.text.trim() };
    if (candidates.length && candidates.every(word => typeof (word?.word ?? word?.text) === 'string'
      && Number.isFinite(word.start) && Number.isFinite(word.end)
      && word.start >= start && word.end > word.start && word.end <= end)) {
      result.words = candidates.map(word => ({ word: word.word ?? word.text, start: word.start, end: word.end }));
    }
    return result;
  });
}

export async function transcribeFile(filePath, config, { language, signal, fetchImpl = fetch, detailed = false } = {}) {
  checkConfig(config);
  const base = endpoint(config.baseURL, '');
  const bytes = await readFile(filePath);
  if (!bytes.length) throw new Error('音频文件为空');
  const extension = extname(filePath).toLowerCase();
  if (base.hostname === 'xiaomimimo.com' || base.hostname.endsWith('.xiaomimimo.com')) {
    if (!['.wav', '.mp3'].includes(extension)) throw new Error('小米 MiMo 转写只接受 WAV 或 MP3，请先转换音频');
    const model = config.model.toLowerCase().includes('asr') ? config.model.trim() : 'mimo-v2.5-asr';
    const response = await fetchImpl(endpoint(config.baseURL, '/chat/completions'), {
      method: 'POST', headers: { ...headers(config.key), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: bytes.toString('base64'), format: extension.slice(1) } }] }] }),
      redirect: 'error', signal,
    });
    const data = await readResponse(response);
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('转写服务没有返回文字');
    return detailed ? { transcript: text.trim(), segments: [] } : text.trim();
  }
  const url = endpoint(config.baseURL, '/audio/transcriptions');
  const types = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.webm': 'audio/webm', '.mp4': 'video/mp4' };
  const type = types[extension] || 'application/octet-stream';
  const form = new FormData();
  form.set('model', config.model.trim());
  form.set('response_format', detailed && config.timestamps !== false ? 'verbose_json' : 'json');
  if (detailed && config.timestamps !== false) {
    form.append('timestamp_granularities[]', 'segment');
    if (url.origin === 'https://api.openai.com' && config.model.trim() === 'whisper-1') form.append('timestamp_granularities[]', 'word');
  }
  if (language) form.set('language', language);
  form.set('file', new Blob([bytes], { type }), basename(filePath));
  const response = await fetchImpl(url, { method: 'POST', headers: headers(config.key), body: form, redirect: 'error', signal });
  const data = await readResponse(response);
  if (typeof data.text !== 'string' || !data.text.trim()) throw new Error('转写服务没有返回文字');
  if (!detailed) return data.text.trim();
  return { transcript: data.text.trim(), segments: timedSegments(data) };
}

async function analyzeSingle(transcript, config, { signal, noteLanguage = '简体中文', profession = '通用', scene = '通用', fetchImpl = fetch } = {}) {
  checkConfig(config);
  if (typeof transcript !== 'string' || !transcript.trim()) throw new Error('没有可整理的文字稿');
  const messages = [
    { role: 'system', content: '请根据文字稿整理录音，不要编造。只输出 JSON 对象，字段为 title、summary、sections、todos、tags、people。sections 是包含 heading 和 items 字符串数组的对象数组，todos、tags、people 为字符串数组。' + `纪要语言：${noteLanguage}。用户职业：${profession}。录音场景：${scene}。` },
    { role: 'user', content: transcript }
  ];
  let content;
  if (config.provider === 'llama') content = await runLlama(config, messages, { signal });
  else {
    const response = await fetchImpl(endpoint(config.baseURL, '/chat/completions'), {
      method: 'POST', headers: { ...headers(config.key), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: config.model.trim(), temperature: 0.2, response_format: { type: 'json_object' }, messages }), redirect: 'error', signal
    });
    const data = await readResponse(response); content = data?.choices?.[0]?.message?.content;
  }
  if (typeof content !== 'string') throw new Error('整理服务没有返回内容');
  let result;
  try { result = JSON.parse(content.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '').trim()); } catch { throw new Error('整理结果不是有效 JSON'); }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('整理结果格式不正确');
  if (typeof result.title !== 'string' || typeof result.summary !== 'string' || !Array.isArray(result.sections) || !Array.isArray(result.todos) || !Array.isArray(result.tags) || !Array.isArray(result.people)) {
    throw new Error('整理结果缺少必要字段');
  }
  if (!result.sections.every(s => s && typeof s.heading === 'string' && Array.isArray(s.items) && s.items.every(x => typeof x === 'string')) ||
      ![result.todos, result.tags, result.people].every(a => a.every(x => typeof x === 'string'))) {
    throw new Error('整理结果字段格式不正确');
  }
  return result;
}

export async function testModel(config, { kind = 'analysis', signal, fetchImpl = fetch } = {}) {
  checkConfig(config);
  if (config.provider === 'llama') { await runLlama(config, [{ role: 'user', content: 'Reply OK.' }], { signal }); return '本机模型已返回文字。'; }
  if (kind === 'asr') {
    const response = await fetchImpl(endpoint(config.baseURL, '/models'), { headers: headers(config.key), redirect: 'error', signal });
    const data = await readResponse(response);
    if (!Array.isArray(data.data) || !data.data.some(model => model.id === config.model)) throw new Error('服务模型列表没有所选模型；请用真实录音验证转写');
    return '已连接，模型列表包含所选模型。转写仍需用真实录音验证。';
  }
  const response = await fetchImpl(endpoint(config.baseURL, '/chat/completions'), { method: 'POST', headers: { ...headers(config.key), 'Content-Type': 'application/json' }, body: JSON.stringify({ model: config.model, messages: [{ role: 'user', content: 'Reply OK.' }], max_tokens: 32 }), redirect: 'error', signal });
  const data = await readResponse(response);
  if (typeof data?.choices?.[0]?.message?.content !== 'string' || !data.choices[0].message.content.trim()) throw new Error('模型没有返回文字');
  return '模型已返回文字，连接正常。';
}

export async function analyzeTranscript(transcript, config, options = {}) {
  const result = await executeWithFallback(config, options.signal, (model, signal) => analyzeSingle(transcript, model, { ...options, signal }));
  return { ...result.value, modelUsed: result.model };
}
