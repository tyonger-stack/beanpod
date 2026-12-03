import {AudioCapture} from './audio-capture.mjs';
import {PCMRecorder} from './pcm-recorder.mjs';

export function installDictationUI(ui, api=window.workbench, beanpod=window.beanpod) {
  const panel=document.createElement('section');
  panel.className='dictation-panel';panel.hidden=true;
  panel.innerHTML='<p role="status"></p><textarea readonly aria-label="语音输入结果"></textarea><button data-stop>结束并转写</button><button data-retry hidden>重新读取密盒</button><button data-copy>复制文字</button><button data-close>关闭</button>';
  document.body.append(panel);
  const label=panel.querySelector('p'),output=panel.querySelector('textarea'),stop=panel.querySelector('[data-stop]'),retry=panel.querySelector('[data-retry]');
  let active,connected=false,keepMessage=false;
  document.addEventListener('beanpod-device-changed',e=>{connected=e.detail.connected;});
  const notify=(msg,phase)=>{label.textContent=msg;void api.invoke('dictationHUD',phase,msg).catch(()=>{});};
  async function cleanup(session){
    clearTimeout(session.timer);
    clearInterval(session.previewTimer);
    if(session.recorder){session.recorder.onstop=null;session.recorder.stop();}
    await session.audio?.close();
    if(session.deviceOwned){await beanpod.cancelDeviceDictation(session.token);session.deviceOwned=false;}
  }
  async function failure(session,err){
    if(active!==session)return;
    keepMessage=true;stop.disabled=true;
    try {await cleanup(session);} catch { /* device-side identity is retained for retry */ }
    active=null;
    notify(err.message || String(err),'error');
    await api.invoke('dictation','cancel');
  }
  async function convert(session,bytes){
    if(active!==session)return;
    if(bytes.length<44+6400)throw new Error('录音太短，请按住快捷键说完一句再松开。');
    notify('正在转写…','processing');
    await session.preview;
    if(active!==session)return;
    const {text}=await beanpod.liveTranscribe(bytes);
    if(active!==session)return;
    let result=text,polishFailed=false;
    if(session.prefs.dictationPolish || ['local','analysis'].includes(session.prefs.transcriptAssist)){
      try { result=await api.invoke('polishDictation',text); }catch {polishFailed=true;}
    }
    if(active!==session)return;
    const saved=await api.invoke('dictationText',session.token,result,bytes,{rawText:text});
    active=null;output.value=result;stop.disabled=true;
    notify(saved.reason+(polishFailed?' 已保留识别原文。':''),'done');
    if(saved.recordID)await ui.refresh();
  }
  function startPreview(session, recorder) {
    const rate = session.audio.context.sampleRate;
    const windowSamples = 12 * rate;
    let start = 0, lastEnd = 0, committed = '';
    session.previewTimer = setInterval(() => {
      if (session.preview || active !== session || session.stopPending || recorder.samples - lastEnd < rate) return;
      const end = Math.min(recorder.samples, start + windowSamples);
      lastEnd = end;
      session.preview = beanpod.liveTranscribe(recorder.snapshot(start, end), true, recorder.asrPrepared).then(({text}) => {
        if (active !== session || session.stopPending) return;
        const shown = [committed, text].filter(Boolean).join(' ');
        if (text) { output.value = shown; notify(shown.slice(-160), 'partial'); }
        if (end - start === windowSamples) { committed = shown; start = end; }
      }).catch(() => {
        if (end - start === windowSamples) start = end;
      }).finally(() => { session.preview = null; });
    }, 700);
  }
  async function finish(session){
    if(active!==session || session.finishing)return;
    session.stopPending=true;clearTimeout(session.timer);clearInterval(session.previewTimer);
    if(!session.ready)return;
    session.finishing=true;stop.disabled=true;
    try {
      if(session.deviceOwned){
        notify('正在读取密盒语音…','processing');
        let saved;
        try{saved=await beanpod.finishDeviceDictation(session.token);}
        catch(err){session.finishing=false;retry.hidden=false;notify(err.message,'error');return;}
        session.deviceOwned=false;retry.hidden=true;await convert(session,saved.bytes);
      }else session.recorder.stop();
    }catch(err){await failure(session,err);}
  }
  retry.onclick=()=>{if(active)void finish(active);};
  stop.onclick=()=>api.invoke('dictation','toggle').catch(err=>notify(err.message,'error'));
  panel.querySelector('[data-copy]').onclick=()=>navigator.clipboard.writeText(output.value).catch(()=>output.select());
  panel.querySelector('[data-close]').onclick=async()=>{
    keepMessage=false;
    if(active){try{await cleanup(active);}catch(err){notify(err.message,'error');return;}active=null;}
    await api.invoke('dictation','cancel');panel.hidden=true;
  };
  async function begin(event){
    if(active){await failure(active,new Error('上一次语音输入仍在进行。'));return;}
    const session={token:event.token,ready:false,finishing:false,stopPending:false,deviceOwned:false};
    active=session;keepMessage=false;retry.hidden=true;stop.disabled=false;panel.hidden=false;output.value='';
    try{
      if(ui.$('recording-stage')?.hidden===false || ui.$('recording-dock')?.hidden===false)throw new Error('请先结束正在进行的录音。');
      session.prefs=await beanpod.getAutomation();
      if(active!==session)return;
      if(!event.trial && !session.prefs.dictationEnabled)throw new Error('请先在设置中启用语音输入。');
      const source=ui.$('capture-source').value,device=source==='auto' && connected;
      notify(event.trial?'试说 5 秒，只显示结果。':session.prefs.dictationMode==='toggle'?'语音输入中，再按快捷键结束。':'语音输入中，松开快捷键结束。','recording');
      if(device){
        await beanpod.beginDeviceDictation(session.token);session.deviceOwned=true;
        if(active!==session){await cleanup(session);return;}
      }else{
        const mode=source==='auto'?'microphone':source;
        session.audio=new AudioCapture(mode,()=>api.invoke('dictation','toggle').catch(()=>{}));
        let display;
        if(mode!=='microphone'){
          ui.$('player').pause();
          display=new Promise((resolve,reject)=>{
            const gesture=event=>{if(event.detail!==session.token)return;window.removeEventListener('beanpod-dictation-gesture',gesture);clearTimeout(timeout);
              if(active!==session){reject(new Error('语音输入已取消'));return;}
              try{if(!beanpod.armSystemCapture(true))throw new Error('请在系统设置中允许录制电脑声音。');resolve(navigator.mediaDevices.getDisplayMedia({video:true,audio:true}));}catch(error){reject(error);}
            };
            const timeout=setTimeout(()=>{window.removeEventListener('beanpod-dictation-gesture',gesture);reject(new Error('无法启动电脑声音录制，请重试'));},5000);
            window.addEventListener('beanpod-dictation-gesture',gesture);
            void api.invoke('dictation','gesture',session.token).catch(error=>{clearTimeout(timeout);window.removeEventListener('beanpod-dictation-gesture',gesture);reject(error);});
          });
        }
        try{await session.audio.open(display, session.prefs);}finally{if(display)beanpod.armSystemCapture(false);}
        if(active!==session){await cleanup(session);return;}
        const recorder=new PCMRecorder(session.audio,{maxBytes:7*1024*1024,voxtOptimization:session.prefs.voxtOptimization === true,retainSnapshots:true});session.recorder=recorder;
        recorder.ondataavailable=e=>{session.blob=e.data;};
        recorder.onlimit=()=>api.invoke('dictation','toggle');
        recorder.onstop=async()=>{
          try{await session.audio.close();await convert(session,new Uint8Array(await session.blob.arrayBuffer()));}
          catch(err){await failure(session,err);}
        };
        recorder.start();
        if (mode === 'microphone' && session.prefs.localQwen && session.prefs.dictationRealtime) startPreview(session, recorder);
      }
      session.ready=true;
      if(session.stopPending)await finish(session);
      else if(!event.trial)session.timer=setTimeout(()=>api.invoke('dictation','toggle'),180000);
    }catch(err){await failure(session,err);}
  }
  let previousPhase;
  const reportRecording = () => {
    const stage = ui.$('recording-stage'), dock = ui.$('recording-dock');
    const label = ui.$('stage-status')?.textContent || '';
    const phase = stage?.hidden !== false && dock?.hidden !== false ? 'idle' : ui.$('stage-finish')?.disabled === true ? 'saving' : stage?.classList.contains('stage-paused') ? 'paused' : 'recording';
    if (phase !== previousPhase) { previousPhase = phase; void api.invoke('recordingStatus', phase).catch(() => {}); }
  };
  const observer = new MutationObserver(reportRecording);
  if (ui.$('recording-stage')) observer.observe(ui.$('recording-stage'), { attributes: true, subtree: true, childList: true, characterData: true });
  if (ui.$('recording-dock')) observer.observe(ui.$('recording-dock'), { attributes: true });
  reportRecording();
  api.onShortcut(async event => {
    if (event?.type === 'recordingControl') {
      const recording = ui.$('recording-stage')?.hidden === false || ui.$('recording-dock')?.hidden === false;
      const target = event.action === 'start' ? 'record' : recording ? ({ pause: 'stage-pause', mark: 'stage-mark', stop: 'stage-finish', compact: 'stage-collapse' })[event.action] : null;
      const control = target && ui.$(target); if (control && !control.disabled) control.click();
      return;
    }

    if(event?.type!=='dictation')return;
    if(event.phase==='start')return begin(event);
    if(event.phase==='stop'&&active?.token===event.token)return finish(active);
    if(event.phase==='error'){panel.hidden=false;notify(event.error || '快捷键不可用。','error');return;}
    if(event.phase==='cancel'){
      const session=active;active=null;
      if(session)await cleanup(session).catch(e=>notify(e.message,'error'));
      if(!keepMessage){panel.hidden=true;void api.invoke('dictationHUD','hide','').catch(()=>{});}
    }
  });
  window.addEventListener('beforeunload',()=>{observer.disconnect();if(active)void cleanup(active);});
}
