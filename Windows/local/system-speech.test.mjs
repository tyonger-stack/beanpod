import test from 'node:test';
import assert from 'node:assert/strict';
import { listSystemRecognizers, parseSystemRecognizers, parseSystemTranscript, runSystemSpeech } from './system-speech.mjs';
test('system recognizer reports unsupported platform without invoking commands',async()=>{let called=false;const result=await listSystemRecognizers({platform:'linux',run:async()=>{called=true;}});assert.equal(result.available,false);assert.equal(called,false);assert.match(result.reason,/没有系统/);});
test('Windows recognizer discovery parses available language and reports missing component',async()=>{const result=await listSystemRecognizers({platform:'win32',run:async(_exe,args)=>{const script=Buffer.from(args.at(-1),'base64').toString('utf16le');assert.match(script,/InstalledRecognizers/);return JSON.stringify([{id:'installed-zh',language:'zh-CN',name:'Chinese'}]);}});assert.equal(result.available,true);assert.equal(result.recognizers[0].language,'zh-CN');const missing=await listSystemRecognizers({platform:'win32',run:async()=>{throw new Error('missing assembly');}});assert.equal(missing.available,false);assert.match(missing.reason,/System.Speech/);});
test('system transcript keeps engine offsets and rejects invalid output',()=>{assert.deepEqual(parseSystemTranscript(JSON.stringify({segments:[{start:1.5,end:2.5,text:'测试'}]})),{transcript:'测试',segments:[{start:1.5,end:2.5,text:'测试'}]});assert.throws(()=>parseSystemTranscript('{"segments":[]}'),/没有识别/);assert.throws(()=>parseSystemRecognizers('[{"id":4}]'),/格式/);});

test('Apple language discovery is permission-free and reports helper failure', async () => {
  const result = await listSystemRecognizers({platform:'darwin',run:async (_exe,args) => { assert.deepEqual(args,['--list']); return JSON.stringify({authorization:0,recognizers:[{id:'en-US',language:'en-US',name:'English'}]}); }});
  assert.equal(result.available,true); assert.equal(result.authorization,0);
  const missing = await listSystemRecognizers({platform:'darwin',run:async()=>{throw new Error('ENOENT');}});
  assert.equal(missing.available,false); assert.match(missing.reason,/npm start/);
});
