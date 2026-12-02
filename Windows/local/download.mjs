import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

const file = (role, filename, bytes, sha256, repo, revision) => ({ role, filename, bytes, sha256, url: `https://huggingface.co/${repo}/resolve/${revision}/${filename}`, fallbackURLs: [`https://hf-mirror.com/${repo}/resolve/${revision}/${filename}`, `https://www.modelscope.cn/models/${repo}/resolve/master/${filename}`] });
export const downloadableModels = [
  { id: 'qwen3-4b', name: 'Qwen3-4B Q4_K_M', provider: 'llama', runtime: 'llama-completion', files: [file('modelPath', 'Qwen3-4B-Q4_K_M.gguf', 2497280256, '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5', 'Qwen/Qwen3-4B-GGUF', 'bc640142c66e1fdd12af0bd68f40445458f3869b')] },
  { id: 'qwen3-asr', name: 'Qwen3-ASR 0.6B', provider: 'qwen-asr', runtime: 'llama-mtmd-cli', files: [
    file('modelPath', 'Qwen3-ASR-0.6B-Q8_0.gguf', 804749248, 'bca259818b50ca7c4c05e9bdb35a5dc04fa039653a6d6f3f0f331f96f6aa1971', 'ggml-org/Qwen3-ASR-0.6B-GGUF', '928ab958557df9aa2ef1c93e0e83c7ad0933fae2'),
    file('projectorPath', 'mmproj-Qwen3-ASR-0.6B-Q8_0.gguf', 214392480, '41a342b5e4c514e968cb756de6cd1b7be39eff43c44c57a2ef5fc6522e36603d', 'ggml-org/Qwen3-ASR-0.6B-GGUF', '928ab958557df9aa2ef1c93e0e83c7ad0933fae2') ] },
  { id: 'gemma4-asr', name: 'Gemma 4 E2B BF16', provider: 'gemma-asr', runtime: 'llama-mtmd-cli', files: [
    file('modelPath', 'gemma-4-E2B-it-BF16.gguf', 9311299520, '64fd524bfc9d53be67c27a63ddd98df0930883a4bcb855f8bc60470f6c4ef5ee', 'ggml-org/gemma-4-E2B-it-GGUF', '2a8538c2e2d4687953a86c422c7c623cfd022880'),
    file('projectorPath', 'mmproj-gemma-4-E2B-it-BF16.gguf', 986833696, '81a9cc75a12f1cd9fa91d69896794e1791489c423a59fbf0d50cf5ad633493c0', 'ggml-org/gemma-4-E2B-it-GGUF', '2a8538c2e2d4687953a86c422c7c623cfd022880') ] },
  { id: 'gemma4-text', storageID: 'gemma4-asr', name: 'Gemma 4 E2B BF16（整理）', provider: 'llama', family: 'gemma', runtime: 'llama-completion', files: [file('modelPath', 'gemma-4-E2B-it-BF16.gguf', 9311299520, '64fd524bfc9d53be67c27a63ddd98df0930883a4bcb855f8bc60470f6c4ef5ee', 'ggml-org/gemma-4-E2B-it-GGUF', '2a8538c2e2d4687953a86c422c7c623cfd022880')] },
  { id: 'paraformer', name: 'Paraformer Q8', provider: 'paraformer', runtime: 'llama-funasr-paraformer', files: [file('modelPath', 'paraformer-q8.gguf', 236929024, '42bf76ea1575a336aaca4c1b7c01a82b79113e6d04d0d6b799561bfcf07ee011', 'FunAudioLLM/Paraformer-GGUF', '1a5063b305a2b4e418ccffaf7be2c02a3cac6c89')] },
  { id: 'funasr-nano', name: 'Fun-ASR-Nano', provider: 'funasr-nano', runtime: 'llama-funasr-cli', files: [
    file('modelPath', 'qwen3-0.6b-q8_0.gguf', 804753280, '819f385dc0e035dccc3d9e7edaf6b7b044b8ba7ace63cbcbf84c7e397eecbf27', 'FunAudioLLM/Fun-ASR-Nano-GGUF', '46e849502a867080d66d351b8dfb1018b607e509'),
    file('encoderPath', 'funasr-encoder-f16.gguf', 469331008, 'f92f91d01a24fbed6c863495b2ee8c6a6788144a02858b75743f0946668de8a2', 'FunAudioLLM/Fun-ASR-Nano-GGUF', '46e849502a867080d66d351b8dfb1018b607e509') ] }
];
const asr17Repo = 'ggml-org/Qwen3-ASR-1.7B-GGUF';
const asr17Revision = '3b2c29585c2180452ccb14d3b6b58127f352400d';
const asrTargets = {
  '0.6B': downloadableModels.find(model => model.id === 'qwen3-asr').files,
  '1.7B': [
    file('modelPath', 'Qwen3-ASR-1.7B-Q8_0.gguf', 2165035232, 'cd5f5ce9d7c9c03ff47d54d7f2726e63a39e61e3001640c5d08b6e4d3aed1e6d', asr17Repo, asr17Revision),
    file('projectorPath', 'mmproj-Qwen3-ASR-1.7B-Q8_0.gguf', 355709376, '24eaf9a96fa94fe36ed0c1de68d44cccdb3f2229ee614e5b1b5bab951bc37883', asr17Repo, asr17Revision),
  ],
};
for (const [tier, revision, size, weightsHash, configHash] of [
  ['0.6B', 'fbf0ce97e3b76d8cd9f3da1791a8872c3d4c3a45', 262451248, 'bbfc427b9e57cb3663d23ab796d05ca82070bbdfe4c42dc9a5813430a0ace219', 'de349d2f8494363a3a3641ca6554a3841e001f769de089974a5349c9580931da'],
  ['1.7B', '23a0db8ae3f0724ccb7227c969a57651ddade2e0', 725684336, '00c32b078e3613073c0437e69519eb7811cbf97fcbd0066d05d62be7273670b8', '890b34fd509f74fa8aeceaaea921d5d9a7110f177b75185aa54d4edb9f6af4e1'],
]) {
  const repo = 'wilsonzheng0327/Qwen3-ASR-' + tier + '-dflash';
  downloadableModels.push({
    id: 'qwen3-asr-dflash-' + tier, storageID: tier === '0.6B' ? 'qwen3-asr' : 'qwen3-asr-1.7b',
    tier, name: 'Qwen3-ASR ' + tier + ' + DFlash', provider: 'qwen-asr', runtime: 'llama-mtmd-cli',
    files: [...asrTargets[tier], file('draftConfig', 'config.json', 1858, configHash, repo, revision),
      file('draftWeights', 'model.safetensors', size, weightsHash, repo, revision)],
  });
}
export const platformModels = (platform = process.platform) => downloadableModels.filter(model => !model.tier || platform === 'win32');
async function checksum(file, signal) { const hash = createHash('sha256'); for await (const chunk of createReadStream(file, { signal })) hash.update(chunk); return hash.digest('hex'); }
export async function downloadModel(model, directory, { signal, fetchImpl = fetch, progress = () => {} } = {}) {
  if (!/^[\w.-]+$/.test(model.filename) || !/^[a-f0-9]{64}$/.test(model.sha256) || !Number.isSafeInteger(model.bytes) || model.bytes < 1) throw new Error('Invalid model manifest');
  signal?.throwIfAborted(); await mkdir(directory, { recursive: true });
  const target = path.join(directory, model.filename);
  try { if ((await stat(target)).size === model.bytes && await checksum(target, signal) === model.sha256) { signal?.throwIfAborted(); return target; } } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = target + '.partial';
  let output;
  try {
    const manifest = downloadableModels.flatMap(entry => entry.files).find(file => file.url === model.url && file.filename === model.filename);
    const sources = [model.url, ...(manifest?.fallbackURLs || [])];
    let response;
    for (let index = 0; index < sources.length; index++) {
      signal?.throwIfAborted();
      try {
        response = await fetchImpl(sources[index], { signal });
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => {});
          throw new Error(`模型下载失败 HTTP ${response.status}`);
        }
        break;
      } catch (error) {
        signal?.throwIfAborted();
        if (error.name === 'AbortError' || index === sources.length - 1) throw error;
      }
    }
    output = await open(temporary, 'w'); const hash = createHash('sha256'); let bytes = 0, updated = 0;
    for await (const chunk of response.body) {
      signal?.throwIfAborted(); bytes += chunk.length;
      if (bytes > model.bytes) throw new Error('模型文件大小与清单不符');
      hash.update(chunk); await output.writeFile(chunk);
      if (Date.now() - updated > 200) { progress({ received: bytes, total: model.bytes }); updated = Date.now(); }
    }
    if (bytes !== model.bytes || hash.digest('hex') !== model.sha256) throw new Error('模型校验失败，文件未启用');
    await output.sync(); await output.close(); output = null; signal?.throwIfAborted();
    await rename(temporary, target); progress({ received: bytes, total: model.bytes }); return target;
  } catch (error) { await output?.close().catch(() => {}); await rm(temporary, { force: true }); throw error; }
}
