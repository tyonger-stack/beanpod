import { _electron } from 'playwright';
import { waitForAppWindow } from './app-window-smoke.mjs';
import { RecordingLibrary } from '../library/index.mjs';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const root = path.resolve(import.meta.dirname, '..');
const evidence = process.env.EVIDENCE_DIR || path.resolve(root, '../.omo/evidence/dashboard-stats');
await fs.mkdir(evidence, {recursive:true});
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-stats-'));
const profile = path.join(work, 'profile'); await fs.mkdir(profile);
await fs.writeFile(path.join(profile, 'preferences.json'), JSON.stringify({language:'zh-Hans', appearance:'light', autoProcess:false}));
const store = new RecordingLibrary(path.join(work,'library'));
for (const [scene, duration] of [['call',120],['call',60],['meeting',240],['interview',11940],['memo',30]]) {
 const record = await store.importNote('用于统计验证的文字稿', { title:`统计${scene}`, duration });
 await store.update(record.id, {summary:'已完成', scene, tags:['#共同话题','共同话题',...Array.from({length:28},(_,i)=>`话题${String(i).padStart(2,'0')}`)]});
}
let app; const errors=[];
const launch = async library => {
 app = await _electron.launch({args:[process.env.BEANPOD_TEST_ASAR || root],env:{...process.env,BEANPOD_USER_DATA_DIR:profile,BEANPOD_LIBRARY_DIR:library}});
 const page = await waitForAppWindow(app); page.on('pageerror',e=>{errors.push(e.message);console.error(e.stack);});page.on('console',m=>{if(m.type()==='error')console.error(m.text());}); page.setDefaultTimeout(15000);
 try { await page.waitForFunction(()=>window.beanpodUI && document.querySelector('.native-stats')); } catch(error) { console.error(JSON.stringify(await page.evaluate(()=>({ui:!!window.beanpodUI, startup:document.documentElement.dataset.startup, error:document.getElementById('startup-error')?.textContent, stats:!!document.getElementById('overview-trend'), scripts:[...document.scripts].map(s=>s.src)})))); throw error; }
 return page;
};
try {
 let page = await launch(store.rootDir);
 await page.locator('.native-stats>summary').click();
 await page.locator('#overview-trend svg').waitFor();
 assert.equal(await page.locator('#overview-trend rect').count(),14);
 assert.equal(await page.locator('#overview-topics .stats-topic').count(),24);
 assert.match(await page.locator('.native-stats>summary').innerText(),/5 条录音 · 3.4 小时 · 近 7 天 5 条/);
 assert.equal(await page.locator('.stats-scene').first().getAttribute('data-scene'),'call');
 assert.match(await page.locator('.stats-scene[data-scene=interview]').innerText(),/1 条 · 3 小时 19 分/);
 assert.match(await page.locator('.stats-topic').first().innerText(),/共同话题  5/);
 const cards=await page.locator('.dashboard-stats-grid>.stats-card').evaluateAll(nodes=>nodes.map(node=>({x:node.getBoundingClientRect().x,y:node.getBoundingClientRect().y,width:node.getBoundingClientRect().width})));
 assert.equal(cards[0].y,cards[1].y); assert.ok(cards[1].x>cards[0].x);
 await page.locator('.native-stats').scrollIntoViewIfNeeded();
 await page.screenshot({path:path.join(evidence,'stats-light.png')});
 await page.locator('.native-stats').screenshot({path:path.join(evidence,'stats-light-detail.png')});
 await page.locator('.stats-scene[data-scene=call]').click();
 assert.equal(await page.locator('#filter-scene').inputValue(),'call');
 assert.equal(await page.locator('.workspace').isVisible(),true);
 const project = await page.evaluate(() => window.beanpod.createProject('场景跳转验收项目'));
 await page.evaluate(() => window.beanpodUI.refresh());
 for (const route of ['materials', 'project', 'tag']) {
  if (route === 'materials') await page.click('#show-materials');
  else if (route === 'project') await page.locator('#project-list button').filter({hasText:'场景跳转验收项目'}).click();
  else await page.locator('#tag-list button').filter({hasText:'共同话题'}).click();
  assert.equal(await page.evaluate(() => window.beanpodUI.state.route.kind), route);
  await page.evaluate(() => {
    document.querySelector('[data-quick="starred"]').click();
    document.querySelector('[data-filter="audio"]').click();
    document.getElementById('search').value = '不匹配的旧搜索';
    document.getElementById('filter-days').value = '7';
    document.getElementById('filter-processing').value = 'pending';
    document.getElementById('list-sort').value = 'title';
    window.beanpodUI.drawList();
  });
  await page.click('#show-overview');
  await page.locator('.stats-scene[data-scene=call]').click();
  const result = await page.evaluate(() => ({
    route:window.beanpodUI.state.route, quick:window.beanpodUI.state.quick, filter:window.beanpodUI.state.filter,
    ids:window.beanpodUI.state.visibleIDs,
    values:Object.fromEntries(['search','filter-origin','filter-material-platform','filter-days','filter-processing','filter-scene','list-sort'].map(id=>[id,document.getElementById(id).value])),
    selectedQuick:document.querySelector('[data-quick="all"]').getAttribute('aria-pressed'),
    selectedType:document.querySelector('[data-filter="all"]').getAttribute('aria-pressed'),
  }));
  assert.deepEqual(result.route,{kind:'all'}); assert.equal(result.quick,'all'); assert.equal(result.filter,'all');
  assert.equal(result.ids.length,2); assert.equal(result.selectedQuick,'true'); assert.equal(result.selectedType,'true');
  assert.deepEqual(result.values,{search:'','filter-origin':'','filter-material-platform':'','filter-days':'','filter-processing':'','filter-scene':'call','list-sort':'newest'});
 }
 await page.screenshot({path:path.join(evidence,'scene-route-reset.png')});
 await page.click('#show-overview');
 await page.reload(); await page.locator('#overview-trend svg').waitFor();
 assert.equal(await page.locator('.native-stats').getAttribute('open'),'');
 await page.emulateMedia({colorScheme:'dark'});
 await page.waitForFunction(()=>matchMedia('(prefers-color-scheme: dark)').matches);
 await page.locator('.native-stats').scrollIntoViewIfNeeded();
 await page.screenshot({path:path.join(evidence,'stats-dark.png')});
 await page.locator('.native-stats').screenshot({path:path.join(evidence,'stats-dark-detail.png')});
 await app.close(); app=null;
 page=await launch(path.join(work,'empty-library'));
 assert.equal(await page.locator('.native-stats').isVisible(),false);
 assert.equal(await page.locator('#overview-trend').textContent(),'有了录音之后，这里会显示每天录了多久。');
 assert.equal(await page.locator('#overview-scenes').textContent(),'录音整理之后会自动归类到会议、访谈、销售等场景。');
 assert.equal(await page.locator('.stats-topics-card').isVisible(),false);
 await page.screenshot({path:path.join(evidence,'stats-empty.png')});
 assert.deepEqual(errors,[]);
 await fs.writeFile(path.join(evidence,'ui.json'),JSON.stringify({invocation:'node Windows/client/dashboard-stats-smoke.mjs',surface:'real Electron isolated library',passed:true,scenarios:['two aligned chart cards','14 local-day bars','scene count sorting and total duration','24 deduplicated topics','scene click navigates filter','materials project and tag routes reset to all recordings and clear stale filters','expanded preference survives reload','dark appearance','empty statistics hidden with empty copy'],cards,errors},null,2));
} catch(error) {
 await fs.writeFile(path.join(evidence,'failure.txt'),error.stack); const page=app?.windows().find(p=>p.url().includes('index.html')); await page?.screenshot({path:path.join(evidence,'failure.png'),timeout:5000}).catch(()=>{}); throw error;
} finally {await app?.close();await fs.rm(work,{recursive:true,force:true});}
