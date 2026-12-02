import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, readdir, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { downloadModel, downloadableModels } from './download.mjs';
async function fixture(t) { const dir=await mkdtemp(path.join(os.tmpdir(),'beanpod-download-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir; }
const data=Buffer.from('GGUF fixture model'), model={filename:'fixture.gguf',bytes:data.length,sha256:createHash('sha256').update(data).digest('hex'),url:'https://example.invalid/model'};
test('model download verifies hash and size before atomic activation and reuses verified file',async t=>{const dir=await fixture(t);let calls=0;const fetchImpl=async()=>{calls++;return new Response(data);};const file=await downloadModel(model,dir,{fetchImpl});assert.deepEqual(await readFile(file),data);await downloadModel(model,dir,{fetchImpl});assert.equal(calls,1);assert.deepEqual(await readdir(dir),['fixture.gguf']);});
test('bad model checksum leaves no activated or partial file',async t=>{const dir=await fixture(t);await assert.rejects(downloadModel(model,dir,{fetchImpl:async()=>new Response(Buffer.alloc(data.length))}),/校验失败/);assert.deepEqual(await readdir(dir),[]);});
test('cancelled download removes partial content and never activates model',async t=>{const dir=await fixture(t);const controller=new AbortController();await assert.rejects(downloadModel(model,dir,{signal:controller.signal,fetchImpl:async()=>new Response(new ReadableStream({start(stream){stream.enqueue(data.subarray(0,2));controller.abort();stream.close();}}))}));assert.deepEqual(await readdir(dir),[]);});

const catalogModel = { ...downloadableModels[0].files[0], bytes: data.length, sha256: model.sha256 };
test('catalog connection failure falls back to the same pinned revision on hf-mirror and verifies bytes',async t=>{
 const dir=await fixture(t), calls=[];
 const target=await downloadModel(catalogModel,dir,{fetchImpl:async url=>{calls.push(url);if(calls.length===1)throw new TypeError('TLS certificate connection failed');return new Response(data);}});
 assert.deepEqual(calls,[catalogModel.url,catalogModel.url.replace('huggingface.co','hf-mirror.com')]);
 assert.deepEqual(await readFile(target),data);assert.deepEqual(await readdir(dir),[catalogModel.filename]);
});
test('catalog HTTP failures try native mirrors in order and preserve the final checksum gate',async t=>{
 const dir=await fixture(t), calls=[];
 const target=await downloadModel(catalogModel,dir,{fetchImpl:async url=>{calls.push(url);return calls.length<3?new Response('unavailable',{status:calls.length===1?503:403}):new Response(data);}});
 const expectedScope=catalogModel.url.replace('https://huggingface.co/','https://www.modelscope.cn/models/').replace(/\/resolve\/[^/]+\//,'/resolve/master/');
 assert.deepEqual(calls,[catalogModel.url,catalogModel.fallbackURLs[0],expectedScope]);assert.deepEqual(await readFile(target),data);
});
test('all three catalog sources failing leaves no active or partial file',async t=>{
 const dir=await fixture(t), calls=[];
 await assert.rejects(downloadModel(catalogModel,dir,{fetchImpl:async url=>{calls.push(url);return new Response(null,{status:404});}}),/HTTP 404/);
 assert.equal(calls.length,3);assert.deepEqual(await readdir(dir),[]);
});
test('cancelled catalog connection stops without trying either mirror',async t=>{
 const dir=await fixture(t), controller=new AbortController();let calls=0;
 await assert.rejects(downloadModel(catalogModel,dir,{signal:controller.signal,fetchImpl:async()=>{calls++;controller.abort();throw new TypeError('connection closed');}}),{name:'AbortError'});
 assert.equal(calls,1);assert.deepEqual(await readdir(dir),[]);
});
test('mirror checksum mismatch fails closed without trying more sources',async t=>{
 const dir=await fixture(t);let calls=0;
 await assert.rejects(downloadModel(catalogModel,dir,{fetchImpl:async()=>{calls++;if(calls===1)throw new TypeError('TLS failed');return new Response(Buffer.alloc(data.length));}}),/校验失败/);
 assert.equal(calls,2);assert.deepEqual(await readdir(dir),[]);
});
test('local activation failure does not trigger a network retry',async t=>{
 const dir=await fixture(t);await mkdir(path.join(dir,catalogModel.filename));let calls=0;
 await assert.rejects(downloadModel(catalogModel,dir,{fetchImpl:async()=>{calls++;return new Response(data);}}),/EISDIR|ENOTDIR|directory/);
 assert.equal(calls,1);assert.deepEqual(await readdir(dir),[catalogModel.filename]);
});
test('custom and diagnostic Hugging Face URLs do not receive catalog mirror retries',async t=>{
 const dir=await fixture(t);
 for(const url of [model.url,'https://huggingface.co/ggml-org/models/resolve/499bc8821c6b12b4e53c5bffcb21ec206f212d81/tinyllamas/stories260K.gguf']){
  let calls=0;await assert.rejects(downloadModel({...model,url},dir,{fetchImpl:async()=>{calls++;throw new TypeError('TLS failed');}}),/TLS failed/);assert.equal(calls,1);
 }
 assert.deepEqual(await readdir(dir),[]);
});
