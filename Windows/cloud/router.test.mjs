import test from 'node:test';
import assert from 'node:assert/strict';
import { selectModel, executeWithFallback } from './router.mjs';
test('multi-step rewrite keeps the job cancellation signal through cloud fallback', async () => {
  const controller = new AbortController();
  const config = { model: 'cloud', fallback: { model: 'local' } };
  const result = await executeWithFallback(config, controller.signal, async (model, signal) => {
    assert.equal(signal, controller.signal);
    if (model.model === 'cloud') throw new Error('unreachable');
    return 'completed local rewrite';
  }, { useModelTimeout: false });
  assert.equal(result.value, 'completed local rewrite');
});
test('cloud-first summaries work with either configured service on its own', () => {
  const cloud = { model: 'cloud' }, local = { model: 'local', provider: 'llama' };
  assert.deepEqual(selectModel({ analysisCloud: cloud }, 'analysis', 'cloudFirst'), cloud);
  assert.deepEqual(selectModel({ analysisLocal: local }, 'analysis', 'cloudFirst'), local);
});
test('cloud-first and local-only routing retain separate selections',()=>{const models={asr:{model:'cloud'},asrCloud:{model:'cloud'},asrLocal:{model:'local',provider:'whisper'}};assert.equal(selectModel(models,'asr','cloudFirst').fallback.model,'local');assert.equal(selectModel(models,'asr','local').model,'local');assert.throws(()=>selectModel({asr:models.asr},'asr','cloudFirst'),/备用/);});
test('failure falls back and reports the actual local model',async()=>{const attempts=[];const result=await executeWithFallback({model:'cloud',fallback:{model:'local'}},undefined,async config=>{attempts.push(config.model);if(config.model==='cloud')throw new Error('unreachable');return 'offline result';});assert.deepEqual(attempts,['cloud','local']);assert.deepEqual(result,{value:'offline result',model:'local'});});
test('user cancellation never triggers a local fallback',async()=>{const controller=new AbortController();const attempts=[];await assert.rejects(executeWithFallback({model:'cloud',fallback:{model:'local'}},controller.signal,async config=>{attempts.push(config.model);controller.abort();throw new Error('cancelled');}));assert.deepEqual(attempts,['cloud']);});
test('primary timeout allows a local fallback while caller remains active',async()=>{const keep=setTimeout(()=>{},1000);try{const result=await executeWithFallback({model:'cloud',timeoutSeconds:0.01,fallback:{model:'local'}},undefined,async(config,signal)=>config.model==='local'?'offline':new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true})));assert.equal(result.value,'offline');}finally{clearTimeout(keep);}});
