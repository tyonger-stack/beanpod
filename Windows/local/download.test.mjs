import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { downloadModel } from './download.mjs';
async function fixture(t) { const dir=await mkdtemp(path.join(os.tmpdir(),'beanpod-download-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir; }
const data=Buffer.from('GGUF fixture model'), model={filename:'fixture.gguf',bytes:data.length,sha256:createHash('sha256').update(data).digest('hex'),url:'https://example.invalid/model'};
test('model download verifies hash and size before atomic activation and reuses verified file',async t=>{const dir=await fixture(t);let calls=0;const fetchImpl=async()=>{calls++;return new Response(data);};const file=await downloadModel(model,dir,{fetchImpl});assert.deepEqual(await readFile(file),data);await downloadModel(model,dir,{fetchImpl});assert.equal(calls,1);assert.deepEqual(await readdir(dir),['fixture.gguf']);});
test('bad model checksum leaves no activated or partial file',async t=>{const dir=await fixture(t);await assert.rejects(downloadModel(model,dir,{fetchImpl:async()=>new Response(Buffer.alloc(data.length))}),/校验失败/);assert.deepEqual(await readdir(dir),[]);});
test('cancelled download removes partial content and never activates model',async t=>{const dir=await fixture(t);const controller=new AbortController();await assert.rejects(downloadModel(model,dir,{signal:controller.signal,fetchImpl:async()=>new Response(new ReadableStream({start(stream){stream.enqueue(data.subarray(0,2));controller.abort();stream.close();}}))}));assert.deepEqual(await readdir(dir),[]);});
