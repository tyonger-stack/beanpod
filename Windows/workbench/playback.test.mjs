import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RecordingLibrary } from '../library/index.mjs';
import { installPlaybackIPC } from './playback.mjs';
import { runAppMenu } from '../client/app-menu.mjs';
test('atomic concurrent marks merge at native two-second spacing without overwriting text or analysis',async()=>{
 const directory=await mkdtemp(path.join(tmpdir(),'beanpod-playback-'));
 try{
 const library=new RecordingLibrary(directory),record=await library.importNote('已保存正文',{title:'原始标题'}),handlers=new Map();
 await library.update(record.id,{summary:'既有纪要',notes:'个人笔记'});
 installPlaybackIPC({handle:(key,fn)=>handlers.set(key,fn),library,preferences:()=>({}),savePreferences:async()=>{}});
 const mark=handlers.get('library:playbackMark');
 await Promise.all([mark(record.id,'add',12),mark(record.id,'add',10),mark(record.id,'add',14),library.update(record.id,{notes:'同时更新笔记'})]);
 await mark(record.id,'add',11);let saved=await library.get(record.id);assert.deepEqual(saved.marks,[10,12,14]);assert.equal(saved.transcript,'已保存正文');assert.equal(saved.title,'原始标题');assert.equal(saved.summary,'既有纪要');assert.equal(saved.notes,'同时更新笔记');
 await Promise.all([mark(record.id,'remove',10),mark(record.id,'add',20),library.update(record.id,{transcript:'用户随后保存正文',title:'随后保存标题'})]);
 saved=await library.get(record.id);assert.deepEqual(saved.marks,[12,14,20]);assert.equal(saved.transcript,'用户随后保存正文');assert.equal(saved.title,'随后保存标题');
 await assert.rejects(mark(record.id,'add',-1),/Invalid mark/);await assert.rejects(mark(record.id,'delete',1),/Invalid mark/);
 }finally{await rm(directory,{recursive:true,force:true});}
});
test('playback rate persistence is ordered and rejects rates outside native choices',async()=>{
 const handlers=new Map(),prefs={},writes=[];
 installPlaybackIPC({handle:(key,fn)=>handlers.set(key,fn),preferences:()=>prefs,savePreferences:async patch=>{if(patch.playRate===.75)await new Promise(r=>setTimeout(r,25));writes.push(patch.playRate);Object.assign(prefs,patch);}});
 const rate=handlers.get('settings:playbackRate');await Promise.all([rate(.75),rate(1.5),rate(2)]);assert.deepEqual(writes,[.75,1.5,2]);assert.equal(prefs.playRate,2);assert.throws(()=>rate(3),/Invalid/);
});
test('mark navigation uses two-second lead-in and previous three-second margin, then starts playback',async()=>{
 let plays=0;const player={hidden:false,currentTime:18,duration:60,getAttribute:()=> 'audio.wav',focus(){},play:async()=>{plays++;}};
 const marks=[10,20,30].map(time=>({dataset:{time:String(time)},focus(){},click(){player.currentTime=Math.max(0,time-2);void player.play();}}));
 const document={getElementById:id=>id==='player'?player:null,querySelectorAll:()=>marks};
 await runAppMenu('next-mark',{document});assert.equal(player.currentTime,28);assert.equal(plays,1);
 await runAppMenu('previous-mark',{document});assert.equal(player.currentTime,18);assert.equal(plays,2);
 await runAppMenu('previous-mark',{document});assert.equal(player.currentTime,8);assert.equal(plays,3);
 assert.equal(await runAppMenu('previous-mark',{document}),false);assert.equal(plays,3);
 player.currentTime=58;await runAppMenu('forward',{document});assert.equal(player.currentTime,59.8);assert.equal(plays,4);
 player.currentTime=8;await runAppMenu('back',{document});assert.equal(player.currentTime,0);assert.equal(plays,5);
});
