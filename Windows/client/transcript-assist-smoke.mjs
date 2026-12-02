import {_electron} from 'playwright';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {waitForAppWindow} from './app-window-smoke.mjs';
const evidence=path.resolve('../.omo/evidence/transcript-assist-win');
await fs.mkdir(evidence,{recursive:true});
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'beanpod-assist-'));
const profile=path.join(temp,'profile');await fs.mkdir(profile);
await fs.writeFile(path.join(profile,'preferences.json'),JSON.stringify({language:'zh-Hans'}));
const launch=()=>_electron.launch({args:[path.resolve('.')],env:{...process.env,BEANPOD_USER_DATA_DIR:profile,BEANPOD_LIBRARY_DIR:path.join(temp,'library')}});
let app=await launch();
try {
 let main=await waitForAppWindow(app);
 await main.evaluate(()=>window.beanpod.openSettings('models'));
 let page=await waitForAppWindow(app,'settings.html');
 const control=()=>page.locator('[data-preference="transcriptAssist"]');
 await control().waitFor();assert.equal(await control().inputValue(),'off');
 for(const mode of ['local','analysis']){
  await control().selectOption(mode);
  await page.waitForFunction(async mode=>(await window.beanpod.getSettings()).transcriptAssist===mode,mode);
 }
 await page.screenshot({path:path.join(evidence,'settings-zh.png'),fullPage:true});
 await page.evaluate(()=>window.beanpodI18n.setLanguage('en'));
 await page.waitForFunction(()=>document.querySelector('[data-preference="transcriptAssist"] option[value="local"]').textContent==='Local text model only');
 assert.match(await page.locator('#models').innerText(),/never audio/);
 await page.screenshot({path:path.join(evidence,'settings-en.png'),fullPage:true});
 await app.close();app=await launch();main=await waitForAppWindow(app);
 await main.evaluate(()=>window.beanpod.openSettings('models'));page=await waitForAppWindow(app,'settings.html');
 await page.waitForFunction(()=>document.querySelector('[data-preference="transcriptAssist"]').value==='analysis');
 await control().selectOption('local');
 await page.waitForFunction(async()=>(await window.beanpod.getSettings()).transcriptAssist==='local');
 const raw='今天开会';
 assert.equal(await main.evaluate(raw=>window.workbench.invoke('polishDictation',raw),raw),raw);
 await fs.writeFile(path.join(evidence,'ui-result.json'),JSON.stringify({result:'PASS',invocation:'cd Windows && node client/transcript-assist-smoke.mjs',observables:['Default off','Local and analysis persist through settings IPC','Analysis survives restart','Chinese and English privacy copy visible','Real dictation IPC retains raw when local model absent'],limitations:'Electron on macOS. Native Windows and actual model inference not exercised.'},null,2));
}finally{await app.close();await fs.rm(temp,{recursive:true,force:true});}
