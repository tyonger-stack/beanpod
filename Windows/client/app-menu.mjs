import { playMedia } from './transcript-playback.mjs';
export async function runAppMenu(action, { document, work, api, EventClass = Event }) {
  const $=id=>document.getElementById(id);
  const click=id=>{const target=$(id);if(!target||target.disabled)return false;target.focus?.();target.click();return true;};
  const routes={overview:'show-overview',library:'show-library',materials:'show-materials',knowledge:'show-knowledge',device:'show-device',dictation:'show-dictation',trash:'show-trash',help:'dashboard-help'};
  if(routes[action])return click(routes[action]);
  if(['new-note','import-audio','import-note','import-link'].includes(action))return click(action);
  if(action==='settings')return api.openSettings();
  if(action==='trial'){click('show-dictation');return work.invoke('dictation','trial');}
  const recording=($('recording-stage')&&!$('recording-stage').hidden)||($('recording-dock')&&!$('recording-dock').hidden);
  if(action==='record')return click(recording?'stage-dock-pause':'record');
  if(action==='mark')return recording&&click('stage-mark');
  if(action==='finish')return recording&&click('stage-finish');
  if(action==='stage')return recording&&click($('recording-stage').hidden?'stage-reopen':'stage-collapse');
  if(action==='microphone'){if(recording)return click('stage-reopen');const source=$('capture-source');if(source){source.value='microphone';source.dispatchEvent(new EventClass('change',{bubbles:true}));}return click('record');}
  if(action==='wifi-transfer'){click('show-device');const section=document.querySelector('.wifi-controls');section?.scrollIntoView({block:'center'});section?.querySelector('button')?.focus();return Boolean(section);}
  if(action==='device-delete'){
    const ui=document.defaultView?.beanpodUI;
    return ui?.deleteSelectedDeviceFile?.() ?? false;
  }
  if(['rename','transcribe','trash-record','retitle-record','source-video'].includes(action)){
    if(!$('editor')||$('editor').hidden)return false;
    if(action==='rename'){$('title').focus();$('title').select();return true;}
    return click(action);
  }
  const player=$('player');if(!player||player.hidden||!player.getAttribute('src'))return false;
  if(action==='play'){player.focus?.();return player.paused?playMedia(player):player.pause();}
  if(action==='back'||action==='forward'){player.currentTime=Math.max(0,Math.min(Number.isFinite(player.duration)?Math.max(0,player.duration-.2):Infinity,player.currentTime+(action==='back'?-15:15)));player.focus?.();await playMedia(player);return true;}
  if(action==='previous-mark'||action==='next-mark'){
    const marks=[...document.querySelectorAll('#play-marks .mark-chip > button:first-child')].map(button=>({button,time:Number(button.dataset.time)})).filter(mark=>Number.isFinite(mark.time));
    const chosen=action==='previous-mark'?[...marks].reverse().find(mark=>mark.time-2<player.currentTime-3):marks.find(mark=>mark.time-2>player.currentTime+.5);if(!chosen)return false;chosen.button.focus();chosen.button.click();return true;
  }
  if(action==='play-mark')return click('add-mark');
  if(['slower','faster','normal'].includes(action)){
    const select=$('play-speed');if(!select)return false;const speeds=[...select.options].map(x=>Number(x.value)),current=Number(select.value);select.value=String(action==='normal'?1:action==='slower'?[...speeds].reverse().find(x=>x<current)??speeds[0]:speeds.find(x=>x>current)??speeds.at(-1));select.dispatchEvent(new EventClass('change',{bubbles:true}));select.focus();return true;
  }
  return false;
}
export function installAppMenuRenderer({document=window.document,work=window.workbench,api=window.beanpod}={}){
 return work.onShortcut(event=>{if(event?.type==='appMenu')void runAppMenu(event.action,{document,work,api}).catch(error=>{const status=document.getElementById('status');if(status)status.textContent=error.message;});});
}
