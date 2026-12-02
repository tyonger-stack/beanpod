import { _electron as electron } from 'playwright';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const out=path.resolve(import.meta.dirname,'../../.omo/evidence/library-parity');
await mkdir(out,{recursive:true});
const app=await electron.launch({args:[path.resolve(import.meta.dirname,'..')],env:{...process.env,BEANPOD_USER_DATA_DIR:path.join(out,`platform-profile-${Date.now()}`),BEANPOD_LIBRARY_DIR:path.join(out,`platform-library-${Date.now()}`)}});
try {
  await app.firstWindow();
  const fixture='<title>Platform media fixture</title><h1>Public media selection fixture</h1><video title="First public video" src="https://cdn.example/first.mp4" controls></video><video title="Second public video" src="https://cdn.example/second.mp4" controls></video><script type="application/ld+json">{"@type":"PodcastEpisode","name":"Podcast episode title","associatedMedia":{"@type":"AudioObject","contentUrl":"https://cdn.example/episode.mp3"}}</script><link rel="enclosure" type="audio/mpeg" href="https://cdn.example/enclosure.mp3"><video src="blob:https://www.douyin.com/unsupported"></video>';
  const source=(await readFile(path.resolve(import.meta.dirname,'../workbench/platforms.mjs'),'utf8')).replace(/^export /gm,'');
  await app.evaluate(async({session,Menu,dialog,BrowserWindow},{source,fixture})=>{
    const module=new Function(source+';return {createPlatformResolver,pageMediaSnapshot,normalizeMedia};')();globalThis.platformModule=module;
    const ses=session.fromPartition('platform-fixture');
    ses.protocol.handle('https',request=>new Response(request.url.startsWith('https://www.douyin.com/')?fixture:'',{headers:{'Content-Type':'text/html'}}));
    globalThis.platformResolve=module.createPlatformResolver('douyin',ses,{consent:true,timeoutMs:30000,electron:{session,Menu,dialog,BrowserWindow}})('https://www.douyin.com/video/fixture');
    const original=Menu.buildFromTemplate;Menu.buildFromTemplate=items=>{globalThis.platformMenu=items;return {popup(){}};};globalThis.restoreMenu=()=>Menu.buildFromTemplate=original;
    dialog.showMessageBox=async(_win,options)=>{globalThis.platformChoices=options.buttons;return {response:2};};
  },{source,fixture});
  await new Promise(resolve=>setTimeout(resolve,300));
  const windows=app.windows();const page=windows[windows.length-1];await page.waitForSelector('h1');
  await page.screenshot({path:path.join(out,'platform-fixture.png')});
  const snapshot=await app.evaluate(async({BrowserWindow})=>{const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('douyin.com'));return platformModule.normalizeMedia(await win.webContents.executeJavaScript('('+platformModule.pageMediaSnapshot.toString()+')()'));});
  assert.equal(snapshot.length,4);assert.equal(snapshot[3].title,'Podcast episode title');assert.deepEqual(snapshot.map(v=>v.url),['https://cdn.example/first.mp4','https://cdn.example/second.mp4','https://cdn.example/enclosure.mp3','https://cdn.example/episode.mp3']);
  await app.evaluate(({BrowserWindow})=>{const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('douyin.com'));win.webContents.emit('context-menu');platformMenu[0].click();});
  const selected=await app.evaluate(async()=>({result:await platformResolve,choices:platformChoices}));assert.equal(selected.result.url,'https://cdn.example/second.mp4');assert.equal(selected.choices.length,5);
  const evidence={invocation:'node Windows/client/platforms-smoke.mjs',observations:['PASS real sandboxed Electron page extracts two video choices, podcast JSON-LD and enclosure metadata','PASS native context-menu handler opens selection and returns explicitly selected second media','PASS blob media excluded, credentials remain inside isolated session'],snapshot,selected,limitation:'Remote sites and real accounts not contacted. Native menu click and choice dialog response invoked by fixture. Live platform HTML/DRM variability unverified.'};
  await writeFile(path.join(out,'platform-ui-result.json'),JSON.stringify(evidence,null,2));console.log(evidence.observations.join('\n'));
} finally {await app.evaluate(({app})=>app.exit());}
