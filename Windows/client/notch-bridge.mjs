import {sharedLinks} from './link/index.mjs';
export function installNotchBridge({document=window.document,host=window,work=window.workbench}={}) {
  let snapshot,compactWanted=false,lastPublished='',clip=null,job='';
  const dismissed=new Set();
  const $=id=>document.getElementById(id);
  const publish=event=>{
    snapshot={...event.detail,clip,job};
    if(compactWanted && ['recording','paused'].includes(snapshot.phase)){compactWanted=false;$('stage-collapse')?.click();}
    if(snapshot.phase==='idle')compactWanted=false;
    const key=JSON.stringify({...snapshot,elapsed:Math.floor(snapshot.elapsed*10)/10});
    if(key===lastPublished)return;lastPublished=key;
    void work.invoke('notchState',snapshot).catch(()=>{});
  };
  const selectSource=value=>{const source=$('capture-source');if(source.disabled)return false;source.value=value;source.dispatchEvent(new Event('change',{bubbles:true}));return true;};
  const command=event=>{
    const {action,value}=event.detail||{};
    if(!['start','computer','device','pause','stop','system','import'].includes(action))return;
    if(action==='import') {
      if(!clip || job)return;
      const url=clip.url;dismissed.add(url);clip=null;job='正在导入…';publish({detail:snapshot});
      void import('./workbench-ui.mjs').then(module=>module.importDashboardLink(url)).catch(error=>{dismissed.delete(url);snapshot={...snapshot,error:error.message};}).finally(()=>{job='';publish({detail:snapshot});});
      return;
    }
    const active=snapshot && ['recording','paused','saving','requesting'].includes(snapshot.phase);
    if(action==='system'){if(!active && typeof value==='boolean')selectSource(value?'both':'microphone');return;}
    if(action==='pause'){if(['recording','paused'].includes(snapshot?.phase))$('stage-dock-pause')?.click();return;}
    if(action==='stop'){if(['recording','paused'].includes(snapshot?.phase))$('stage-dock-finish')?.click();return;}
    if(active)return;
    if(action==='device'){if(!snapshot?.deviceConnected)return;selectSource('auto');}
    if(action==='computer')selectSource(snapshot?.withSystem?'both':'microphone');
    compactWanted=true;$('record')?.click();
  };
  const stopShortcuts=work.onShortcut?.(event=>{
    if(event?.type==='notchReady'){document.dispatchEvent(new Event('beanpod-notch-state-request'));return;}
    if(event?.type!=='notchExpanded')return;
    void work.invoke('clipboard').then(text=>{
      clip=null;
      if(typeof text==='string' && text.length<2000){
        const found=sharedLinks(text).find(link=>link.platform && !dismissed.has(link.url) && !host.beanpodUI?.state.items.some(item=>item.source===link.url));
        if(found)clip={...found,title:''};
      }
      if(snapshot)publish({detail:snapshot});
    }).catch(()=>{});
  });
  const statusObserver=new MutationObserver(()=>{
    const message=$('status')?.textContent||'';
    if(snapshot && /失败|无法|权限|不可用|录音中断/.test(message)) publish({detail:{...snapshot,error:message}});
  });
  if($('status'))statusObserver.observe($('status'),{childList:true,subtree:true,characterData:true});
  document.addEventListener('beanpod-recording-state',publish);
  host.addEventListener('beanpod-notch-command',command);
  document.dispatchEvent(new Event('beanpod-notch-state-request'));
  return()=>{stopShortcuts?.();statusObserver.disconnect();document.removeEventListener('beanpod-recording-state',publish);host.removeEventListener('beanpod-notch-command',command);};
}
