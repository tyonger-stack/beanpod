import { createServer } from 'node:http';
import { encodeWav } from './pcm-recorder.mjs';
import { processVoxtFile, VoxtStream } from './voxt-dsp.mjs';
import { _electron as electron } from 'playwright';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const out=path.resolve(process.env.EVIDENCE_DIR || path.join(root,'../.omo/evidence/voxt-windows'));await mkdir(out,{recursive:true});
const profile=path.join(out,`profile-${Date.now()}`);
const submitted=[];
const server=createServer(async(req,res)=>{
 try { const parts=[];for await(const part of req)parts.push(part);
 const form=await new Request('http://localhost',{method:'POST',headers:req.headers,body:Buffer.concat(parts)}).formData();
 submitted.push(Buffer.from(await form.get('file').arrayBuffer()));res.setHeader('content-type','application/json');res.end(JSON.stringify({text:'captured',segments:[{start:0,end:1,text:'captured'}]}));
 }catch(error){res.statusCode=500;res.end(error.message);}
});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const app=await electron.launch({...(process.env.BEANPOD_TEST_EXECUTABLE ? {executablePath:process.env.BEANPOD_TEST_EXECUTABLE} : {}),args:[...(process.env.BEANPOD_TEST_EXECUTABLE ? [] : [root]),'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],env:{...process.env,BEANPOD_USER_DATA_DIR:profile,BEANPOD_LIBRARY_DIR:path.join(profile,'library')}});
try {
 const packaged=await app.evaluate(({app})=>app.isPackaged);
 if(process.env.BEANPOD_TEST_EXECUTABLE)assert.equal(packaged,true);
 const page=await app.firstWindow();await page.waitForFunction(()=>!!window.beanpod);
 await page.evaluate(()=>window.beanpod.openSettings('general'));
 let settings;for(let i=0;i<100;i++){settings=app.windows().find(p=>p.url().includes('settings.html'));if(settings)break;await new Promise(resolve=>setTimeout(resolve,50));}assert.ok(settings);
 await settings.waitForFunction(()=>!!document.querySelector('#audio-voxtOptimization'));
 assert.equal(await settings.locator('#audio-voxtOptimization').isChecked(),false);
 await settings.locator('#audio-voxtOptimization').check();
 await settings.waitForFunction(async()=> (await window.beanpod.getSettings()).voxtOptimization===true);
 assert.equal(JSON.parse(await readFile(path.join(profile,'preferences.json'),'utf8')).voxtOptimization,true);
 assert.equal((await page.evaluate(()=>window.beanpod.capturePreferences())).voxtOptimization,true);
 await settings.evaluate(baseURL=>window.beanpod.configureCloud({baseURL,key:'test',transcriptionModel:'test',analysisModel:'test',timeoutSeconds:30}),`http://127.0.0.1:${server.address().port}/v1`);
 const pcm=Int16Array.from({length:24000},(_,i)=>Math.round(5000+2000*Math.sin(i*0.17))),raw=encodeWav([pcm],16000);
 await page.evaluate(bytes=>window.beanpod.liveTranscribe(new Uint8Array(bytes)),Array.from(raw));
 assert.deepEqual(submitted.at(-1),Buffer.from(encodeWav([processVoxtFile(pcm)],16000)));
 const streamed=encodeWav([new VoxtStream().process(pcm)],16000);
 await page.evaluate(bytes=>window.beanpod.liveTranscribe(new Uint8Array(bytes),false,true),Array.from(streamed));
 assert.deepEqual(submitted.at(-1),Buffer.from(streamed));
 await page.evaluate(bytes=>window.beanpod.liveTranscribe(new Uint8Array(bytes),false,true),Array.from(raw));
 assert.deepEqual(submitted.at(-1),Buffer.from(raw));
 await writeFile(path.join(out,'electron-asr-payload.wav'),submitted[0]);

 const result=await page.evaluate(async()=>{
  const {AudioCapture}=await import('./audio-capture.mjs');const {PCMRecorder}=await import('./pcm-recorder.mjs');
  const audio=new AudioCapture('microphone',()=>{});await audio.open(undefined,{echoCancellation:false,noiseSuppression:false,autoGainControl:false});
  const recorder=new PCMRecorder(audio,{voxtOptimization:true,retainSnapshots:true});recorder.start();
  await new Promise(resolve=>setTimeout(resolve,1400));
  const samples=recorder.samples,original=recorder.chunks.flatMap(x=>Array.from(x)),asr=recorder.asrChunks.flatMap(x=>Array.from(x));
  recorder.stop();await audio.close();
  return {samples,changed:asr.some((v,i)=>v!==original[i]),sameLength:original.length===asr.length,closed:audio.streams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))};
 });
 assert.ok(result.samples>0);assert.ok(result.changed);assert.ok(result.sameLength);assert.ok(result.closed);
 await settings.evaluate(()=>window.beanpodI18n.setLanguage('zh-Hans'));
 assert.equal(await settings.locator('#voxt-settings h2').textContent(),'转写音频优化');
 assert.ok((await settings.locator('#voxt-settings').innerText()).includes('超过 5 分钟'));
 assert.ok(!/voxt/i.test(await settings.locator('#general').innerText()));
 assert.ok(!(await settings.locator('#voxt-settings').innerText()).includes('Optimize ASR input'));
 await settings.locator('#audio-voxtOptimization').scrollIntoViewIfNeeded();await settings.screenshot({path:path.join(out,'settings-voxt-zh.png'),fullPage:true});
 await settings.evaluate(()=>window.beanpodI18n.setLanguage('en'));
 assert.equal(await settings.locator('#voxt-settings h2').textContent(),'ASR audio optimization');
 assert.ok((await settings.locator('#voxt-settings').innerText()).includes('longer than 5 minutes'));
 assert.ok(!/voxt/i.test(await settings.locator('#general').innerText()));
 assert.ok(!/[\u3400-\u9fff]/u.test(await settings.locator('#voxt-settings').innerText()));
 await settings.screenshot({path:path.join(out,'settings-voxt-en.png'),fullPage:true});
 await writeFile(path.join(out,'electron-smoke.json'),JSON.stringify({command:'node client/voxt-smoke.mjs',packaged,defaultOff:true,persisted:true,capturePreference:true,actualIPCProcessedPayload:true,noDoubleProcessing:true,offSnapshotPreserved:true,chineseRendering:true,englishRendering:true,result,limitation:'Electron/Chromium fake microphone on macOS. Physical Windows device and recognition quality not verified.'},null,2));
 console.log('PASS default OFF, settings persist, live capture preference, browser DSP asset and PCM stream, original/ASR lengths and track cleanup');
}finally{await app.evaluate(({app})=>app.exit());await new Promise(resolve=>server.close(resolve));}
