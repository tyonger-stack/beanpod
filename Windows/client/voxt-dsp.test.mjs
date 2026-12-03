import test from 'node:test';
import assert from 'node:assert/strict';
import { VoxtHighPass, VoxtStream, processVoxtFile, voxtGain } from './voxt-dsp.mjs';
import { PCMRecorder } from './pcm-recorder.mjs';
import { readMonoPCM, withVoxtAudio } from '../local/voxt-audio.mjs';
import { automationDefaults, validatePreferences } from '../cloud/settings.mjs';

test('Voxt is opt-in and validates persisted settings', () => {
  assert.equal(automationDefaults.voxtOptimization, false);
  for (const value of [true, false]) assert.doesNotThrow(() => validatePreferences({voxtOptimization:value}));
  assert.throws(() => validatePreferences({voxtOptimization:'true'}));
});
test('high-pass state crosses input boundaries without mutating source', () => {
  const input=Int16Array.from({length:17013},(_,i)=>Math.round(3000*Math.sin(i*0.02)+1500*Math.sin(i*0.16)));
  const original=input.slice(), expected=new VoxtHighPass().process(input), hp=new VoxtHighPass(), actual=new Int16Array(input.length);
  for(let at=0;at<input.length;at+=4096) actual.set(hp.process(input.subarray(at,at+4096)),at);
  assert.deepEqual(actual,expected);assert.deepEqual(input,original);
});
test('file and streaming preserve every tail sample and limiter ceiling', () => {
  const input=Int16Array.from({length:64077},(_,i)=>i<16000?0:Math.round(32767*Math.sin(i*0.17)));
  for(const output of [processVoxtFile(input), new VoxtStream().process(input)]) {
    assert.equal(output.length,input.length);
    assert.ok(output.every(v=>Math.abs(v)<=Math.round(32768*10**(-1/20))));
  }
  assert.equal(voxtGain(-40,-70,-30),12);assert.equal(voxtGain(-40,-50,-30),0);assert.equal(voxtGain(-3,-70,-1),-6);
});
test('overlapping recorder snapshots reuse processed samples while final WAV keeps originals', async () => {
  const recorder=new PCMRecorder({context:{sampleRate:16000}},{voxtOptimization:true,retainSnapshots:true}); recorder.state='recording';
  const input=Float32Array.from({length:4096},(_,i)=>0.02*Math.sin(i*0.16)+0.2);
  recorder.addSamples(input);const first=readMonoPCM(recorder.snapshot(0,4096)).samples;
  recorder.addSamples(input);const second=readMonoPCM(recorder.snapshot(0,8192)).samples;
  assert.deepEqual(second.subarray(0,4096),first);
  const original=Int16Array.from(input,v=>Math.round(v*(v<0?32768:32767)));
  assert.notDeepEqual(first,original);
  let saved;recorder.ondataavailable=e=>{saved=e.data;};recorder.stop();
  const final=readMonoPCM(new Uint8Array(await saved.arrayBuffer())).samples;
  assert.deepEqual(final.subarray(0,4096),original);assert.deepEqual(final.subarray(4096),original);
});
test('disabled processing passes original path through without decoding', async () => {
  assert.equal(await withVoxtAudio('/unchanged/source',false,undefined,file=>file),'/unchanged/source');
});
test('regular recording keeps no duplicate full-duration ASR sample buffer', () => {
  const recorder=new PCMRecorder({context:{sampleRate:16000}},{voxtOptimization:true});recorder.state='recording';
  recorder.addSamples(new Float32Array(4096).fill(0.2));
  assert.equal(recorder.asrChunks,null);assert.equal(recorder.chunks.length,1);assert.equal(recorder.clipSamples,4096);
  assert.throws(()=>recorder.snapshot(0,4096),/disabled/);
});
