import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

export const converted = {
  '0.6B': [268252576, 'dfb15edd2040061fa0c03a14601ad90b57fa772795c93a39f2b1d9c595e5de7b'],
  '1.7B': [731510400, '0c92384caf22bc533fe1b911c2954638b5bfd332bf0c44b09f382915a8200349'],
};

export async function validDraft(file, [bytes, sha256], signal) {
  signal?.throwIfAborted();
  if ((await stat(file).catch(() => null))?.size !== bytes) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex') === sha256;
}

async function buildDraft(inputs, signal) {
  signal?.throwIfAborted();
  const script = fileURLToPath(new URL('./asr-conversion-worker.mjs', import.meta.url))
    .replace(path.sep + 'app.asar' + path.sep, path.sep + 'app.asar.unpacked' + path.sep);
  const worker = new Worker(script, { workerData: inputs, execArgv: [] });
  const stop = () => { void worker.terminate(); };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const result = await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('草稿模型转换已中断')));
    });
    signal?.throwIfAborted();
    return result;
  } finally {
    signal?.removeEventListener('abort', stop);
    await worker.terminate();
  }
}

export function draftFile(model, paths) {
  return path.join(path.dirname(paths.modelPath), 'Qwen3-ASR-' + model.tier + '-DFlash.gguf');
}

export async function prepareModelConfig(model, paths, executable, findRuntime, signal) {
  if (!model.tier) return { provider: model.provider, family: model.family, executable, ...paths };
  const serverPath = await findRuntime('llama-server');
  if (!serverPath) throw new Error('缺少 llama-server，请安装带本机转写组件的密盒助手。');
  const draftPath = draftFile(model, paths);
  const expected = converted[model.tier];
  if (!await validDraft(draftPath, expected, signal)) {
    const work = await mkdtemp(path.join(path.dirname(draftPath), '.convert-'));
    try {
      const output = path.join(work, 'draft.gguf');
      const result = await buildDraft({ target: paths.modelPath, config: paths.draftConfig, weights: paths.draftWeights, output }, signal);
      if (result.bytes !== expected[0] || result.sha256 !== expected[1]) throw new Error('转换后的草稿模型校验失败');
      signal?.throwIfAborted();
      await rename(output, draftPath);
    } finally { await rm(work, { recursive: true, force: true }); }
  }
  signal?.throwIfAborted();
  return { provider: model.provider, executable, serverPath, modelPath: paths.modelPath,
    projectorPath: paths.projectorPath, draftTier: model.tier, draftPath };
}
