import { _electron } from 'playwright';
import {waitForAppWindow} from './app-window-smoke.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createPortProbe } from 'node:net';
import { RecordingLibrary } from '../library/index.mjs';

const root=path.resolve(import.meta.dirname,'..');
const work=await fs.mkdtemp(path.join(os.tmpdir(),'beanpod-workbench-ui-'));
const profile=path.join(work,'profile'),store=new RecordingLibrary(path.join(work,'library'));
const evidence=process.env.EVIDENCE_DIR||path.join(root,'../.omo/evidence/electron-parity');await fs.mkdir(evidence,{recursive:true});
await fs.mkdir(profile);await fs.writeFile(path.join(profile,'preferences.json'),JSON.stringify({language:'zh-Hans',autoProcess:true,appearance:'light'}));
const wav=Buffer.alloc(44+32000);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(32000,40);
for(let i=0;i<16000;i++)wav.writeInt16LE(Math.floor(4000*Math.sin(i/16)),44+2*i);
const source='The equipment budget is five thousand dollars.';
const requests=[];
const server=createServer(async(req,res)=>{
  if(req.url==='/budget.wav'){res.setHeader('content-type','audio/wav');res.end(wav);return;}
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  res.setHeader('content-type','application/json');
  if(req.url==='/v1/audio/transcriptions'){requests.push('transcribe');res.end(JSON.stringify({text:source,segments:[{start:0,end:1,text:source}]}));return;}
  let args;try{args=JSON.parse(Buffer.concat(chunks));}catch{res.writeHead(400);res.end();return;}
  const instruction=args.messages?.[0].content || '';
  let result;if(instruction.includes('逐条翻译')){requests.push('translation');result={lines:['设备预算为五千美元。']};}
  else if(instruction.includes('英语听力')){requests.push('study');result={overall:'B1',words:[{word:'budget',level:'B1',meaning:'预算',example:source}]};}
  else if(instruction.includes('资料编号')){requests.push('ask');result={answer:'The budget is $5000.',citations:[1]};}
  else {requests.push('analysis');result={title:'预算会议',summary:'本期设备预算',sections:[{heading:'决定',items:['五千美元']}],todos:[],tags:['采购'],people:[],scene:'meeting'};}
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const endpoint='http://127.0.0.1:'+server.address().port;
const artifact=process.env.BEANPOD_TEST_ASAR || root;
const app=await _electron.launch({args:[artifact,'--lang=zh-CN','--user-data-dir='+profile],env:{...process.env,BEANPOD_USER_DATA_DIR:profile,BEANPOD_LIBRARY_DIR:store.rootDir}});
const errors=[];
try{
  const page=await waitForAppWindow(app);page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(12000);
  await page.getByRole('button',{name:'跳过引导'}).click();await page.waitForSelector('#overview:not([hidden])');
  await page.evaluate(baseURL=>window.beanpod.configureCloud({baseURL,key:'',transcriptionModel:'asr-test',analysisModel:'analysis-test',timeoutSeconds:10}),endpoint+'/v1');
  await page.click('#import-link');const link=page.locator('.wb-sheet[open]');await link.locator('input[type=url]').fill(endpoint+'/budget.wav');await link.getByRole('button',{name:'导入',exact:true}).click();
  await page.waitForFunction(()=>window.beanpodUI.state.items.some(i=>i.summary==='本期设备预算'));
  const [record]=await store.list();assert.equal(record.transcript,source);assert.equal(record.segments[0].start,0);assert.equal(record.source,endpoint+'/budget.wav');
  if(!await page.locator('#translate-record').isVisible())await page.getByLabel('更多资料操作', {exact:true}).click();
  await page.click('#translate-record');let dialog=page.locator('.wb-sheet[open]');await dialog.getByRole('button',{name:'生成译文'}).click();await dialog.getByText('设备预算为五千美元。',{exact:true}).waitFor();await dialog.getByRole('button',{name:'关闭'}).click();
  if(!await page.locator('#study-record').isVisible())await page.getByLabel('更多资料操作', {exact:true}).click();
  await page.click('#study-record');dialog=page.locator('.wb-sheet[open]');await dialog.getByRole('button',{name:'生成学习笔记'}).click();await dialog.getByText('budget',{exact:true}).waitFor();await dialog.getByRole('button',{name:'关闭'}).click();
  await page.click('#show-knowledge');await page.fill('#knowledge-search','budget');await page.click('#knowledge-ask');await page.getByText('The budget is $5000.',{exact:true}).waitFor();await page.screenshot({path:path.join(evidence,'knowledge.png')});await page.locator('.wb-answer .wb-hit').click();
  assert.equal(await page.locator('#editor').isVisible(),true);assert.equal((await store.get(record.id)).study.words[0].time,0);
  if(!await page.locator('#workbench-options').isVisible())await page.click('#shell-tools summary');
  await page.click('#workbench-options');await page.getByRole('button',{name:'连接 AI 助手…',exact:true}).click();dialog=page.locator('.wb-sheet[open]').last();
  const probe=createPortProbe();
  await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(8791,'127.0.0.1',resolve);});
  await new Promise(resolve=>probe.close(resolve));
  await dialog.locator('input[type=checkbox]').check();await page.waitForFunction(()=>document.querySelectorAll('.wb-sheet[open] .wb-status')[1]?.textContent.includes('8791'));
  const mcp=await fetch('http://127.0.0.1:8791/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_recording',arguments:{id:record.id,transcript:true}}})}).then(response=>response.json());
  assert.equal(mcp.result?.isError,undefined);assert.equal(JSON.parse(mcp.result.content[0].text).id,record.id);
  await dialog.getByRole('button',{name:'测试',exact:true}).click();await dialog.getByText('6 个工具可用',{exact:true}).waitFor();await dialog.locator('input[type=checkbox]').uncheck();
  const report={artifact,mcpPortWasFree:true,isolatedProfile:profile,isolatedLibrary:store.rootDir,requests,segmented:true,translation:true,study:true,knowledgeCitation:true,localMCP:true,errors};
  assert.deepEqual(errors,[]);await fs.writeFile(path.join(evidence,process.env.BEANPOD_TEST_ASAR?'packaged-ui.json':'source-ui.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await app.close();server.closeAllConnections();server.close();await fs.rm(work,{recursive:true,force:true});}
