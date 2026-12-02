import {_electron} from 'playwright';
import {waitForAppWindow} from './app-window-smoke.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
const root=path.resolve(import.meta.dirname,'..');
const output=process.env.EVIDENCE_DIR || path.resolve(root,'../.omo/evidence/layout-022/electron');
const tmp=await mkdtemp(path.join(os.tmpdir(),'beanpod-shell-'));
const profile=path.join(tmp,'profile'), library=path.join(tmp,'library');
await Promise.all([mkdir(profile),mkdir(library),mkdir(output,{recursive:true})]);
await writeFile(path.join(profile,'preferences.json'),JSON.stringify({language:'zh-Hans',appearance:'light',autoProcess:false}));
await writeFile(path.join(profile,'workbench.json'),JSON.stringify({welcome:true}));
const app=await _electron.launch({args:[process.env.BEANPOD_TEST_ASAR||root],env:{...process.env,BEANPOD_USER_DATA_DIR:profile,BEANPOD_LIBRARY_DIR:library}});
const page=await waitForAppWindow(app),errors=[];
page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(10000);
const snapshot=async name=>page.screenshot({path:path.join(output,name+'.png')});
try{
  await page.waitForSelector('#dashboard-link');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('index.html')).setBounds({width:1180,height:760}));
  await page.locator('.native-pending button').waitFor();
  await snapshot('overview');
  const geom=await page.evaluate(()=>Object.fromEntries(['.sidebar','.brand','#record','.utility-bar','.overview-hero','.overview-columns','.native-link-card'].map(s=>[s,document.querySelector(s).getBoundingClientRect().toJSON()])));
  assert.equal(geom['.sidebar'].width,220);assert.equal(geom['.utility-bar'].height,52);
  assert.ok(geom['.overview-columns'].top<geom['.native-link-card'].top);
  const search = page.locator('#sidebar-knowledge-search');
  const isWindows = await page.evaluate(() => window.beanpod.platform === 'win32');
  if (isWindows) {
    const bounds = await search.boundingBox();
    const caption = await page.evaluate(() => {
      const overlay = navigator.windowControlsOverlay;
      return { visible: overlay.visible, area: overlay.getTitlebarAreaRect().toJSON(), width: innerWidth };
    });
    assert.ok(caption.visible && caption.area.width < caption.width);
    assert.ok(bounds && bounds.x + bounds.width <= caption.area.right && bounds.y + bounds.height <= caption.area.bottom);
    await search.click();
    await page.waitForFunction(() => document.activeElement.id === 'knowledge-search');
    await page.click('#show-overview');
  }
  await page.click('#sidebar-collapse');
  if (isWindows) {
    const reopen = page.locator('.sidebar-reopen');
    await reopen.focus();
    await page.keyboard.press('Tab');
    assert.equal(await search.evaluate(node => node === document.activeElement), true);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement.id === 'knowledge-search');
    assert.equal(await page.locator('.sidebar').isVisible(), false);
  }
  await page.click('.sidebar-reopen');await page.locator('#record').waitFor();
  await page.click('#show-device');await page.locator('#native-device-page:not([hidden])').waitFor();await page.locator('#device-connect').waitFor();await snapshot('device');
  await page.click('#show-library');await page.locator('.workspace:visible').waitFor();assert.equal(await page.locator('#native-device-page').isVisible(),false);await snapshot('library');
  await page.click('#show-knowledge');await page.locator('#knowledge-page:visible').waitFor();await snapshot('knowledge');
  await page.click('#show-dictation');await page.locator('#dictation-history-page:visible').waitFor();await snapshot('dictation');
  await page.click('#show-overview');await page.fill('#dashboard-link','invalid');assert.equal(await page.locator('.native-link-card form button').isDisabled(),true);
  assert.deepEqual(errors,[]);await writeFile(path.join(output,'result.json'),JSON.stringify({passed:true,artifact:process.env.BEANPOD_TEST_ASAR||root,geom,errors},null,2));
}catch(error){await snapshot('failure');console.error(await page.locator('#status').textContent(),errors);throw error;}
finally{await app.close();await rm(tmp,{recursive:true,force:true});}
