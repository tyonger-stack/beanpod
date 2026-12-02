import assert from 'node:assert/strict';
import test from 'node:test';
import { calibrateAsrTier, lastAsrCalibration, recordAsrCalibration } from './asr-calibration.mjs';

const high = { draftTier: '1.7B', draftPath: 'matching-draft.gguf', runtimeMode: 'vulkan' };

function measured(samples, tier = '1.7B') {
  let calls = 0;
  return {
    async transcribe() { calls++; },
    observation() { return { tier, elapsedMs: samples[calls - 2], proposed: 35, accepted: 21 }; },
    calls() { return calls; },
  };
}

test('warmup is excluded and three real request observations determine the median', async () => {
  const driver = measured([900, 40000, 1100]);
  const progress = [];
  const result = await calibrateAsrTier(high, { ...driver, onProgress: event => progress.push(event) });
  assert.equal(driver.calls(), 4);
  assert.equal(result.tier, '1.7B');
  assert.equal(result.elapsedMs, 1100);
  assert.equal(result.durationMs, 11000);
  assert.equal(result.mode, 'vulkan');
  assert.equal(result.suitable, true);
  assert.deepEqual(result.samplesMs, [900, 40000, 1100]);
  assert.equal(progress.length, 4);
});

test('a high pair slower than realtime selects its matching small pair', async () => {
  const result = await calibrateAsrTier(high, measured([12000, 14000, 15000]));
  assert.equal(result.tier, '0.6B');
  assert.equal(result.testedTier, '1.7B');
  assert.equal(result.elapsedMs, 14000);
  assert.equal(result.suitable, false);
});

test('a small pair remains usable with an honest below-realtime result', async () => {
  const result = await calibrateAsrTier({ ...high, draftTier: '0.6B' }, measured([14000, 14000, 14000, 14000, 14000], '0.6B'));
  assert.equal(result.tier, '0.6B');
  assert.equal(result.suitable, false);
  assert.match(result.reason, /低于实时/);
});

test('a high model allocation failure selects the small pair', async () => {
  const result = await calibrateAsrTier(high, { transcribe: async () => { throw new Error('model allocation failed'); } });
  assert.equal(result.tier, '0.6B');
  assert.equal(result.elapsedMs, null);
  assert.match(result.reason, /model allocation failed/);
});

test('cancellation and disk failures preserve the current model instead of triggering another download', async () => {
  const controller = new AbortController();
  await assert.rejects(calibrateAsrTier(high, {
    signal: controller.signal,
    transcribe: async () => { controller.abort(new Error('user cancelled')); },
  }), /user cancelled/);
  await assert.rejects(calibrateAsrTier(high, {
    transcribe: async () => { throw Object.assign(new Error('disk failure'), { code: 'ENOSPC' }); },
  }), /disk failure/);
});

test('a low model runtime failure fails activation', async () => {
  await assert.rejects(calibrateAsrTier({ ...high, draftTier: '0.6B' }, {
    transcribe: async () => { throw new Error('runtime failed'); },
  }), /runtime failed/);
});

test('silent draft disabling cannot pass calibration', async () => {
  await assert.rejects(calibrateAsrTier({ ...high, draftTier: '0.6B' }, {
    transcribe: async () => {},
    observation: () => ({ tier: '0.6B', elapsedMs: 1000, proposed: 0, accepted: 0 }),
  }), /未检测到草稿模型/);
});

test('an assessment is published only when its activation commits', async () => {
  recordAsrCalibration(null);
  const result = await calibrateAsrTier(high, measured([900, 1000, 1100, 1000, 900]));
  assert.equal(lastAsrCalibration(), null);
  recordAsrCalibration(result);
  assert.equal(lastAsrCalibration().tier, '1.7B');
  const detached = lastAsrCalibration();
  detached.tier = '0.6B';
  assert.equal(lastAsrCalibration().tier, '1.7B');
  recordAsrCalibration(null);
});
