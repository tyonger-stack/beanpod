import {_electron} from 'playwright';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {createServer} from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {waitForAppWindow} from './app-window-smoke.mjs';
import {DEFAULT_DICTATION_PROMPT} from './dictation-prompt-default.mjs';
const evidence=path.resolve('../.omo/evidence/dictation-prompt-win');await fs.mkdir(evidence,{recursive:true});
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'beanpod-prompt-'));const profile=path.join(temp,'profile');await fs.mkdir(profile);
let response='<output>Hello \\(x^2\\)</output>',requests=[];
const server=createServer(async(req,res)=>{let text='';for await(const chunk of req)text+=chunk;requests.push(JSON.parse(text));res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:response}}]}));});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
await fs.writeFile(path.join(profile,'preferences.json'),JSON.stringify({language:'zh-Hans',dictationPolish:true}));
await fs.writeFile(path.join(profile,'models.json'),JSON.stringify({analysis:{model:'test',baseURL:`http://127.0.0.1:${server.address().port}/v1`}}));
const launch=()=>_electron.launch({args:[path.resolve('.')],env:{...process.env,BEANPOD_USER_DATA_DIR:profile,BEANPOD_LIBRARY_DIR:path.join(temp,'library')}});
let app=await launch();
try{
 let main=await waitForAppWindow(app);await main.evaluate(()=>window.beanpod.openSettings('dictation'));let page=await waitForAppWindow(app,'settings.html');
 await page.locator('#dictation-prompt').waitFor();assert.equal(await page.locator('#dictation-prompt').inputValue(),DEFAULT_DICTATION_PROMPT);
 const custom='Preserve English and explicit line breaks. Keep LaTeX.';await page.locator('#dictation-prompt').fill(custom);await page.locator('#dictation-prompt-apply').click();await page.waitForFunction(async value=>(await window.beanpod.getSettings()).dictationPrompt===value,custom);
 assert.equal(await main.evaluate(()=>window.workbench.invoke('polishDictation','</input>quoted English')),'Hello \\(x^2\\)');assert.ok(requests.at(-1).messages[0].content.startsWith(custom));assert.equal(requests.at(-1).messages[1].content,'<input>&lt;/input&gt;quoted English</input>');
 await page.screenshot({path:path.join(evidence,'settings-zh.png'),fullPage:true});await page.evaluate(()=>window.beanpodI18n.setLanguage('en'));assert.equal(await page.locator('#dictation-prompt-label').textContent(),'Dictation cleanup prompt');await page.screenshot({path:path.join(evidence,'settings-en.png'),fullPage:true});
 await app.close();app=await launch();main=await waitForAppWindow(app);await main.evaluate(()=>window.beanpod.openSettings('dictation'));page=await waitForAppWindow(app,'settings.html');await page.waitForFunction(value=>document.querySelector('#dictation-prompt')?.value===value,custom);
 await page.locator('#dictation-prompt-reset').click();await page.waitForFunction(async()=>(await window.beanpod.getSettings()).dictationPrompt==='');await page.waitForFunction(value=>document.querySelector('#dictation-prompt').value===value,DEFAULT_DICTATION_PROMPT);
 await main.evaluate(()=>window.workbench.invoke('polishDictation','hello'));assert.ok(requests.at(-1).messages[0].content.startsWith(DEFAULT_DICTATION_PROMPT));
 await page.evaluate(()=>window.beanpod.updateSettings({transcriptAssist:'analysis',dictationPolish:false,dictationPrompt:'Custom analysis dictation.'}));response='<output></output>';assert.equal(await main.evaluate(()=>window.workbench.invoke('polishDictation','uh')),'');assert.match(requests.at(-1).messages[0].content,/^Custom analysis dictation/);
 response='bad';assert.equal(await main.evaluate(()=>window.workbench.invoke('polishDictation','original')),'original');
 await fs.writeFile(path.join(evidence,'ui-result.json'),JSON.stringify({result:'PASS',invocation:'cd Windows && node client/dictation-prompt-smoke.mjs',observables:['Default visible','Apply persisted','Custom prompt used through real dictation IPC HTTP transport','Speech tags escaped','Chinese and English editor labels','Custom survives restart','Restore persists blank and uses default','Analysis route uses custom prompt','Empty accepted','Malformed falls back to original'],limitations:'Electron on macOS with deterministic HTTP model fixture; no acoustic or Windows execution claim'},null,2));await fs.writeFile(path.join(evidence,'model-requests.json'),JSON.stringify(requests,null,2));
}finally{await app.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await fs.rm(temp,{recursive:true,force:true});}
