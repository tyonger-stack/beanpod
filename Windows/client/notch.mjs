import {setLanguage} from './i18n.mjs';
const $=id=>document.getElementById(id);
let language;
const clock=seconds=>{const n=Math.floor(Math.max(0,seconds));return `${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;};
function draw(next){
 if(next.language!==language){language=next.language;setLanguage(language||'system');}
 document.body.dataset.expanded=String(next.expanded);document.body.dataset.phase=next.phase;document.body.dataset.feedback=String(Boolean(next.feedback));document.body.dataset.feedbackKind=next.feedback?.kind||'';
 $('compact').hidden=next.expanded||Boolean(next.feedback);$('expanded').hidden=!next.expanded||Boolean(next.feedback);$('feedback').hidden=!next.feedback;
 const active=['recording','paused','saving'].includes(next.phase),busy=['requesting','saving'].includes(next.phase);
 $('compact-dot').hidden=$('compact-time').hidden=!active;$('compact-time').textContent=clock(next.elapsed);$('elapsed').textContent=clock(next.elapsed);
 $('compact-wave').textContent=next.phase==='paused'?'▂▂▂▂▂':active?(next.level>.35?'▃▇▅▇▃':next.level>.08?'▂▄▃▄▂':'▁▂▁▂▁'):'▂▅▃▇▂';
 $('device-name').hidden=!next.deviceConnected && next.source!=='xiaomi';$('device-name').textContent=next.deviceConnected?'密盒':'小米遥控器';
 $('source-status').textContent=next.deviceConnected?'已连接':active?'正在用这台电脑录':'密盒没连上 · 可以用这台电脑录';
 $('idle-controls').hidden=active;$('record-controls').hidden=!active;
 $('start').querySelector('span').textContent=next.phase==='retry'?'重试保存':next.deviceConnected?'用密盒录':'用电脑录';$('start').querySelector('svg').hidden=next.deviceConnected;
 $('start').dataset.command=next.phase==='retry'?'start':next.deviceConnected?'device':'computer';
 $('computer').hidden=!next.deviceConnected;
 $('system').checked=next.withSystem;
 for(const id of ['start','computer','system','pause','stop'])$(id).disabled=busy;
 $('pause').hidden=!next.canPause;$('pause').textContent=next.phase==='paused'?'继续':'暂停';
 if(next.feedback){$('feedback-title').textContent=(next.feedback.preview?'预览 · ':'')+(next.feedback.kind==='started'?'正在录音':'录音已结束');$('feedback-time').textContent=clock(next.feedback.preview?48:next.feedback.kind==='started'?next.elapsed:next.feedback.elapsed);}
 $('clip').hidden=!next.clip;$('job').hidden=!next.job;$('job').textContent=next.job;
 if(next.clip){$('clip-title').textContent='剪贴板里有一条'+next.clip.platform+'链接';$('clip-url').textContent=next.clip.title||next.clip.url;$('import-clip').disabled=Boolean(next.job);}
 $('error').hidden=!next.error;$('error').textContent=next.error;
}
async function action(name,value){try{await window.notch.action(name,value);}catch(error){$('error').hidden=false;$('error').textContent=error.message;}}
$('import-clip').onclick=()=>action('import');
$('start').onclick=()=>action($('start').dataset.command||'start');$('computer').onclick=()=>action('computer');$('pause').onclick=()=>action('pause');$('stop').onclick=()=>action('stop');$('hide').onclick=()=>action('hide');$('system').onchange=()=>action('system',$('system').checked);
$('panel').onclick=event=>{if(!event.target.closest('button,input,label'))void action('pin');};
document.addEventListener('mouseenter',()=>action('hover',true));document.addEventListener('mouseleave',()=>action('hover',false));
window.notch.onChange(draw);window.notch.state().then(draw);
