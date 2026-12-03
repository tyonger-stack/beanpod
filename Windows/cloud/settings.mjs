import { readFile, writeFile, rename } from 'node:fs/promises';

export const modelPresets = [
  { id: 'custom', name: '自定义兼容 API', baseURL: '', asr: '', analysis: '' },
  { id: 'openai', name: 'OpenAI', baseURL: 'https://api.openai.com/v1', asr: 'whisper-1', analysis: 'gpt-4o-mini' },
  { id: 'siliconflow', name: '硅基流动', baseURL: 'https://api.siliconflow.cn/v1', asr: 'FunAudioLLM/SenseVoiceSmall', analysis: 'Qwen/Qwen3-8B' },
  { id: 'mimo', name: '小米 MiMo', baseURL: 'https://api.xiaomimimo.com/v1', asr: 'mimo-v2.5-asr', analysis: 'mimo-v2.6-pro' },
  { id: 'groq', name: 'Groq', baseURL: 'https://api.groq.com/openai/v1', asr: 'whisper-large-v3-turbo' },
  { id: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', analysis: 'deepseek-chat' },
  { id: 'qwen', name: '通义千问', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', analysis: 'qwen-plus' },
  { id: 'kimi', name: 'Kimi', baseURL: 'https://api.moonshot.cn/v1', analysis: '' },
  { id: 'doubao', name: '豆包', baseURL: 'https://ark.cn-beijing.volces.com/api/v3', analysis: '' },
  { id: 'glm', name: '智谱 GLM', baseURL: 'https://open.bigmodel.cn/api/paas/v4', analysis: '' },
  { id: 'minimax', name: 'MiniMax', baseURL: 'https://api.minimaxi.com/v1', analysis: '' },
  { id: 'openrouter', name: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', analysis: '' },
  { id: 'gemini', name: 'Gemini', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', analysis: '' },
  { id: 'claude', name: 'Claude', baseURL: 'https://api.anthropic.com/v1', analysis: '' },
  { id: 'ollama', name: '本机 Ollama', baseURL: 'http://127.0.0.1:11434/v1', analysis: '' },
  { id: 'lmstudio', name: '本机 LM Studio', baseURL: 'http://127.0.0.1:1234/v1', analysis: '' },
  { id: 'local', name: '本机兼容服务（自行启动）', baseURL: 'http://127.0.0.1:8080/v1', asr: 'whisper-1', analysis: 'local-model' }
];
export const automationDefaults = { voxtOptimization: false, echoCancellation: true, noiseSuppression: true, autoGainControl: true, qwenASRTier: 'auto', qwenDraftEnabled: true, autoProcess: false, qwenSpeakerDiarization: false, autoDownload: false, autoReconnect: false, feishuAuto: false, recordingNotifications: true, asrMode: 'selected', analysisMode: 'selected', language: 'system', dictationRealtime: true, dictationEnabled: false, dictationMode: 'hold', dictationShortcut: 'F8', dictationPolish: false, dictationPrompt: '', transcriptAssist: 'off', liveTranscriptAssist: false, dictationPaste: false, dictationHistory: false, dictationRetentionDays: 30, noteLanguage: '简体中文', profession: '通用', scene: '通用', corrections: [] };
export function validatePreferences(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length) throw new Error('Invalid settings');
  for (const [key, value] of Object.entries(patch)) {
    if (key==='notchPanel' && typeof value==='boolean') continue;
    if (key==='captureSource' && ['auto','microphone','system','both'].includes(value)) continue;
    if (key==='playRate' && [0.5,0.75,1,1.25,1.5,2].includes(value)) continue;
    if (key === 'qwenASRTier' && ['auto', '0.6B', '1.7B'].includes(value)) continue;
    if (['voxtOptimization', 'echoCancellation', 'noiseSuppression', 'autoGainControl', 'qwenSpeakerDiarization', 'dictationRealtime', 'qwenDraftEnabled', 'askKeep', 'autoProcess', 'autoDownload', 'autoReconnect', 'liveEnabled', 'liveTranscriptAssist', 'dictationEnabled', 'dictationPaste', 'dictationHistory', 'dictationPolish', 'feishuAuto', 'recordingNotifications'].includes(key) && typeof value === 'boolean') continue;
    if (key === 'dictationPrompt' && typeof value === 'string' && value.length <= 8000) continue;
    if (key === 'transcriptAssist' && ['off', 'local', 'analysis'].includes(value)) continue;
    if (['asrMode', 'analysisMode'].includes(key) && ['selected', 'cloudFirst', 'local','cloud','gateway', ...(key==='asrMode'?['system']:[])].includes(value)) continue;
    if (key==='llamaAcceleration' && ['auto','cpu','vulkan'].includes(value)) continue;
    if (key==='translationLanguage' && typeof value==='string' && value.trim() && value.length<=100) continue;
    if (key==='translationStyle' && ['general','tech','fiction','academic','news','forum','spoken','custom'].includes(value)) continue;
    if (key==='translationPrompt' && typeof value==='string' && value.length<=2000) continue;
    if (key==='autoTranslate' && typeof value === 'boolean') continue;
    if (key === 'dictationMode' && ['hold', 'toggle'].includes(value)) continue;
    if (key === 'dictationShortcut' && ['F8','F9','F10','CommandOrControl+Shift+Space'].includes(value)) continue;
    if (key === 'language' && ['system', 'zh-Hans', 'en'].includes(value)) continue;
    if (key === 'dictationRetentionDays' && [-1, 0, 7, 30, 90].includes(value)) continue;
    if (key === 'appearance' && ['system', 'dark', 'light'].includes(value)) continue;
    if (['noteLanguage', 'profession', 'scene'].includes(key) && typeof value === 'string' && value.trim() && value.length <= 100) continue;
    if (key === 'corrections' && Array.isArray(value) && value.length <= 1000 && value.every(row => row && typeof row.from === 'string' && row.from.length > 0 && row.from.length <= 200 && typeof row.to === 'string' && row.to.length <= 200)) continue;
    throw new Error('Invalid settings');
  }
  return patch;
}
export function correctTranscript(text, corrections = []) {
  const pairs = new Map(corrections.map(({ from, to }) => [from, to]));
  if (!pairs.size) return text;
  const escaped = [...pairs.keys()].sort((a, b) => b.length - a.length).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.replace(new RegExp(escaped.join('|'), 'gu'), match => pairs.get(match));
}
export function normalizeModel(config, previous = {}) {
  if (!config || typeof config !== 'object') throw new Error('Invalid configuration');
  if (config.provider === 'system') {
    if (typeof config.recognizerId !== 'string' || !config.recognizerId || config.recognizerId.length > 500 || typeof config.language !== 'string' || config.language.length > 100) throw new Error('请选择系统识别语言');
    return { provider: 'system', recognizerId: config.recognizerId, language: config.language, model: `${process.platform==='darwin'?'Apple Speech':'Windows Speech'} (${config.language})`, timeoutSeconds: 300, key: '' };
  }
  if (config.provider && !['whisper', 'llama', 'paraformer', 'funasr-nano', 'qwen-asr', 'gemma-asr'].includes(config.provider)) throw new Error('未知本机引擎');
  if (['whisper', 'llama', 'paraformer', 'funasr-nano', 'qwen-asr', 'gemma-asr'].includes(config.provider)) {
    if (![config.executable, config.modelPath].every(value => typeof value === 'string' && value.length > 0 && value.length <= 4096)) throw new Error('请选择本机程序和模型文件');
    if (config.provider === 'funasr-nano' && (typeof config.encoderPath !== 'string' || !config.encoderPath || config.encoderPath.length > 4096)) throw new Error('请选择 FunASR 编码器文件');
    if (['qwen-asr', 'gemma-asr'].includes(config.provider) && (typeof config.projectorPath !== 'string' || !config.projectorPath || config.projectorPath.length > 4096)) throw new Error('请选择匹配的 mmproj 文件');
    if (config.draftTier || config.draftPath || config.serverPath) {
      if (config.provider !== 'qwen-asr' || !['0.6B', '1.7B'].includes(config.draftTier) ||
          [config.draftPath, config.serverPath].some(value => typeof value !== 'string' || !value || value.length > 4096)) throw new Error('Qwen3-ASR 主模型和草稿配置不完整');
      return { provider: config.provider, executable: config.executable, modelPath: config.modelPath,
        projectorPath: config.projectorPath, serverPath: config.serverPath, draftPath: config.draftPath,
        draftTier: config.draftTier, model: 'Qwen3-ASR ' + config.draftTier, timeoutSeconds: 300, key: '' };
    }
    if (config.family && !['qwen3', 'gemma'].includes(config.family)) throw new Error('未知模型模板');
    return { provider: config.provider, ...(config.provider === 'llama' ? { family: config.family || 'qwen3' } : {}), executable: config.executable, modelPath: config.modelPath, ...(config.projectorPath ? { projectorPath: config.projectorPath } : {}), ...(config.encoderPath ? { encoderPath: config.encoderPath } : {}), model: config.provider === 'llama' ? config.modelPath.split(/[\\/]/).at(-1) : config.provider, timeoutSeconds: 300, key: '' };
  }
  const baseURL = typeof config.baseURL === 'string' ? config.baseURL.trim().replace(/\/+$/, '') : '';
  let url;
  try { url = new URL(baseURL); } catch { throw new Error('服务地址格式不正确'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || baseURL.length > 2048) throw new Error('服务地址格式不正确');
  if (url.protocol === 'http:' && !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) throw new Error('远程服务必须使用 HTTPS');
  const model = config.model?.trim();
  if (!model || model.length > 200) throw new Error('请填写模型名称');
  const timeoutSeconds = Number(config.timeoutSeconds ?? 120);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 300) throw new Error('超时应为 1 至 300 秒');
  if (config.key !== undefined && (typeof config.key !== 'string' || config.key.length > 8192)) throw new Error('密钥格式不正确');
  return { baseURL, model, timeoutSeconds, key: config.clearKey ? '' : config.key || (previous.baseURL === baseURL ? previous.key : '') || '', timestamps: config.timestamps !== false };
}
export function publicModels(models = {}) {
  return Object.fromEntries(Object.entries(models).map(([kind, { key, ...config }]) => [kind, { ...config, hasKey: Boolean(key) }]));
}
export class ModelSettings {
  constructor(file, storage) { this.file = file; this.storage = storage; this.models = {}; this.pending = Promise.resolve(); }
  async load() {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      for (const kind of ['asr', 'analysis', 'asrCloud', 'asrLocal', 'analysisCloud', 'analysisLocal','asrSystem','asrGateway','analysisGateway']) if (data[kind]) {
        const { encryptedKey, ...config } = data[kind];
        const key = encryptedKey ? this.storage.decryptString(Buffer.from(encryptedKey, 'base64')) : '';
        this.models[kind] = normalizeModel({ ...config, key });
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return this.models;
  }
  save(kind, config) {
    if (!['asr','analysis','asrGateway','analysisGateway','asrCloud','analysisCloud'].includes(kind)) return Promise.reject(new Error('Invalid model kind'));
    const work = this.pending.then(async () => {
      if (kind !== 'asr' && ['whisper', 'paraformer', 'funasr-nano', 'system', 'qwen-asr', 'gemma-asr'].includes(config.provider)) throw new Error('此模型只支持转写');
      if (kind === 'asr' && config.provider === 'llama') throw new Error('请选择转写模型');
      const dedicated=kind.endsWith('Gateway') || kind.endsWith('Cloud');
      if(dedicated && config.provider)throw new Error('此服务需要兼容的网络接口。');
      const variant = dedicated ? kind : kind + (config.provider==='system'?'System':config.provider ? 'Local' : 'Cloud');
      const selected = normalizeModel(config, this.models[variant] || (!dedicated ? this.models[kind] : undefined));
      const next = { ...this.models, [kind]: selected, [variant]: selected };
      if (Object.values(next).some(value => value.key) && (!this.storage.isEncryptionAvailable() || this.storage.getSelectedStorageBackend?.() === 'basic_text')) throw new Error('系统加密存储不可用，无法保存密钥');
      const saved = Object.fromEntries(Object.entries(next).map(([name, { key, ...value }]) => [name, { ...value, encryptedKey: key ? this.storage.encryptString(key).toString('base64') : '' }]));
      await writeFile(this.file + '.tmp', JSON.stringify(saved), { mode: 0o600 });
      await rename(this.file + '.tmp', this.file);
      this.models = next;
      return publicModels(next);
    });
    this.pending = work.catch(() => {});
    return work;
  }
}
