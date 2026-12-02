import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {frame,listFrame,downloadFrame,CMD,Reassembler,Download,u32,parseList} from './protocol.mjs';
import {CardSession} from './session.mjs';
import {registerGetSeed} from './main.mjs';
import {RecordingLibrary} from '../library/index.mjs';
test('GSC10 frames match native Swift golden fixtures and forbidden clearing command rejects',()=>{
 assert.equal(Buffer.from(listFrame()).toString('hex'),'fcfcfcfc43000800010000000500000039bdbfa9');
 assert.equal(Buffer.from(downloadFrame('2026-10-10-15-06-15.ogg')).toString('hex'),'fcfcfcfc45011b0000000000323032362d31302d31302d31352d30362d31352e6f67679cb361fa');
 assert.throws(()=>frame(0x41),/Unsupported/);
 const decoder=new Reassembler();const bytes=frame(CMD.fileSize,u32(10));assert.deepEqual(decoder.feed(bytes.slice(0,7)),[]);assert.equal(decoder.feed(bytes.slice(7))[0].cmd,CMD.fileSize);
 const corrupt=bytes.slice();corrupt[8]^=1;assert.deepEqual(new Reassembler().feed(corrupt),[]);
});
test('download verifies byte coverage even for reordered and repeated chunks',()=>{
 const job=new Download('x.ogg');job.add({cmd:CMD.fileSize,body:u32(10)});const data=(end,bytes)=>({cmd:CMD.data,body:new Uint8Array([...u32(end),...bytes])});
 job.add(data(10,[5,6,7,8,9]));job.add(data(10,[5,6,7,8,9]));assert.equal(job.complete,false);assert.equal(job.received,5);job.add(data(5,[0,1,2,3,4]));assert.equal(job.complete,true);assert.deepEqual([...job.data],[0,1,2,3,4,5,6,7,8,9]);
});
test('session lists, downloads complete Ogg, acknowledges deletion, and cancels pending request',async()=>{
 let receive;const bytes=new Uint8Array(40);bytes.set(new TextEncoder().encode('OggS'));const sent=[];
 const session=new CardSession({subscribe:fn=>(receive=fn,()=>{}),write:async bytes=>{const command=new DataView(bytes.buffer).getUint16(4,true);sent.push(command);if(command===CMD.list)queueMicrotask(()=>receive(frame(CMD.list,new TextEncoder().encode('1,2026-11-16-09-12-04.ogg,2026-11-16 09:12:14,40;'))));if(command===CMD.download)queueMicrotask(()=>{receive(frame(CMD.fileSize,u32(40)));receive(frame(CMD.data,new Uint8Array([...u32(40),...ogg])));receive(frame(CMD.done,u32(40)));});if(command===CMD.delete)queueMicrotask(()=>receive(frame(CMD.delete,new Uint8Array([1]))));}});const ogg=bytes;
 const [file]=await session.initialize();assert.equal(file.duration,10);assert.equal((await session.download(file.name)).length,40);assert.equal(await session.delete(file.name),true);assert.equal(sent.includes(0x41),false);
 const pending=new CardSession({subscribe:()=>()=>{},write:async()=>{},timeout:1000});const request=pending.list();pending.disconnect();await assert.rejects(request,/断开/);
});
test('card import persists metadata atomically and deduplicates concurrent copies',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'gsc10-test-'));const library=new RecordingLibrary(root);const handlers=new Map();registerGetSeed({handle:(key,value)=>handlers.set(key,value),library});const bytes=new Uint8Array(40);bytes.set(new TextEncoder().encode('OggS'));const meta={deviceID:'card-1',name:'2026-11-16-09-12-04.ogg',duration:10};
 const [first,second]=await Promise.all([handlers.get('getseed:import')(bytes,meta),handlers.get('getseed:import')(bytes,meta)]);assert.equal(first.id,second.id);assert.equal((await library.list()).length,1);assert.equal(first.cardFile,meta.name);assert.equal((await handlers.get('getseed:history')('card-1')).length,1);await library.mutate(records=>records.splice(0,1));const history=await handlers.get('getseed:history')('card-1');assert.equal(history.length,1);assert.equal(history[0].available,false);
});
