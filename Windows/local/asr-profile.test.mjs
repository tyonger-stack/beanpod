import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceFreeGiB, recommendQwenTier } from './asr-profile.mjs';
import { platformModels } from './download.mjs';
import { normalizeModel } from '../cloud/settings.mjs';

test('tier selection uses free resources on one adapter and produces a matching downloadable pair', () => {
  const high = { freeGiB: 9, gpuGiB: 0, threads: 8, bandwidthGiBs: 17 };
  const profile = delta => recommendQwenTier({ ...high, ...delta });
  assert.equal(profile({}).tier, '1.7B');
  assert.equal(profile({ bandwidthGiBs: 6 }).tier, '0.6B');
  assert.equal(profile({ gpuGiB: 6, threads: 2 }).tier, '1.7B');
  assert.equal(profile({ gpuGiB: 6, freeGiB: 2 }).tier, '0.6B');
  const free = deviceFreeGiB([{ name: 'Adapter A (8192 MiB, 3072 MiB free)' }, { name: 'Adapter B (3 GiB free)' }]);
  assert.equal(free, 3);
  for (const pair of [profile({}), profile({ freeGiB: 2 })]) {
    const manifest = platformModels('win32').find(model => model.id === pair.id);
    assert.equal(manifest.tier, pair.tier);
    for (const file of manifest.files) assert.ok(file.url.includes(pair.tier));
    assert.deepEqual(manifest.files.map(file => file.role), ['modelPath', 'projectorPath', 'draftConfig', 'draftWeights']);
    assert.equal(platformModels('darwin').some(model => model.id === pair.id), false);
  }
});

test('persisted draft configuration retains tier, paths and compatibility with existing plain ASR', () => {
  const plain = { provider: 'qwen-asr', executable: 'recognizer', projectorPath: 'audio.gguf', modelPath: 'target.gguf' };
  assert.equal(normalizeModel(plain).draftPath, undefined);
  const pair = { ...plain, serverPath: 'server', draftPath: 'draft.gguf', draftTier: '0.6B' };
  assert.deepEqual(normalizeModel(normalizeModel(pair)), normalizeModel(pair));
  assert.throws(() => normalizeModel({ ...pair, draftTier: '4B' }));
});
