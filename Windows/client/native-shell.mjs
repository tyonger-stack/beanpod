import { dashboardStats, statsSummary } from './dashboard-stats.mjs';
import {symbol} from './symbols.mjs';
import {sharedLinks} from './link/index.mjs';
import {importDashboardLink} from './workbench-ui.mjs';

const ui=window.beanpodUI, api=ui.api, $=ui.$;
const element=(tag,text,cls)=>{
  const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;
};
function button(text,fn,cls) {
  const b=element('button',text,cls);b.type='button';b.onclick=()=>ui.action(fn);return b;
}
const sidebar=document.querySelector('.sidebar'), toolbar=document.querySelector('.utility-bar'), overview=$('overview');
const pageTitle=element('strong'),pageSubtitle=element('small'), heading=element('div',undefined,'native-page-title');
heading.append(pageTitle,pageSubtitle);toolbar.firstElementChild.replaceWith(heading);toolbar.classList.add('titlebar-drag');
const collapse=$('sidebar-collapse'),reopen=button('',()=>toggleSidebar(false),'sidebar-reopen');
reopen.title='展开侧边栏';reopen.setAttribute('aria-label','展开侧边栏');reopen.innerHTML='<span class="splitview-glyph" aria-hidden="true"></span>';toolbar.prepend(reopen);
if (api.platform === 'win32') {
  const titlebar = element('header', undefined, 'windows-titlebar titlebar-drag');
  const actions = element('div', undefined, 'windows-titlebar-actions');
  const knowledgeSearch = button('', () => {
    if (!$('recording-stage').hidden) $('stage-collapse').click();
    $('show-knowledge').click();
  });
  knowledgeSearch.id = 'sidebar-knowledge-search';
  knowledgeSearch.title = '搜索知识库';
  knowledgeSearch.setAttribute('aria-label', '搜索知识库');
  knowledgeSearch.innerHTML = symbol('magnifyingglass');
  actions.append(collapse, reopen, knowledgeSearch);
  titlebar.append(actions);
  document.body.prepend(titlebar);
}
collapse.setAttribute('aria-expanded', 'true');
reopen.setAttribute('aria-expanded', 'false');
function toggleSidebar(hidden){
  document.body.classList.toggle('sidebar-hidden',hidden);
  (hidden?reopen:collapse).focus();
}
collapse.onclick=()=>toggleSidebar(true);
const sideNav=document.querySelector('.sidebar-nav');
sideNav.append($('show-dictation'),$('show-knowledge'));
const bottom=document.querySelector('.sidebar-bottom');bottom.prepend($('show-trash'));
const scroll=element('div',undefined,'sidebar-scroll');sideNav.before(scroll);scroll.append(sideNav,document.querySelector('.organize-sidebar'));
const tools=element('details',undefined,'native-more');tools.id='shell-tools';
const more=element('summary','•••');more.title='更多操作';more.setAttribute('aria-label','更多操作');
const commands=element('div',undefined,'shell-command-list');tools.append(more,commands);toolbar.append(tools);
for(const item of [...sidebar.querySelectorAll(':scope > button:not(#record), :scope > .sidebar-action'),$('dashboard-help'),$('model-settings'),$('video-jobs')]){
  if(item && !item.hidden && item!==$('show-device') && item!==$('show-settings'))commands.append(item);
}
commands.addEventListener('click',()=>{tools.open=false;});
if(api.platform==='win32')commands.append(button('应用菜单',()=>api.showAppMenu()));
document.addEventListener('pointerdown',e=>{if(tools.open&&!tools.contains(e.target))tools.open=false;});
let sourceTouched=false;
const reportSource=(save=false)=>{
  const select=$('capture-source');void api.reportCaptureSource(select.value==='auto' && device.connected?'device':select.value,save?select.value:undefined).catch(e=>ui.status(e.message));
};
$('capture-source').addEventListener('change',()=>{sourceTouched=true;reportSource(true);});
const deviceView=element('section');deviceView.id='native-device-page';deviceView.hidden=true;
const panel=$('device-panel');document.querySelector('main').append(deviceView);deviceView.append(panel);
const panelContent=panel.querySelector('.panel-content'), scanner=panel.querySelector('.connect-card');
const radar=element('div',undefined,'native-radar');radar.innerHTML=symbol('mic');scanner.prepend(radar);
scanner.querySelector('h3').textContent='连接密盒';$('device-connect').textContent='开始搜索';
const gsc=$('card-connect')?.closest('section'),xiaomi=panel.querySelector('.xiaomi-controls');
if(xiaomi&&gsc)gsc.before(xiaomi);
const feishu=element('section',undefined,'native-feishu');feishu.append(element('h3','飞书妙记'),element('p','手机上的设备 App 把录音同步到飞书后，可以拉回这里。'));
if($('feishu-minutes'))feishu.append($('feishu-minutes'));panelContent.append(feishu);
const diag=button('诊断日志',()=>$('dashboard-help').click(),'native-device-diagnostics');panelContent.append(diag);
const pages=[overview,document.querySelector('.workspace'),$('knowledge-page'),$('dictation-history-page'),$('trash-panel')].filter(Boolean);
function showDevice(){
  if(!ui.allowDiscard())return;
  for(const page of pages)page.hidden=true;
  for(const chip of document.querySelectorAll('.sidebar .nav-selected'))chip.classList.remove('nav-selected');
  $('player').pause();$('show-device').classList.add('nav-selected');deviceView.hidden=false;panel.open=true;deviceView.scrollTop=0;updateHeading();
}
$('show-device').onclick=showDevice;
const hero=overview.querySelector('.overview-hero'),heroActions=hero.querySelector('.cloud-actions');
const connect=$('overview-record');connect.classList.remove('primary');connect.textContent='连接密盒';connect.onclick=showDevice;
$('overview-import').textContent='导入录音';const ask=button('问问知识库',()=>$('show-knowledge').click());heroActions.append(ask);
for (const [node,glyph] of [[connect,'waveform.path'],[$('overview-import'),'square.and.arrow.down'],[ask,'wand.and.sparkles']])node.insertAdjacentHTML('afterbegin',symbol(glyph));
const columns=overview.querySelector('.overview-columns');
columns.children[0].querySelector('h2').textContent='接下来要做的';
columns.children[1].querySelector('h2').textContent='最近的录音';
const linkCard=element('section',undefined,'native-link-card'),linkHead=element('header');
const linkEntry=$('import-link');linkEntry.textContent='从链接导入';linkHead.append(linkEntry,button('查看全部素材',()=>$('show-materials').click()));
linkEntry.insertAdjacentHTML('afterbegin',symbol('link'));
const form=element('form'),url=element('input'),go=element('button','导入');url.id='dashboard-link';url.placeholder='粘贴视频链接或分享口令，下载声音、转成文字稿';url.setAttribute('aria-label','粘贴视频链接或分享口令');go.type='submit';go.disabled=true;
const getURL=()=>sharedLinks(url.value)[0]?.url;
url.oninput=()=>{go.disabled=!getURL();};form.onsubmit=async event=>{
  event.preventDefault();const value=getURL();if(!value)return;
  go.disabled=true;try{await importDashboardLink(value);url.value='';}catch(e){ui.status(e.message);}finally{url.oninput();}
};
form.append(url,go);const recentLinks=element('div',undefined,'native-recent-links');
linkCard.append(linkHead,form,element('small','支持抖音、B 站、YouTube、TikTok、X 等公开内容。导入后和录音放在一起，可以拆解写法、照结构仿写。'),recentLinks);
columns.after(linkCard);
const statsCard=$('dashboard-stats-content'),stats=element('details',undefined,'native-stats');
const statsLabel=element('summary');stats.append(statsLabel,statsCard);linkCard.after(stats);$('overview-stats').hidden=true;
stats.open=localStorage.getItem('dashShowStats')==='true';stats.ontoggle=()=>localStorage.setItem('dashShowStats',String(stats.open));
const pending=element('section',undefined,'native-pending');hero.after(pending);
const diagnostics=$('dashboard-actions');const allJobs=element('details',undefined,'native-jobs');
allJobs.append(element('summary','查看处理和下载进度'),diagnostics);stats.after(allJobs);
let device={connected:false,files:[]}, queue={pending:[],failed:[]}, prefs={},trashCount=0,revision=0;
for(const badge of sideNav.querySelectorAll('.badge')){
  const showCount=()=>{badge.hidden=!Number(badge.textContent);};
  new MutationObserver(showCount).observe(badge,{childList:true,characterData:true,subtree:true});showCount();
}
function updateHeading(){
  if(pages.some(page=>!page.hidden)){deviceView.hidden=true;panel.open=false;$('show-device').classList.remove('nav-selected');}
  const shown=pages.find(page=>!page.hidden);
  const inList=shown===pages[1];document.body.classList.toggle('native-list-route',inList);
  const t=!deviceView.hidden?'设备':shown===overview?'总览':inList?'':shown?.id==='knowledge-page'?'知识库':shown?.id==='dictation-history-page'?'语音输入':shown?.id==='trash-panel'?'最近删除':'';
  if(pageTitle.textContent!==t)pageTitle.textContent=t;
  const sub=shown===overview?'职业：'+(prefs.profession||'通用'):'';
  if(pageSubtitle.textContent!==sub)pageSubtitle.textContent=sub;
  $('show-trash').hidden=trashCount===0 && shown?.id!=='trash-panel';
}
function pendingLine(label,action,fn){const row=element('div');row.append(element('span',label),button(action,fn));pending.append(row);}
function updateDashboard(){
  const items=ui.state.items,own=items.filter(i=>i.source==null && i.origin!=='语音输入');
  const hour=new Date().getHours();
  hero.querySelector('h1').textContent=hour>=5&&hour<11?'早上好':hour>=11&&hour<13?'中午好':hour>=13&&hour<18?'下午好':'晚上好';
  const busy=queue.active;hero.querySelector('p').textContent=busy?(busy.phase==='analyze'?'正在想这是什么场合、该记哪些重点…':'正在把录音变成文字…'):device.connected?'随时可以开始，我都记着。':'密盒未连接。想现在就录，也可以使用这台电脑。';
  connect.hidden=device.connected;ask.hidden=!items.some(i=>i.summary);
  pending.replaceChildren();
  const undownloaded=device.files?.filter(f=>!f.downloaded && f.id!==device.activeFileID).length||0;
  if(undownloaded)pendingLine('密盒里有 '+undownloaded+' 条录音还没下载','全部下载',()=>$('device-sync').click());
  const unprocessed=items.filter(i=>!i.summary&&(i.audioAvailable||i.transcript?.trim()));
  if(unprocessed.length)pendingLine(unprocessed.length+' 条录音还没转写整理','全部处理',()=>window.beanpodProcessing?.enqueueAll?.()||$('dashboard-process-all')?.click());
  if(!prefs.analysisConfigured)pendingLine('还没设置分析模型，暂时只能按关键词粗略分类，出不了完整纪要','去设置',()=>api.openSettings('models'));
  if(busy||queue.failed?.length)pendingLine(busy?'正在处理录音…':queue.failed.length+' 条处理未完成','查看',()=>{allJobs.open=true;allJobs.scrollIntoView({block:'center'});});
  pending.hidden=!pending.children.length;allJobs.hidden=!busy&&!queue.pending?.length&&!queue.failed?.length&&!undownloaded&&!unprocessed.length;
  stats.hidden=!own.length;statsLabel.textContent=statsSummary(dashboardStats(items, {}));
  recentLinks.replaceChildren(...items.filter(i=>i.source!=null).slice(0,3).map(i=>button(i.title||'未命名',()=>ui.select(i.id))));
  panelContent.classList.toggle('device-offline',!device.connected);scanner.querySelector('.device-illustration').hidden=!device.connected;
  updateHeading();
}
async function reload(){
  const rev=++revision;const [p,trash]=await Promise.all([api.getAutomation(),api.listTrash()]);
  if(rev!==revision)return;prefs=p;trashCount=trash.length;updateDashboard();
}
for(const page of pages)new MutationObserver(updateHeading).observe(page,{attributes:true,attributeFilter:['hidden']});
document.addEventListener('beanpod-device-changed',event=>{device=event.detail;reportSource();updateDashboard();});
document.addEventListener('beanpod-processing-state',event=>{queue=event.detail;updateDashboard();});
document.addEventListener('beanpod-library-changed',()=>void reload().catch(e=>ui.status(e.message)));
window.addEventListener('focus',()=>void reload().catch(e=>ui.status(e.message)));
api.getAutomation().then(p=>{
  const select=$('capture-source');
  if(!sourceTouched && !select.disabled && [...select.options].some(o=>o.value===p.captureSource)){
    select.value=p.captureSource;select.dispatchEvent(new Event('change',{bubbles:true}));
  }else reportSource();
}).catch(e=>ui.status(e.message));
updateDashboard();
await reload();
