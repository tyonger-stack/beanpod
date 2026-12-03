import { _electron } from 'playwright';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { waitForAppWindow } from './app-window-smoke.mjs';
const root = path.resolve(import.meta.dirname, '..');
const evidence = path.resolve(process.env.BEANPOD_TEST_EVIDENCE || path.resolve(root, '../.omo/evidence/model-download-ui'));
await fs.mkdir(evidence, {recursive:true});
const temp = await fs.mkdtemp(path.join(os.tmpdir(),'beanpod-download-ui-'));
const profile = path.join(temp,'profile'); await fs.mkdir(profile);
await fs.writeFile(path.join(profile,'preferences.json'),JSON.stringify({language:'zh-Hans',appearance:'light',autoProcess:false,asrMode:'local',analysisMode:'local'}));
let app, settings; const errors=[];
try {
 app = await _electron.launch({args:[process.env.BEANPOD_TEST_ASAR || root],env:{...process.env,BEANPOD_USER_DATA_DIR:profile,BEANPOD_LIBRARY_DIR:path.join(temp,'library')}});
 const main=await waitForAppWindow(app);
 await main.evaluate(()=>window.beanpod.openSettings('models'));
 settings=await waitForAppWindow(app,'settings.html');settings.setDefaultTimeout(15000);settings.on('pageerror',error=>errors.push(error.message));
 await settings.locator('#local-analysis-models').waitFor();
 await settings.locator('#local-analysis-models [data-value="llama"]').click();
 if(process.env.BEANPOD_TEST_BASELINE==='1') {
  const baseline = {analysisDownloadCount:await settings.locator('#local-analysis-download').count(),asrDownloadVisible:await settings.locator('#local-asr-download').isVisible(),analysisStatus:await settings.locator('#local-analysis-model-status').textContent()};
  assert.equal(baseline.analysisDownloadCount,0);assert.equal(baseline.asrDownloadVisible,false);
  await settings.screenshot({path:path.join(evidence,'baseline-missing-direct-download.png')});
  await fs.writeFile(path.join(evidence,'baseline.json'),JSON.stringify({invocation:'BEANPOD_TEST_BASELINE=1 node Windows/client/model-download-smoke.mjs',passed:true,...baseline},null,2));
 } else {
  const managed = await settings.evaluate(async () => window.beanpod.platform === 'win32' && (await window.beanpod.getSettings()).downloadableModels.some(model => model.id === 'qwen3-asr-dflash-1.7B'));
  await app.evaluate(({ipcMain, BrowserWindow}) => {
    const fixture = globalThis.modelDownloadFixture = { requests:[], cancels:0, installed:[], models:{}, statuses:{}, state:{id:null,phase:'idle',received:0,total:0,error:''}, pending:null };
    const active = () => ['preparing','downloading','verifying','cancelling'].includes(fixture.state.phase);
    const emit = () => { for(const window of BrowserWindow.getAllWindows()) if(window.webContents.getURL().includes('settings.html')) window.webContents.send('models:downloadProgress',{...fixture.state}); };
    fixture.progress = (phase, received=0) => {fixture.state={...fixture.state,phase,received};emit();};
    fixture.finish = outcome => {
      const pending=fixture.pending; if(!pending)throw new Error('No pending fixture download'); fixture.pending=null;
      if(outcome==='complete') {fixture.installed.push(fixture.state.id);fixture.state={...fixture.state,phase:'complete',received:fixture.state.total,error:''};emit();pending.resolve(true);}
      else {fixture.state={...fixture.state,phase:outcome,error:outcome==='failed'?'受控下载失败':'下载已取消'};emit();pending.reject(new Error(fixture.state.error));}
    };
    for(const [channel, decorate] of [
      ['settings:read', value=>({...value,models:{...value.models,...fixture.models},modelDownloadActive:active(),modelDownloadState:{...fixture.state}})],
      ['models:runtime', value=>({...value,...(value.qwenASR ? {qwenASR:{...value.qwenASR,tiers:Object.fromEntries(Object.entries(value.qwenASR.tiers).map(([tier, state])=>[tier,fixture.installed.includes(state.id)?{...state,targetReady:true,draftReady:true,pairReady:true}:state]))}} : {}),modelStatus:{...value.modelStatus,...Object.fromEntries(fixture.installed.map(id=>[id,{filesAvailable:true,configured:true}])),...fixture.statuses}})],
    ]) {
      const original=ipcMain._invokeHandlers.get(channel); if(!original)throw new Error('Missing production IPC '+channel);
      ipcMain.removeHandler(channel);ipcMain.handle(channel,async(event,...args)=>decorate(await original(event,...args)));
    }
    ipcMain.removeHandler('models:download');ipcMain.handle('models:download',(_event,id)=>{
      if(fixture.pending)throw new Error('Concurrent fixture download');
      fixture.requests.push(id);fixture.state={id,phase:'preparing',received:0,total:1048576,error:''};emit();
      return new Promise((resolve,reject)=>{fixture.pending={resolve,reject};});
    });
    ipcMain.removeHandler('models:cancelDownload');ipcMain.handle('models:cancelDownload',()=>{fixture.cancels++;fixture.finish('cancelled');return true;});
  });
  await settings.reload();await settings.locator('#local-analysis-download').waitFor();
  const cases=[['analysis','llama','qwen3-4b'],['analysis','gemma-text','gemma4-text'],['asr','qwen-asr',managed ? 'qwen3-asr-dflash-0.6B' : 'qwen3-asr'],['asr','gemma-asr','gemma4-asr'],['asr','paraformer','paraformer'],['asr','funasr-nano','funasr-nano']];
  const scenarios=[];
  for(const [kind, candidate, id] of cases) {
    await settings.locator(`#local-${kind}-models [data-value="${candidate}"]`).click();
    const managedQwen = managed && candidate === 'qwen-asr';
    if (managedQwen) await settings.selectOption('#qwen-asr-tier', '0.6B');
    const download=()=>settings.locator(managedQwen ? '#qwen-model-download' : `#local-${kind}-download`);
    const cancel=()=>settings.locator(managedQwen ? '#qwen-model-cancel' : `#local-${kind}-download-cancel`);
    const status=()=>settings.locator(managedQwen ? '#qwen-model-note' : `#local-${kind}-download-status`);
    assert.equal(await settings.locator(`#local-${kind}-management`).getAttribute('open'),null);
    assert.equal(await download().isVisible(),true);assert.equal(await download().isEnabled(),true);
    if (!managedQwen) assert.equal(await download().getAttribute('data-model-id'),id);
    await download().click();
    await settings.waitForFunction(expected=>window.beanpod.getSettings().then(s=>s.modelDownloadState?.id===expected&&s.modelDownloadActive),id);
    assert.equal(await download().isEnabled(),false);assert.equal(await cancel().isVisible(),true);
    await app.evaluate(()=>globalThis.modelDownloadFixture.progress('downloading',524288));
    await status().filter({hasText:/50|0.5|0\.50|MB/}).waitFor();
    if(id==='qwen3-4b') {
      await settings.locator('#local-analysis-models [data-value="gemma-text"]').click();
      assert.equal(await settings.locator('#local-analysis-download').isEnabled(),false);
      assert.equal(await app.evaluate(()=>globalThis.modelDownloadFixture.requests.at(-1)),'qwen3-4b');
      await settings.locator('#local-analysis-models [data-value="llama"]').click();
      await settings.screenshot({path:path.join(evidence,'qwen-downloading.png')});
      await settings.close();await main.evaluate(()=>window.beanpod.openSettings('models'));
      settings=await waitForAppWindow(app,'settings.html');settings.setDefaultTimeout(15000);settings.on('pageerror',e=>errors.push(e.message));
      await cancel().waitFor();assert.equal(await download().isEnabled(),false);
      await settings.screenshot({path:path.join(evidence,'active-after-reopen.png')});
      scenarios.push('active download survives settings close/reopen');
    }
    await app.evaluate(()=>globalThis.modelDownloadFixture.finish('failed'));
    await status().filter({hasText:'受控下载失败'}).waitFor();
    if (!managedQwen) await download().filter({hasText:/重试|Retry/}).waitFor();assert.equal(await download().isEnabled(),true);
    if(id==='qwen3-4b')await settings.screenshot({path:path.join(evidence,'failed-retry.png')});
    await download().click();await cancel().waitFor();await cancel().click();
    await status().filter({hasText:/取消|cancel/i}).waitFor();assert.equal(await download().isEnabled(),true);
    if(id==='qwen3-4b')await settings.screenshot({path:path.join(evidence,'cancelled-retry.png')});
    await download().click();await cancel().waitFor();
    await app.evaluate(()=>globalThis.modelDownloadFixture.progress('verifying',1048576));
    assert.equal(await download().isEnabled(),false);
    await status().filter({hasText:/校验|verify/i}).waitFor();
    await app.evaluate(()=>globalThis.modelDownloadFixture.finish('complete'));
    if (managedQwen) await settings.locator('#qwen-matched-draft-status').filter({hasText:'已下载'}).waitFor();
    else await settings.locator(`#local-${kind}-model-status`).filter({hasText:'已下载，尚未启用'}).waitFor();
    assert.equal(await download().isVisible(),false);
    scenarios.push({candidate,id,directEntry:true,failedRetry:true,cancelRetry:true,verifyingAt100Percent:true,installed:true});
  }
  for(const [name,catalogConfigured,slotAvailable,expectedVisible] of [
    ['official missing files',true,false,true],
    ['manual missing files',false,false,true],
    ['valid manual model',false,true,false],
  ]) {
    await app.evaluate(({},{catalogConfigured,slotAvailable})=>{
      const fixture=globalThis.modelDownloadFixture;
      fixture.models={analysisLocal:{provider:'llama',modelPath:'/fixture/model.gguf',executable:'/fixture/llama-completion'}};
      fixture.statuses={'qwen3-4b':{configured:catalogConfigured,filesAvailable:false},analysisLocal:{configured:true,filesAvailable:slotAvailable}};
    },{catalogConfigured,slotAvailable});
    await settings.reload();await settings.locator('#local-analysis-models').waitFor();
    await settings.locator('#local-analysis-models [data-value="llama"]').click();
    await settings.waitForFunction(expected=>{
      const button=document.getElementById('local-analysis-download');return button&&(!button.hidden)===expected;
    },expectedVisible);
    assert.equal(await settings.locator('#local-analysis-download').isVisible(),expectedVisible);
    scenarios.push({name,downloadVisible:expectedVisible});
  }
  await app.evaluate(()=>{globalThis.modelDownloadFixture.models={};globalThis.modelDownloadFixture.statuses={};});
  await settings.reload();await settings.locator('#local-analysis-models').waitFor();
  await settings.locator('#local-analysis-model-status').filter({hasText:'已下载，尚未启用'}).waitFor();
  const layouts=[];
  for(const width of [520,640]) {
    await app.evaluate(({BrowserWindow},width)=>{const window=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('settings.html'));window.setMinimumSize(400,400);window.setSize(width,900);},width);
    for(const language of ['zh-Hans','en']) {
      await settings.evaluate(language=>window.beanpodI18n.setLanguage(language),language);
      await settings.waitForFunction(()=>['已就绪','需要配置','Ready','Setup required'].includes(document.getElementById('runtime-ready').textContent));
      await settings.locator('#local-analysis-models').scrollIntoViewIfNeeded();
      const layout=await settings.evaluate(()=>['local-analysis-models','local-asr-models'].map(id=>{
        const group=document.getElementById(id),rect=group.getBoundingClientRect();
        return {id,width:innerWidth,left:rect.left,right:rect.right,scrollWidth:group.scrollWidth,clientWidth:group.clientWidth,buttons:[...group.querySelectorAll('button')].map(button=>({text:button.textContent,width:button.clientWidth,scrollWidth:button.scrollWidth,left:button.getBoundingClientRect().left,right:button.getBoundingClientRect().right}))};
      }));
      for(const group of layout){assert.ok(group.left>=0&&group.right<=group.width);assert.ok(group.scrollWidth<=group.clientWidth+1);for(const button of group.buttons){assert.ok(button.scrollWidth<=button.width+1,JSON.stringify({language,...button}));assert.ok(button.left>=group.left-1&&button.right<=group.right+1);}}
      await settings.screenshot({path:path.join(evidence,`models-${width}-${language}.png`)});
      layouts.push({width,language,groups:layout});
    }
  }
  scenarios.push({name:'Chinese and English model groups fit 520 and 640 CSS pixel windows',layouts});
  const fixture=await app.evaluate(()=>({requests:globalThis.modelDownloadFixture.requests,cancels:globalThis.modelDownloadFixture.cancels,installed:globalThis.modelDownloadFixture.installed}));
  assert.deepEqual(fixture.requests,cases.flatMap(([, ,id])=>[id,id,id]));assert.equal(fixture.cancels,6);
  assert.deepEqual(errors,[]);
  await settings.screenshot({path:path.join(evidence,'installed-models.png')});
  await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify({invocation:'node Windows/client/model-download-smoke.mjs',passed:true,scenarios,...fixture,errors,boundary:'Real Electron settings DOM, production preload and IPC transport. Download/cancel main-process handlers are controlled fixtures; production settings/runtime inspection responses are decorated with replay state. No large model data, network download, checksum verification or actual model activation is claimed.'},null,2));
  console.log('PASS: six direct model download entries, IDs, progress, retry, cancellation, verification gating, installed state and reopen.');
 }
} catch(error) {
 await fs.writeFile(path.join(evidence,'failure.log'),error.stack || String(error));
 if(settings&&!settings.isClosed())await settings.screenshot({path:path.join(evidence,'failure.png'),timeout:5000}).catch(()=>{});
 throw error;
} finally {await app?.close();await fs.rm(temp,{recursive:true,force:true});}
