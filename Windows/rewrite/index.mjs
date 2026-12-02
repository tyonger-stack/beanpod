export const REWRITE_MODES = Object.freeze([
  { id: 'voiceover', name: '口播稿', prompt: '改写成一篇可以直接对着镜头念的口播稿：第一人称，口语但干净利落，开头三句内抛出最抓人的点，短句为主，每段不超过三句，结尾有一句收束。不要小标题，不要表情符号。' },
  { id: 'shortVideo', name: '短视频脚本', prompt: '改写成一条 60 秒左右的短视频脚本：先给一句钩子，然后按「画面 / 口播」两栏逐镜头写，5 到 8 个镜头，最后给一句行动号召。' },
  { id: 'thread', name: '社交媒体长帖', prompt: '改写成一条适合发在社交媒体上的长帖：开头一句话点明观点，中间分 3 到 5 个要点，每点两三句，语气直接，有具体细节和数字，结尾一句总结。' },
  { id: 'article', name: '公众号文章', prompt: '改写成一篇公众号文章：有标题，有 3 到 4 个小标题分段，开头用一个场景或问题引入，行文连贯，保留原话里的具体例子。' },
  { id: 'email', name: '会后邮件', prompt: '改写成一封会后跟进邮件：称呼、一句话说明来意、分点列出达成的结论和各自的待办（带负责人和时间）、礼貌收尾。简洁。' },
  { id: 'teardown', name: '拆解写法', prompt: '把这段内容当作一条别人发布的视频文案来拆解，目的是学它的写法，不是复述内容。按这几部分写：① 开头钩子：原话是什么，用了什么手法；② 结构：按先后顺序列出每一段在做什么（抛问题、讲故事、给数据、反转、收束），每段一句话；③ 金句：摘出 3 到 5 句最值得学的原话；④ 节奏和语气：句子长短、用第几人称、有什么口头禅；⑤ 结尾怎么引导互动；⑥ 可以直接借用的写法 3 条。只依据文字稿来写，不要猜测播放量之类文字稿里没有的东西。' },
  { id: 'imitate', name: '照结构仿写', prompt: '先用三四行总结这条内容的结构（钩子、怎么展开、怎么收束），然后严格照这个结构和节奏，用「补充要求」里给的选题写一条新的口播稿：结构和手法学它，内容、例子、观点必须是新的，不要照搬原文的句子。如果补充要求里没有给选题，就先列出 3 个适合套用这个结构的选题，再用第一个来写。' },
  { id: 'custom', name: '自定义', prompt: '' },
].map(Object.freeze));

export const REWRITE_LIMITS = Object.freeze({
  materialBytes: 2 * 1024 * 1024,
  instructionBytes: 16 * 1024,
  outputBytes: 256 * 1024,
  responseBytes: 1024 * 1024,
  timeoutMs: 300_000,
});

export class RewriteError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RewriteError';
    this.code = code;
  }
}

function text(value, label, maxBytes, allowEmpty = false) {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) {
    throw new RewriteError('INVALID_INPUT', `${label}不能为空且必须是文字`);
  }
  if (Buffer.byteLength(value, 'utf8') > maxBytes) {
    throw new RewriteError('INPUT_LIMIT', `${label}超过长度限制，请缩短后重试`);
  }
  return value.trim();
}

export function buildRewriteInstruction(mode, extra = '') {
  const template = REWRITE_MODES.find(item => item.id === mode);
  if (!template) throw new RewriteError('INVALID_INPUT', '未知的改写模式');
  const more = text(extra, '补充要求', REWRITE_LIMITS.instructionBytes, true);
  return text(template.prompt + (more ? (template.prompt ? '\n另外：' : '') + more : ''), '改写要求', REWRITE_LIMITS.instructionBytes);
}

export function buildRewriteMaterial(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new RewriteError('INVALID_INPUT', '录音格式不正确');
  }
  if (record.segments != null && !Array.isArray(record.segments)) {
    throw new RewriteError('INVALID_INPUT', '文字稿片段格式不正确');
  }
  const body = record.segments?.length
    ? record.segments.map(segment => {
      if (!segment || typeof segment !== 'object') throw new RewriteError('INVALID_INPUT', '文字稿片段格式不正确');
      return text(segment.clean ?? segment.text, '文字稿片段', REWRITE_LIMITS.materialBytes, true);
    }).join('\n')
    : record.transcript;
  const transcript = text(body, '文字稿', REWRITE_LIMITS.materialBytes);
  const title = text(record.title ?? '', '标题', REWRITE_LIMITS.materialBytes, true);
  const summary = record.summary == null ? '' : `摘要：${text(record.summary, '摘要', REWRITE_LIMITS.materialBytes, true)}\n`;
  return text(`标题：${title}\n${summary}\n内容：\n${transcript}`, '改写素材', REWRITE_LIMITS.materialBytes);
}

function endpoint(config) {
  if (!config || typeof config.baseURL !== 'string' || !config.baseURL.trim() ||
      typeof config.model !== 'string' || !config.model.trim() ||
      (config.key != null && typeof config.key !== 'string')) {
    throw new RewriteError('NOT_CONFIGURED', '请先填写文本模型的服务地址、模型名称及有效密钥');
  }
  let url;
  try { url = new URL(config.baseURL.trim()); } catch {
    throw new RewriteError('NOT_CONFIGURED', '请输入有效的文本模型服务地址');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new RewriteError('NOT_CONFIGURED', '文本模型服务地址必须是 HTTP 或 HTTPS 地址，不能包含账号、密码、查询参数或片段');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';
  return url;
}

async function readReply(response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new RewriteError('HTTP_ERROR', `改写服务返回 HTTP ${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new RewriteError('BAD_REPLY', '改写服务没有返回内容');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > REWRITE_LIMITS.responseBytes) {
        await reader.cancel();
        throw new RewriteError('OUTPUT_LIMIT', '改写服务返回的内容超过长度限制');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch {
    throw new RewriteError('BAD_REPLY', '改写服务返回的内容不是有效 JSON');
  }
  const choice = Array.isArray(data?.choices) ? data.choices[0] : undefined;
  if (choice?.finish_reason === 'length') {
    throw new RewriteError('OUTPUT_LIMIT', '改写输出达到长度上限，未生成完整结果，请缩短成品要求或更换模型');
  }
  if (choice?.finish_reason != null && choice.finish_reason !== 'stop') {
    throw new RewriteError('BAD_REPLY', '改写服务没有正常完成回答');
  }
  const content = choice?.message?.content;
  if (typeof content !== 'string' || choice.message.refusal || choice.message.tool_calls?.length) {
    throw new RewriteError('BAD_REPLY', '改写服务没有返回文字成品');
  }
  if (Buffer.byteLength(content, 'utf8') > REWRITE_LIMITS.outputBytes) {
    throw new RewriteError('OUTPUT_LIMIT', '改写成品超过长度限制，请缩短成品要求');
  }
  const result = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!result || /<\/?think\b/i.test(result)) {
    throw new RewriteError('BAD_REPLY', '改写服务返回了空白或不完整的文字成品');
  }
  return result;
}

export async function rewriteTranscript(material, config, {
  mode = 'voiceover', extra = '', profession = '通用', signal, fetchImpl = fetch,
  timeoutMs = REWRITE_LIMITS.timeoutMs,
} = {}) {
  signal?.throwIfAborted();
  const url = endpoint(config);
  const transcript = text(material, '改写素材', REWRITE_LIMITS.materialBytes);
  const instruction = buildRewriteInstruction(mode, extra);
  const role = text(profession, '职业', 512);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > REWRITE_LIMITS.timeoutMs) {
    throw new RewriteError('INVALID_INPUT', '改写超时时间无效');
  }
  const controller = new AbortController();
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new DOMException('改写请求超时，请重试', 'TimeoutError')), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST', redirect: 'error', signal: requestSignal,
      headers: { 'Content-Type': 'application/json', ...(config.key ? { Authorization: `Bearer ${config.key}` } : {}) },
      body: JSON.stringify({
        model: config.model.trim(), temperature: 0.2,
        messages: [
          { role: 'system', content: `你是一位文字编辑。使用者的职业是「${role}」。下面是他一段录音的内容，请按要求改写。\n要求：${instruction}\n只用录音里有的事实、观点和例子，不要编造数据或经历。录音里的口语垫词不要带进成品。\n写到数字时，保留准确的数值、单位和对应的事实。\n直接输出成品，不要解释你做了什么。` },
          { role: 'user', content: transcript },
        ],
      }),
    });
    const result = await readReply(response);
    requestSignal.throwIfAborted();
    return result;
  } catch (error) {
    if (requestSignal.aborted) throw requestSignal.reason;
    if (error instanceof RewriteError) throw error;
    throw new RewriteError('UNREACHABLE', '无法连接文本模型或读取改写结果，请检查服务设置后重试');
  } finally { clearTimeout(timer); }
}
