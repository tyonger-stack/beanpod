import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RecordingLibrary } from './index.mjs';
import { RecordingTrash } from '../trash/index.mjs';
import { filterRecordings, dashboard, materialPlatform } from '../client/library-view.mjs';
test('segment edits preserve Mac fields and invalidate stale derivatives', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),'beanpod-parity-')); const library = new RecordingLibrary(root);
  const item = await library.importNote('原句');
  await library.mutate(records => Object.assign(records[0], { segments: [{ start:0,text:'原句',speaker:0,unknown:'keep' }], speakers:['张三'], translation:{text:'old'},study:{text:'old'}, macOnly:{ value:42 } }));
  await assert.rejects(library.update(item.id,{transcript:'另一个正文'}),/分句时间戳/);
  await library.update(item.id,{ transcript:'新句', segments:[{start:1,text:'新句',speaker:0,unknown:'keep'}], notes:'个人笔记', marks:[1,2] });
  const saved = await library.get(item.id); assert.equal(saved.segments[0].unknown,'keep'); assert.deepEqual(saved.macOnly,{value:42}); assert.equal(saved.translation,undefined); assert.equal(saved.study,undefined);
  await assert.rejects(library.update(item.id,{segments:[{start:-1,text:'坏'}]}),/Invalid segments/);
  await library.exportNote(item.id,path.join(root,'note.txt'),{format:'txt'}); assert.match(await readFile(path.join(root,'note.txt'),'utf8'),/个人笔记/);
});
test('seven day trash expiry retains fresh records', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),'beanpod-expiry-')); const library = new RecordingLibrary(root); const trash = new RecordingTrash(root);
  const first = await library.importNote('old'), second = await library.importNote('new');
  await trash.moveToTrash(first.id); await trash.moveToTrash(second.id);
  const entries = await trash.list(); const old = entries.find(entry => entry.recording.id === first.id);
  const file = path.join(old.recoveryPath,'entry.json'); const manifest = JSON.parse(await readFile(file,'utf8')); manifest.deletedAt = new Date(Date.now()-8*86400000).toISOString(); await writeFile(file,JSON.stringify(manifest));
  assert.equal(await trash.purgeExpired(),1); assert.equal((await trash.list())[0].recording.id,second.id);
});
test('search combines summary, tags and people with native scene/date/status filters', () => {
  const now = Date.now(); const items = [{id:1,title:'甲',summary:'会议结论',tags:['跟进'],people:['张三'],scene:'meeting',duration:120,date:(now-Date.UTC(2001,0,1))/1000}, {id:2,title:'乙',duration:60}];
  assert.deepEqual(filterRecordings(items,{query:'张三 跟进',scene:'meeting',days:'7',processing:'done'},now).map(i=>i.id),[1]);
  const stats = dashboard(items,now); assert.equal(stats.week,1); assert.equal(stats.seconds,180); assert.equal(stats.scenes.find(s=>s.key==='meeting').count,1);
});

import {pcmPeaks} from './waveform.mjs';
test('materials group saved platform metadata and fall back to source hostname', () => {
  const items = [{ id: 1, source: 'https://example.com/a', origin: '课程 · @甲' }, { id: 2, source: 'https://example.com/b', origin: '课程 · @乙' }, { id: 3, source: 'https://other.example/video' }, { id: 4, origin: '课程' }];
  assert.deepEqual(items.map(materialPlatform), ['课程', '课程', 'other.example', '']);
  assert.deepEqual(filterRecordings(items, { query: '', materialPlatform: '课程' }).map(item => item.id).sort(), [1, 2]);
});
test('14 calendar days include older recordings and exclude materials and dictation', () => {
  const now = new Date(2026, 11, 2, 12).getTime();
  const item = (days, duration, extra = {}) => ({ date: (now - days * 86400000 - Date.UTC(2001, 0, 1)) / 1000, duration, ...extra });
  const stats = dashboard([item(0, 60), item(10, 120), item(13, 30), item(14, 500), item(1, 999, { source: 'https://example.com' }), item(1, 999, { origin: '语音输入' })], now);
  assert.equal(stats.days.length, 14);
  assert.equal(stats.days.reduce((sum, day) => sum + day.seconds, 0), 210);
  assert.equal(stats.days[0].seconds, 30);
  assert.equal(stats.week, 1);
});
test('waveform peaks measure PCM amplitude and duration', async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'beanpod-wave-'));const file=path.join(root,'sample.wav');const wav=Buffer.alloc(44+8000*2);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(16000,40);for(let i=0;i<8000;i++)wav.writeInt16LE([0,8192,24576,0][Math.floor(i/2000)],44+i*2);await writeFile(file,wav);const result=await pcmPeaks(file,4);assert.equal(result.duration,1);assert.deepEqual(result.peaks,[0,.25,.75,0]);
});
