import { executeWithFallback } from '../cloud/router.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { qwenManifest, qwenPaths, qwenInventory, resolveQwenConfig, verifyQwenTier, effectiveQwenStatus, createQwenAssessment } from './qwen-tiers.mjs';
import { converted } from './asr-install.mjs';
import { automationDefaults, validatePreferences, ModelSettings } from '../cloud/settings.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
test('manual tiers, target-only operation, auto fallback, persistence, and local integrity', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'qwen-tier-contract-'));
  const originals = ['0.6B','1.7B'].map(tier => ({tier, files:structuredClone(qwenManifest(tier).files), converted:[...converted[tier]]}));
  t.after(async () => { for (const original of originals) { qwenManifest(original.tier).files = original.files; converted[original.tier] = original.converted; } await rm(directory,{recursive:true,force:true}); });
  for (const tier of ['0.6B','1.7B']) {
    for (const file of qwenManifest(tier).files) { file.bytes = 3; file.sha256 = hash('abc'); }
    converted[tier] = [3,hash('abc')];
  }
  assert.equal(automationDefaults.qwenASRTier,'auto');
  for (const tier of ['auto','0.6B','1.7B']) assert.doesNotThrow(()=>validatePreferences({qwenASRTier:tier}));
  assert.throws(()=>validatePreferences({qwenASRTier:'7B'}));
  const paths = qwenPaths(directory,'0.6B');
  await mkdir(path.dirname(paths.modelPath),{recursive:true});
  await writeFile(paths.modelPath,'abc'); await writeFile(paths.projectorPath,'abc');
  const base = {provider:'qwen-asr',executable:process.execPath,serverPath:process.execPath,modelPath:paths.modelPath,projectorPath:paths.projectorPath};
  assert.equal(qwenInventory(directory)['0.6B'].targetReady,true);
  assert.equal(qwenInventory(directory)['0.6B'].pairReady,false);
  assert.throws(()=>resolveQwenConfig(base,{qwenASRTier:'0.6B'},directory),/匹配草稿/);
  assert.equal(resolveQwenConfig(base,{qwenASRTier:'0.6B',qwenDraftEnabled:false},directory).draftPath,undefined);
  await writeFile(paths.draftPath,'abc');
  assert.equal((await verifyQwenTier(directory,'0.6B')).verified,true);
  assert.equal(resolveQwenConfig(base,{qwenASRTier:'auto'},directory,'1.7B').draftTier,'0.6B');
  assert.throws(()=>resolveQwenConfig(base,{qwenASRTier:'1.7B'},directory,'0.6B'),/1.7B/);
  const high = qwenPaths(directory,'1.7B'); await mkdir(path.dirname(high.modelPath),{recursive:true});
  for (const file of [high.modelPath,high.projectorPath,high.draftPath]) await writeFile(file,'abc');
  const selected = resolveQwenConfig(base,{qwenASRTier:'1.7B'},directory,'0.6B');
  assert.equal(selected.modelPath,high.modelPath); assert.equal(selected.projectorPath,high.projectorPath); assert.equal(selected.draftPath,high.draftPath);
  const settings = new ModelSettings(path.join(directory,'settings.json'),{});
  await settings.save('asr',selected); const reopened = new ModelSettings(settings.file,{}); await reopened.load();
  assert.equal(reopened.models.asr.draftTier,'1.7B');
  const legacy = {...base,modelPath:'/custom/legacy.gguf'};
  assert.deepEqual(resolveQwenConfig(legacy,{qwenASRTier:'auto'},directory),legacy);
  const whisper = {provider:'whisper',modelPath:'/custom/whisper.bin'};
  assert.deepEqual(resolveQwenConfig(whisper,{qwenASRTier:'1.7B'},directory),whisper);
  await writeFile(high.projectorPath,'bad');
  await assert.rejects(verifyQwenTier(directory,'1.7B'),/校验失败/);
  assert.equal(qwenInventory(directory)['1.7B'].targetReady,false);
  assert.throws(()=>resolveQwenConfig(base,{qwenASRTier:'1.7B'},directory),/下载/);
  await writeFile(high.projectorPath,'abc'); await writeFile(high.draftPath,'bad');
  await assert.rejects(verifyQwenTier(directory,'1.7B'),/草稿校验失败/);
  assert.equal(qwenInventory(directory)['1.7B'].pairReady,false);
  await writeFile(high.draftPath,'abc');
  assert.equal((await verifyQwenTier(directory,'1.7B')).verified,true);
  assert.equal(qwenInventory(directory)['1.7B'].pairReady,true);
  const nested = resolveQwenConfig({model:'cloud',fallback:base},{qwenASRTier:'1.7B'},directory);
  assert.deepEqual(nested.fallback,base);
  await rm(high.modelPath);
  const cloudWithMissingFallback = {model:'working-cloud',fallback:base};
  const run = failPrimary => executeWithFallback(cloudWithMissingFallback,undefined,async config => {
    if (!config.provider) { if (failPrimary) throw new Error('cloud failed'); return 'cloud result'; }
    return resolveQwenConfig(config,{qwenASRTier:'1.7B'},directory);
  });
  assert.equal((await run(false)).value,'cloud result');
  await assert.rejects(run(true),/请先下载 Qwen3-ASR 1.7B/);
  const active = effectiveQwenStatus(base,{qwenASRTier:'auto'},directory,'1.7B');
  assert.equal(active.ready,true); assert.equal(active.tier,'0.6B');
  await rm(paths.draftPath);
  const targetOnly = effectiveQwenStatus(base,{qwenASRTier:'0.6B',qwenDraftEnabled:false},directory,'1.7B');
  assert.equal(targetOnly.ready,true); assert.equal(targetOnly.draftEnabled,false);
  assert.equal(effectiveQwenStatus(legacy,{qwenASRTier:'1.7B'},directory,'1.7B').custom,true);
  assert.equal(effectiveQwenStatus(legacy,{qwenASRTier:'1.7B'},directory,'1.7B').tier,null);
  assert.deepEqual(resolveQwenConfig(legacy,{qwenASRTier:'1.7B'},directory),legacy);
  await writeFile(paths.draftPath,'abc');
  const controller = new AbortController(); controller.abort();
  await assert.rejects(verifyQwenTier(directory,'0.6B',controller.signal),/abort/i);
});

test('assessment is lazy, shares in-flight work, and latest inspection supersedes old work', async () => {
  let calls = 0, release;
  const assessment = createQwenAssessment(() => { calls++; return new Promise(resolve => { release = resolve; }); });
  assert.equal(calls,0);
  const first = assessment.get(), second = assessment.get();
  await Promise.resolve(); assert.equal(calls,1);
  assessment.set({recommendedTier:'1.7B'});
  release({recommendedTier:'0.6B'});
  assert.equal((await first).recommendedTier,'1.7B');
  assert.equal((await second).recommendedTier,'1.7B');
  assert.equal((await assessment.get()).recommendedTier,'1.7B'); assert.equal(calls,1);
  assessment.invalidate(); const third = assessment.get(); await Promise.resolve();
  assert.equal(calls,2); release({recommendedTier:'0.6B'});
  assert.equal((await third).recommendedTier,'0.6B');
  assessment.invalidate(); const stale = assessment.get(); await Promise.resolve(); const releaseStale = release;
  assessment.invalidate(); const latest = assessment.get(); await Promise.resolve();
  releaseStale({recommendedTier:'1.7B'}); release({recommendedTier:'0.6B'});
  assert.equal((await stale).recommendedTier,'0.6B'); assert.equal((await latest).recommendedTier,'0.6B');
});
