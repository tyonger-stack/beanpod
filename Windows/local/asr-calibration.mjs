import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { lastAsrDraft, transcribeWithDraft } from './asr-server.mjs';

const samplePath = fileURLToPath(new URL('./asr-calibration.wav', import.meta.url));
const sampleHash = '59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e';
const durationMs = 11_000;
let lastCalibration = null;

export function lastAsrCalibration() {
  return lastCalibration ? { ...lastCalibration } : null;
}

export function recordAsrCalibration(result) {
  lastCalibration = result ? { ...result } : null;
}

export async function calibrateAsrTier(config, {
  signal,
  onProgress = () => {},
  transcribe = transcribeWithDraft,
  observation = lastAsrDraft,
} = {}) {
  signal?.throwIfAborted();
  if (!['0.6B', '1.7B'].includes(config.draftTier) || !config.draftPath) throw new Error('缺少匹配的 ASR 草稿模型');
  const sample = await readFile(samplePath, { signal });
  if (createHash('sha256').update(sample).digest('hex') !== sampleHash) throw new Error('本机性能测试音频损坏，请重新安装密盒助手');
  const base = { testedTier: config.draftTier, tier: config.draftTier, durationMs, mode: config.runtimeMode || 'auto' };
  try {
    onProgress({ phase: 'calibrating', message: `正在预热 Qwen3-ASR ${config.draftTier} 和草稿模型` });
    await transcribe(samplePath, { ...config, timeoutSeconds: 120 }, { signal });
    signal?.throwIfAborted();
    const samplesMs = [];
    for (let index = 0; index < 3; index++) {
      onProgress({ phase: 'calibrating', message: `正在用 11 秒语音测试 Qwen3-ASR ${config.draftTier}（${index + 1}/3）` });
      await transcribe(samplePath, { ...config, timeoutSeconds: 45 }, { signal });
      signal?.throwIfAborted();
      const measurement = observation();
      if (measurement?.tier !== config.draftTier || !Number.isFinite(measurement?.elapsedMs) || measurement.elapsedMs <= 0) {
        throw new Error('本机转写服务没有返回有效的性能数据');
      }
      if (!(measurement.proposed > 0) || !(measurement.accepted > 0)) throw new Error('本机测试未检测到草稿模型参与转写');
      samplesMs.push(Math.round(measurement.elapsedMs));
    }
    const elapsedMs = [...samplesMs].sort((left, right) => left - right)[1];
    const suitable = elapsedMs <= durationMs;
    if (!suitable && config.draftTier === '1.7B') {
      return { ...base, tier: '0.6B', elapsedMs, samplesMs, suitable: false,
        reason: `1.7B 处理 11 秒语音的 3 次测试中位耗时 ${(elapsedMs / 1000).toFixed(1)} 秒，改用 0.6B` };
    }
    return { ...base, elapsedMs, samplesMs, suitable,
      reason: `${config.draftTier} 处理 11 秒语音的 3 次测试中位耗时 ${(elapsedMs / 1000).toFixed(1)} 秒${suitable ? '，已通过实时速度检查' : '，当前设备转写速度低于实时'}` };
  } catch (error) {
    signal?.throwIfAborted();
    if (config.draftTier === '0.6B' || ['ENOENT', 'ENOSPC', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    return { ...base, tier: '0.6B', elapsedMs: null, suitable: false,
      reason: `1.7B 未能完成本机推理测试，改用 0.6B。${error.message}` };
  }
}
