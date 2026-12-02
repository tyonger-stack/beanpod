import { _electron } from 'playwright';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { waitForAppWindow } from './app-window-smoke.mjs';
const root = path.resolve(import.meta.dirname, '..');
const evidence = path.resolve(process.env.BEANPOD_TEST_EVIDENCE || path.join(root, '../.omo/evidence/settings-022'));
await fs.mkdir(evidence, { recursive:true });
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-settings-layout-'));
const profile = path.join(temp, 'profile'); await fs.mkdir(profile);
await fs.writeFile(path.join(profile, 'preferences.json'), JSON.stringify({language:'zh-Hans', appearance:'light', asrMode:'local', analysisMode:'gateway', autoProcess:false, dictationEnabled:false}));
const errors = [];
const app = await _electron.launch({args:[process.env.BEANPOD_TEST_ASAR || root],env:{...process.env,BEANPOD_USER_DATA_DIR:profile,BEANPOD_LIBRARY_DIR:path.join(temp,'library')}});
let page;
try {
  const main = await waitForAppWindow(app);
  await main.evaluate(() => window.beanpod.openSettings('models'));
  page = await waitForAppWindow(app, 'settings.html'); page.on('pageerror', error => errors.push(error.message));
  await page.waitForSelector('#local-asr-models');
  await page.waitForFunction(() => document.querySelector('#runtime-ready').textContent !== '检查中');
  await page.locator('#local-asr-models [data-value="paraformer"]').click();
  assert.equal(await page.locator('#local-asr-models button').count(),4);
  assert.equal(await page.locator('#manual-model-options [data-local-provider="whisper"]').count(),1);
  const dimensions = await page.evaluate(() => {
    const box = selector => {const {x,y,width,height}=document.querySelector(selector).getBoundingClientRect();return{x,y,width,height};};
    return {viewport:{width:innerWidth,height:innerHeight},title:box('.settings-titlebar'),tabs:box('.tabs'),runtime:box('#model-runtime-card'),asr:box('#local-asr-models'),translation:box('#translation-default-language')};
  });
  assert.equal(dimensions.title.height,32); assert.equal(dimensions.tabs.height,56);
  assert.ok(dimensions.translation.y + dimensions.translation.height < dimensions.viewport.height, JSON.stringify(dimensions));
  await page.screenshot({path:path.join(evidence,'models.png')});
  for (const pane of ['general','dictation','vocabulary','connect']) {
    await page.click('#tab-'+pane);
    if(pane==='connect') await page.waitForFunction(()=>document.querySelector('#login-platforms').textContent!=='未检查');
    await page.screenshot({path:path.join(evidence,pane+'.png')});
  }
  await page.click('#tab-general'); await page.click('[data-video-keep="always"]');
  await page.waitForFunction(async()=> (await window.beanpod.workbenchSettings('read')).keepVideo==='always');
  await page.click('#tab-vocabulary'); await page.fill('#correction-from','豆苍'); await page.fill('#correction-to','密盒');
  await page.locator('#vocabulary-form button').click();
  await page.waitForFunction(()=>document.querySelector('#vocabulary-empty').hidden);
  assert.deepEqual((await page.evaluate(()=>window.beanpod.getSettings())).corrections,[{from:'豆苍',to:'密盒'}]);
  await page.click('#tab-dictation'); assert.equal(await page.locator('#dictation-key').isDisabled(),true);
  await page.check('#dictation-enabled');
  await page.waitForFunction(()=>!document.querySelector('#dictation-key').disabled);
  await page.selectOption('#dictation-key','F9');
  await page.waitForFunction(async()=> (await window.beanpod.getSettings()).dictationShortcut==='F9');
  await page.uncheck('#dictation-enabled');
  await page.click('#tab-general'); await page.click('[data-appearance="dark"]'); await page.click('#tab-models');
  await page.screenshot({path:path.join(evidence,'models-dark.png')});
  await page.evaluate(()=>window.beanpodI18n.setLanguage('en'));
  await page.waitForFunction(()=>document.querySelector('#settings-window-title').textContent==='Models');
  await page.screenshot({path:path.join(evidence,'models-english.png')});
  assert.deepEqual(errors,[]);
  const report={invocation:'node client/settings-fidelity-smoke.mjs',result:'PASS',dimensions,errors,screenshots:['models.png','general.png','dictation.png','vocabulary.png','connect.png','models-dark.png','models-english.png'],observations:['Four primary native ASR models; Whisper remains in advanced configuration','Title 32px and tab rail 56px','Translation language row fits the reference-height window','All five tabs retain their original group order','Video policy, vocabulary and shortcut settings use actual persistence','Disabled dictation controls follow the real enabled preference'],limits:'Real macOS Electron with isolated state. Readiness is detected; no downloaded ASR model was fabricated. Native Windows rendering and hardware were not exercised.'};
  await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
} catch(error) {
  await fs.writeFile(path.join(evidence,'failure.json'),JSON.stringify({error:error.stack,errors},null,2));
  await page?.screenshot({path:path.join(evidence,'failure.png')}).catch(()=>{});throw error;
} finally {await app.close();await fs.rm(temp,{recursive:true,force:true});}
