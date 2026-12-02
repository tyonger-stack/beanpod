export function nextRemoteTarget(targets,current,key){
 if(!targets.length)return null;if(!current||!targets.includes(current))return key==='ArrowUp'?targets.at(-1):targets[0];
 const box=current.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2,[dx,dy]=({ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]})[key]||[0,0];
 return targets.filter(t=>t!==current).map(target=>{const b=target.getBoundingClientRect(),rx=b.x+b.width/2-x,ry=b.y+b.height/2-y,forward=rx*dx+ry*dy;return{target,score:forward>1?forward+Math.abs(rx*dy-ry*dx)*3:Infinity};}).sort((a,b)=>a.score-b.score).find(t=>Number.isFinite(t.score))?.target||null;
}
export function installRemoteNavigation({document=window.document,window:host=window}={}){
 let selected=null,pane='main';const $=id=>document.getElementById(id),shown=e=>e&&!e.closest('[hidden]')&&e.getClientRects().length;
 const clear=()=>{selected?.classList.remove('remote-key-selected');selected=null;};
 const editing=()=>{const e=document.activeElement;return e?.isContentEditable||/^(INPUT|TEXTAREA|SELECT|AUDIO|VIDEO)$/.test(e?.tagName)||Boolean(e?.closest?.('[role="slider"]'));};
 const blocked=()=>!document.hasFocus()||editing()||document.querySelector('dialog[open]');
 const choose=target=>{if(!target)return false;clear();selected=target;target.classList.add('remote-key-selected');target.focus({preventScroll:true});target.scrollIntoView({block:'nearest',inline:'nearest'});return true;};
 const candidates=scope=>[...scope.querySelectorAll('button,a[href],summary,[role=button]')].filter(e=>!e.disabled&&shown(e));
 const back=()=>{if(blocked())return false;clear();if(shown($('keep-card'))){if(shown($('undo-discard')))$('undo-discard').click();$('keep-recording')?.click();}if(shown($('recording-stage')))$('stage-collapse')?.click();$('show-overview')?.click();pane='main';return true;};
 const handler=event=>{
  if(event.defaultPrevented||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||blocked())return;
  if(event.repeat&&['Enter','Escape','BrowserBack','F5'].includes(event.key))return;
  if(event.key==='Escape'||event.key==='BrowserBack'){if(back()){event.preventDefault();event.stopImmediatePropagation();}return;}
  if(shown($('keep-card')))return;
  const stage=shown($('recording-stage'))?$('recording-stage'):null;
  if(event.key==='F5'){if(stage){event.preventDefault();event.stopImmediatePropagation();}return;}
  if(event.key==='Enter'){if(selected&&shown(selected)){event.preventDefault();event.stopImmediatePropagation();selected.click();}return;}
  if(!event.key.startsWith('Arrow'))return;
  let scope=stage||document.querySelector(pane==='sidebar'?'.sidebar':'main')||document;
  if(!stage&&['ArrowLeft','ArrowRight'].includes(event.key)){pane=event.key==='ArrowLeft'?'sidebar':'main';scope=document.querySelector(pane==='sidebar'?'.sidebar':'main')||document;clear();}
  const targets=candidates(scope);if(!stage&&['ArrowUp','ArrowDown'].includes(event.key)&&targets.includes(selected)){
    const index=targets.indexOf(selected),next=targets[index+(event.key==='ArrowUp'?-1:1)];if(next)choose(next);event.preventDefault();return;
  }
  if(choose(nextRemoteTarget(targets,selected,event.key))){event.preventDefault();event.stopImmediatePropagation();}
 };
 document.addEventListener('keydown',handler,true);document.addEventListener('pointerdown',clear,true);document.addEventListener('wheel',clear,{passive:true});host.addEventListener('blur',clear);
 return{back,dispose(){document.removeEventListener('keydown',handler,true);document.removeEventListener('pointerdown',clear,true);document.removeEventListener('wheel',clear);host.removeEventListener('blur',clear);clear();}};
}
