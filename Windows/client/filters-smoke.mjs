import { _electron as electron } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { RecordingLibrary } from '../library/index.mjs';
const root = path.resolve(import.meta.dirname, '..');
const out = path.resolve(root, '../.omo/evidence/mac-parity/filters');
await mkdir(out, {recursive:true});
const directory = path.join(out, `library-${Date.now()}`);
const library = new RecordingLibrary(directory);
const starred = await library.importNote('星标正文', {title:'星标笔记'});
await library.update(starred.id, {starred:true});
const pending = await library.importNote('待办正文', {title:'待办笔记'});
await library.update(pending.id, {todos:[{id:'11111111-2222-4333-8444-555555555555',text:'未完成任务',done:false}]});
const completed = await library.importNote('已完成正文', {title:'完成笔记'});
await library.update(completed.id, {todos:[{id:'22222222-3333-4444-8555-666666666666',text:'已完成任务',done:true}]});
const wav=Buffer.alloc(44+32000);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(32000,40);
const source=path.join(out,'marked.wav');await writeFile(source,wav);
const marked=await library.importAudio(source,{title:'重点录音',duration:1,marks:[0.5]});
const app=await electron.launch({args:[root],env:{...process.env, BEANPOD_USER_DATA_DIR: path.join(out, `profile-${Date.now()}`),BEANPOD_LIBRARY_DIR:directory}});
const observations=[];
try {
 const page=await app.firstWindow(); await page.waitForFunction(() => window.beanpodUI); await page.evaluate(() => window.beanpodI18n.setLanguage('zh-Hans')); await page.click('#show-library');page.setDefaultTimeout(12000);
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1440,960));
 await page.waitForFunction(()=>document.querySelectorAll('#list button').length===4);
 for(const [filter,expected] of [['starred','星标笔记'],['todos','待办笔记'],['marked','重点录音']]) {
  await page.click(`[data-quick="${filter}"]`);assert.deepEqual(await page.locator('#list strong').allTextContents(),[expected]);
 }
 await page.click('[data-filter="note"]');assert.equal(await page.locator('#list button').count(),0);
 await page.click('[data-filter="audio"]');assert.deepEqual(await page.locator('#list strong').allTextContents(),['重点录音']);
 await page.fill('#search','无匹配');assert.equal(await page.locator('#list button').count(),0);await page.fill('#search','');
 await page.click('[data-filter="all"]');await page.click('[data-quick="all"]');assert.equal(await page.locator('#list button').count(),4);
 observations.push('PASS All/starred/pending-todo/marked filters use actual fields; completed todos excluded; type and search compose with quick filters');
 await page.getByText('重点录音',{exact:true}).click();await page.click('#toggle-star');await page.waitForFunction(()=>document.getElementById('status').textContent==='已添加星标。');
 assert.equal((await library.get(marked.id)).starred,true);await page.reload(); await page.waitForFunction(() => window.beanpodUI); await page.evaluate(() => window.beanpodI18n.setLanguage('zh-Hans')); await page.click('#show-library');await page.click('[data-quick="starred"]');assert.equal(await page.locator('#list button').count(),2);
 await page.getByText('重点录音',{exact:true}).click();await page.waitForFunction(()=>document.getElementById('toggle-star').getAttribute('aria-pressed')==='true');assert.equal(await page.locator('#toggle-star').getAttribute('aria-pressed'),'true');
 await page.screenshot({path:path.join(out,'starred.png'),scale:'css'});
 observations.push('PASS star action persists to library and remains selected after reload');
 await page.fill('#transcript','未保存的音频草稿');await page.click('#toggle-star');assert.equal(await page.locator('#status').innerText(),'请先保存更改，再更新星标。');assert.equal((await library.get(marked.id)).starred,true);assert.equal(await page.inputValue('#transcript'),'未保存的音频草稿');
 await page.click('[data-quick="todos"]');assert.equal(await page.inputValue('#transcript'),'未保存的音频草稿');
 observations.push('PASS star mutation is blocked for dirty draft, and filtering preserves the draft');
 await page.click('#editor button[type=submit]');await page.waitForFunction(()=>document.getElementById('status').textContent==='更改已保存。');
 await page.click('[data-quick="starred"]');await page.click('#toggle-star');await page.waitForFunction(()=>document.getElementById('status').textContent==='已取消星标。');
 assert.equal((await library.get(marked.id)).starred,false);assert.deepEqual(await page.locator('#list strong').allTextContents(),['星标笔记']);assert.equal(await page.inputValue('#transcript'),'未保存的音频草稿');
 observations.push('PASS unstar persists and removes current record from starred list without resetting editor');
 await writeFile(path.join(out,'result.json'),JSON.stringify({invocation:'node Windows/client/filters-smoke.mjs',observations,directory,limitation:'Real Electron on macOS; Windows native rendering unverified.'},null,2));console.log(observations.join('\n'));
}finally{await app.evaluate(({app})=>app.exit());}
