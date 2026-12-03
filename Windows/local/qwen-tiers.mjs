import path from 'node:path';
import { statSync, readFileSync } from 'node:fs';
import { writeFile, rm } from 'node:fs/promises';
import { downloadableModels } from './download.mjs';
import { converted, validDraft } from './asr-install.mjs';

export const qwenTiers = ['0.6B', '1.7B'];
export const qwenManifest = tier => downloadableModels.find(model => model.tier === tier);
export function qwenPaths(directory, tier) {
  const model = qwenManifest(tier);
  if (!model) throw new Error('无效的 Qwen3-ASR 规格');
  const folder = path.join(directory, model.storageID);
  return { ...Object.fromEntries(model.files.map(file => [file.role, path.join(folder, file.filename)])),
    draftPath: path.join(folder, `Qwen3-ASR-${tier}-DFlash.gguf`) };
}
const identity = info => [info.size, info.mtimeMs, info.ctimeMs, info.ino].join(':');
function matches(file, bytes) {
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size !== bytes) return false;
    try { if (JSON.parse(readFileSync(file + '.invalid.json', 'utf8')).identity === identity(info)) return false; } catch {}
    return true;
  } catch { return false; }
}
async function verifyAsset(file, expected, signal) {
  const before = (() => { try { return identity(statSync(file)); } catch { return null; } })();
  const valid = await validDraft(file, expected, signal);
  const after = (() => { try { return identity(statSync(file)); } catch { return null; } })();
  if (before !== after) throw new Error('校验期间文件已改变，请重新检查');
  if (!valid && after) await writeFile(file + '.invalid.json', JSON.stringify({identity:after}));
  if (valid) await rm(file + '.invalid.json', {force:true});
  return valid;
}
export function qwenInventory(directory) {
  return Object.fromEntries(qwenTiers.map(tier => {
    const model = qwenManifest(tier), paths = qwenPaths(directory, tier);
    const targetReady = model.files.slice(0, 2).every(file => matches(paths[file.role], file.bytes));
    const draftReady = matches(paths.draftPath, converted[tier][0]);
    return [tier, { id: model.id, targetReady, draftReady, pairReady: targetReady && draftReady }];
  }));
}
export function resolveQwenConfig(config, preferences, directory, recommendedTier = '0.6B', runtimes = {}) {
  if (config?.provider !== 'qwen-asr') return config;
  const requested = preferences.qwenASRTier || 'auto';
  const managed = qwenTiers.some(tier => config.modelPath === qwenPaths(directory, tier).modelPath);
  if (!managed) return config;
  const inventory = qwenInventory(directory);
  const ready = tier => inventory[tier][preferences.qwenDraftEnabled === false ? 'targetReady' : 'pairReady'];
  const tier = requested === 'auto' ? [recommendedTier, ...qwenTiers].find(ready) || recommendedTier : requested;
  if (!ready(tier)) throw new Error(`请先下载 Qwen3-ASR ${tier}${preferences.qwenDraftEnabled === false ? ' 主模型和音频编码器' : ' 主模型和匹配草稿'}`);
  const paths = qwenPaths(directory, tier);
  return { ...config, modelPath: paths.modelPath, projectorPath: paths.projectorPath,
    executable: runtimes.executable || config.executable, serverPath: runtimes.serverPath || config.serverPath,
    model: `Qwen3-ASR ${tier}`, draftTier: tier, draftPath: inventory[tier].draftReady ? paths.draftPath : undefined };
}
export async function verifyQwenTier(directory, tier, signal) {
  const model = qwenManifest(tier), paths = qwenPaths(directory, tier);
  for (const file of model.files.slice(0, 2)) {
    if (!await verifyAsset(paths[file.role], [file.bytes, file.sha256], signal)) throw new Error(`${file.filename} 校验失败，请重新下载`);
  }
  if (!await verifyAsset(paths.draftPath, converted[tier], signal)) throw new Error(`${tier} 匹配草稿校验失败，请重新下载`);
  return { tier, verified: true, message: `Qwen3-ASR ${tier} 主模型、音频编码器和匹配草稿 SHA-256 校验通过` };
}

export function isManagedQwen(config, directory) {
  return config?.provider === 'qwen-asr' && qwenTiers.some(tier => config.modelPath === qwenPaths(directory, tier).modelPath);
}
export function effectiveQwenStatus(config, preferences, directory, recommendedTier, runtimes = {}) {
  if (config?.provider !== 'qwen-asr') return null;
  const managed = isManagedQwen(config, directory);
  const exists = file => { try { return Boolean(file && statSync(file).isFile() && statSync(file).size > 0); } catch { return false; } };
  try {
    const effective = resolveQwenConfig(config, preferences, directory, recommendedTier, runtimes);
    const draftEnabled = preferences.qwenDraftEnabled !== false && Boolean(effective.draftPath && effective.serverPath);
    const targetReady = exists(effective.modelPath) && exists(effective.projectorPath);
    const draftReady = exists(effective.draftPath);
    const runtimeAvailable = exists(effective.executable) && (!draftEnabled || exists(effective.serverPath));
    return {managed,custom:!managed,ready:targetReady && runtimeAvailable && (!draftEnabled || draftReady),
      tier:managed?effective.draftTier:null,modelName:managed?effective.model:config.model || 'Qwen3-ASR 自定义模型',
      draftEnabled,targetReady,draftReady,runtimeAvailable,error:''};
  } catch (error) {
    return {managed,custom:!managed,ready:false,tier:null,modelName:config.model || 'Qwen3-ASR',draftEnabled:preferences.qwenDraftEnabled !== false,targetReady:false,draftReady:false,runtimeAvailable:false,error:error.message};
  }
}
export function createQwenAssessment(assess) {
  let cached, pending, generation = 0;
  const api = {
    set(value) { generation++; cached = value; pending = undefined; },
    invalidate() { generation++; cached = undefined; pending = undefined; },
    async get() {
      if (cached) return cached;
      if (pending) return pending;
      const current = generation;
      const request = Promise.resolve().then(assess).then(value => {
        if (current === generation) cached = value;
        return current === generation ? value : cached || api.get();
      }).finally(() => { if (pending === request) pending = undefined; });
      pending = request;
      return request;
    }
  };
  return api;
}
