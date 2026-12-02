import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import { RecordingLibrary } from '../library/index.mjs';
import { askKnowledge,searchKnowledge,processReading,needsMaterialTranslation } from './knowledge.mjs';
test('automatic translation follows the native material, target language and minimum length checks', () => {
  const item = { source:'https://example.com/audio', transcript:'We are reviewing the quarterly budget and the project schedule.' };
  assert.equal(needsMaterialTranslation(item, '简体中文'), true);
  assert.equal(needsMaterialTranslation(item, 'English'), false);
  assert.equal(needsMaterialTranslation({...item, source:null}, '简体中文'), false);
  assert.equal(needsMaterialTranslation({...item, transcript:'A brief note.'}, '简体中文'), false);
  assert.equal(needsMaterialTranslation({...item, translation:{language:'简体中文'}}, '简体中文'), false);
});
import { importWeb,importMaterial,convertAudio,fetchMaterialVideo } from './media.mjs';
import {findTool,runTool} from './tools.mjs';
import {changeClaude} from './connections.mjs';
import {exportMacLibrary} from './migration.mjs';
import {setDictationSharing} from '../library/sharing.mjs';
import {createHandler} from '../mcp/index.mjs';

async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'beanpod-parity-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const library=new RecordingLibrary(path.join(dir,'library'));
  return {library,dir};
}
function wav(){
  const b=Buffer.alloc(44+32000);
  b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);
  b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(32000,40);
  for(let i=0;i<16000;i++)b.writeInt16LE(Math.floor(4000*Math.sin(i/10)),44+i*2);
  return b;
}
test('knowledge returns actual timestamp citations and excludes private dictation history',async()=>{
  const records=[{id:1,title:'例会',tags:['预算'],people:['小李'],scene:'meeting',segments:[{start:12,text:'采购预算定为五千元。'}]},{id:2,origin:'语音输入',transcript:'个人预算卡号'}];
  const hits=searchKnowledge(records,'采购预算',{person:'小李'});
  assert.equal(hits.length,1);assert.equal(hits[0].time,12);
  const result=await askKnowledge(records,'采购预算是多少？',{}, {},async(_c,_ins,data)=>{assert.equal(data.sources.length,1);return {answer:'五千元',citations:[1,99,1]};});
  assert.equal(result.answer,'五千元');assert.deepEqual(result.citations.map(s=>s.id),[1]);
});
test('translation and CEFR persist in native record fields; stale replies preserve an edited source',async t=>{
  const {library}=await fixture(t);const item=await library.importNote('One sentence. Two sentences.');
  await library.mutate(rows=>{rows[0].segments=[{start:0,text:'One sentence.'},{start:5,text:'Two sentences.'}];});
  const config={model:'fixture'};const options={language:'简体中文',style:'tech'};
  await processReading(library,item.id,'translation',options,config,async()=>({lines:['一句。','两句。']}));
  await processReading(library,item.id,'study',{},config,async()=>({overall:'B1',words:[{word:'sentence',level:'B1',example:'Two sentences.'}]}));
  const stored=await library.get(item.id);assert.deepEqual(stored.translation.lines,['一句。','两句。']);assert.equal(stored.study.words[0].time,5);
  await assert.rejects(processReading(library,item.id,'translation',options,config,async()=>({lines:['only one']})),/条数/);
  await assert.rejects(processReading(library,item.id,'translation',options,config,async()=>{await library.mutate(rows=>{rows[0].segments[0].text='Other.';});return {lines:['a','b']};}),/变更/);
  assert.deepEqual((await library.get(item.id)).translation.lines,['一句。','两句。']);
});
test('local and podcast import use real FFmpeg, WAV duration and working M4A export',async t=>{
  const {library,dir}=await fixture(t),bytes=wav();const server=createServer((req,res)=>{
    if(req.url==='/feed'){res.setHeader('Content-Type','application/rss+xml');res.end('<rss><channel><item><title>节目</title><enclosure url="/audio.wav"/></item></channel></rss>');}
    else {res.setHeader('Content-Type','audio/wav');res.end(bytes);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port+'/feed';
  const podcast=await importWeb(library,url);assert.equal(podcast.source,url);assert.equal(podcast.title,'节目');assert.equal(podcast.duration,1);
  const imported=await library.audioPath(podcast.id);assert.equal(path.basename(imported),podcast.id+'.wav');
  const output=path.join(dir,'export.m4a');await convertAudio(imported,output,'m4a');assert.match((await fs.readFile(output)).subarray(0,40).toString(),/ftyp/);
  const note=path.join(dir,'采访.md');await fs.writeFile(note,'记录内容');assert.equal((await importMaterial(library,note)).transcript,'记录内容');
});
test('redownloading picture keeps the same recording, original audio and user edits',async t=>{
  const {library,dir}=await fixture(t), source=path.join(dir,'source.mp4');
  await runTool(await findTool('ffmpeg'),['-v','error','-f','lavfi','-i','color=blue:s=64x800:d=0.2','-f','lavfi','-i','anullsrc=r=16000:cl=mono','-shortest','-c:v','libx264','-c:a','aac',source]);
  const bytes=await fs.readFile(source);
  const server=createServer((_req,res)=>{res.setHeader('content-type','video/mp4');res.end(bytes);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const record=await importWeb(library,'http://127.0.0.1:'+server.address().port+'/fixture.mp4');
  await library.update(record.id,{title:'我的标题'});
  const audio=await fs.readFile(await library.audioPath(record.id));
  await fetchMaterialVideo(library,record.id);
  const saved=await library.get(record.id);
  assert.equal(saved.hasVideo,true);assert.equal(saved.title,'我的标题');assert.equal((await library.list()).length,1);
  assert.deepEqual(await fs.readFile(await library.audioPath(record.id)),audio);
  const picture=path.join(library.rootDir,record.id+'.video.mp4');
  const probe=await runTool(await findTool('ffmpeg'),['-v','error','-i',picture,'-vf',"select='eq(ih,720)'",'-frames:v','1','-f','framemd5','-']);
  assert.match(probe,/#dimensions 0: \d+x720/);
});
test('assistant connection preserves other integrations and keeps a restorable backup',async t=>{
  const {dir}=await fixture(t),file=path.join(dir,'claude.json');
  const original={theme:'dark',mcpServers:{other:{command:'original'}}};await fs.writeFile(file,JSON.stringify(original));
  const entry={command:'beanpod',args:['mcp']};await changeClaude(file,entry);const initial=await fs.readdir(dir);await changeClaude(file,entry);
  assert.deepEqual(await fs.readdir(dir),initial);assert.deepEqual(JSON.parse(await fs.readFile(file)).mcpServers.other,original.mcpServers.other);
  await changeClaude(file,null);assert.deepEqual(JSON.parse(await fs.readFile(file)),original);
});
test('Mac library export converts legacy audio on a copy and preserves notes and unknown metadata',async t=>{
  const {dir,library}=await fixture(t),source=path.join(dir,'input.wav'),m4a=path.join(dir,'input.m4a');
  await fs.writeFile(source,wav());
  await convertAudio(source,m4a,'m4a');
  const recording=await library.importAudio(m4a),note=await library.importNote('keep this');
  await library.mutate(rows=>{rows.find(r=>r.id===recording.id).nativeField={nested:42};});
  const before=await fs.readFile(path.join(library.rootDir,'library.json'));
  const dest=await exportMacLibrary(library,dir),rows=JSON.parse(await fs.readFile(path.join(dest,'library.json')));
  assert.equal(rows.find(r=>r.id===note.id).transcript,'keep this');
  assert.deepEqual(rows.find(r=>r.id===recording.id).nativeField,{nested:42});
  assert.equal((await fs.readFile(path.join(dest,recording.id+'.wav'))).toString('ascii',0,4),'RIFF');
  assert.deepEqual(await fs.readFile(path.join(library.rootDir,'library.json')),before);
  await assert.rejects(exportMacLibrary(library,library.rootDir),/以外/);
});
test('MCP writes survive app restarts and readers respect opt-in dictation sharing',async t=>{
  const {library}=await fixture(t),handler=createHandler(library);
  const {id}=await handler.call('add_note',{title:'note',text:'remember me'});
  const reopened=new RecordingLibrary(library.rootDir);
  assert.equal((await reopened.get(id)).inboxPending,true);
  await library.mutate(rows=>{rows[0].origin='语音输入';});
  assert.equal((await handler.call('search_recordings',{})).length,0);
  await setDictationSharing(reopened,true);
  assert.equal((await handler.call('search_recordings',{}))[0].id,id);
  await setDictationSharing(reopened,false);
  await assert.rejects(handler.call('get_recording',{id}),/not found/);
});
