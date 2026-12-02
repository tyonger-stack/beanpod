import { translations } from './localizations.mjs';
let language = 'zh-Hans';
const sourceText = new WeakMap();
const sourceAttributes = new WeakMap();
const excluded = 'script,style,[data-no-i18n],#list .row-copy strong,#list .row-preview,#overview-recent .overview-record-copy strong,#overview-recent .overview-record-copy>span,#overview-todos .todo-source,#analysis,#rewrite-results,#record-tags,#project-list .organization-name,#tag-list .organization-name,#record-project option:not([value=""]),#batch-project option:not([value=""]),#device-files .device-file>span,#card-files .device-file>span';
const patterns = [
  [/^(\d+) 条待下载录音$/, '$1 recordings to download'],
  [/^待整理 (\d+) 条$/, '$1 pending processing'],
  [/^设备录音 (\d+)$/, 'Device recording $1'],
  [/^录音 (\d+)$/, 'Recording $1'],
  [/^(\d+) 秒$/, '$1 s'],
  [/^(\d+) 分 (\d+) 秒$/, '$1 min $2 s'],
  [/^(已用|预计剩余) (.+)$/, (_,kind,time)=>`${kind==='已用'?'Elapsed':'Estimated remaining'} ${translate(time)}`],
  [/^(正在转写|正在整理|正在处理|正在准备)( · 已用 .+)? · (暂无可靠剩余时间估计|预计剩余 .+)$/, text=>text.split(' · ').map(translate).join(' · ')],
  [/^麦克风权限：(.*) 检测到 (\d+) 个音频输入。$/, (_,permission,count)=>`Microphone permission: ${translate(permission)} Found ${count} audio inputs.`],
  [/^麦克风未能打开：(.+)。请检查系统隐私设置和输入设备。$/, (_,message)=>`Microphone could not open: ${translate(message)}. Check system privacy settings and input devices.`],
  [/^检查未完成：(.+)$/, (_,message)=>`Check failed: ${translate(message)}`],
  [/^(\d+) 条资料$/, '$1 items'],
  [/^(星标 · )?(笔记|音频) · 本地(.*)$/, (_,star,kind,tail)=>`${star?'Starred · ':''}${kind==='笔记'?'Note':'Audio'} · Local${tail}`],
  [/^音频 · (.*)$/, 'Audio · $1'],
  [/^自动 · (.*)$/, (_,source)=>`Automatic · ${translate(source)}`],
  [/^已选 (\d+) 条$/, '$1 selected'],
  [/^(\d+) 条记录 · ([\d.]+) 小时 · 近 7 天 (\d+) 条$/, '$1 records · $2 hours · $3 in the last 7 days'],
  [/^待整理 (\d+) 条 · (空闲|正在处理)$/, (_,count,state)=>`${count} pending · ${state==='空闲'?'Idle':'Processing'}`],
  [/^(\d+\/\d+) · (\d+) 分$/, '$1 · $2 min'],
  [/^说话人 (\d+)$/, 'Speaker $1'],
  [/^循环第 (\d+) 句$/, 'Looping sentence $1'],
  [/^重点 ([\d.]+) 秒$/, 'Mark at $1 s'],
  [/^移除重点 (\d+)$/, 'Remove mark $1'],
  [/^第 (\d+) 句开始秒数$/, 'Sentence $1 start in seconds'],
  [/^第 (\d+) 句说话人$/, 'Sentence $1 speaker'],
  [/^第 (\d+) 句文字$/, 'Sentence $1 text'],
  [/^已彻底删除 (\d+) 条资料。$/, '$1 items permanently deleted.'],
  [/^将 (\d+) 条资料移到最近删除？7 天内可以恢复。$/, 'Move $1 items to trash? They can be restored within 7 days.'],
  [/^从全部资料移除标签「(.+)」？录音会保留。$/, 'Remove tag "$1" from all items? Recordings will be kept.'],
  [/^永久删除录音卡上的「(.+)」？本机副本会保留。$/, 'Permanently delete "$1" from the recorder card? Local copies will be kept.'],
  [/^正在下载 (\d+) \/ (\d+) 字节$/, 'Downloading $1 / $2 bytes'],
  [/^下载中：(\d+) \/ (\d+) 字节$/, 'Downloading $1 / $2 bytes'],
  [/^(操作失败|录音卡操作失败|设备操作失败|工作台加载失败)：(.+)$/, (_,kind,message)=>`${({'操作失败':'Operation failed','录音卡操作失败':'Recorder card error','设备操作失败':'Device error','工作台加载失败':'Workspace failed to load'})[kind]}: ${translate(message)}`],
  [/^(会议|访谈|销售|沟通|电话|自媒体|大会|课程|灵感|其他) (\d+)$/,(_,scene,count)=>`${translations[scene]||scene} ${count}`]
];
function translate(text) {
  const exact=translations[text];
  if(exact)return exact;
  for(const [pattern,replacement] of patterns) if(pattern.test(text))return text.replace(pattern,replacement);
  return text;
}
export function t(text) {return language==='en'?translate(String(text)):String(text);}
function processText(node) {
  const parent=node.parentElement;if(!parent||parent.closest(excluded + ',textarea'))return;
  const previous=sourceText.get(node);
  const current=node.nodeValue;
  const original=previous&&current===previous.rendered?previous.original:current;
  const trimmed=original.trim();const next=trimmed?original.replace(trimmed,t(trimmed)):original;
  sourceText.set(node,{original,rendered:next});if(current!==next)node.nodeValue=next;
}
function processElement(element) {
  if (element.tagName === 'OPTION' && !element.hasAttribute('value')) element.setAttribute('value', element.textContent);
  if(element.closest(excluded))return;
  const remembered=sourceAttributes.get(element)||{};
  for(const name of ['placeholder','aria-label','title']) {
    const current=element.getAttribute(name);if(current===null)continue;
    const previous=remembered[name];const original=previous&&previous.rendered===current?previous.original:current;
    const rendered=t(original);remembered[name]={original,rendered};if(current!==rendered)element.setAttribute(name,rendered);
  }
  sourceAttributes.set(element,remembered);
}
function render(root=document.documentElement) {
  if(root.nodeType===Node.TEXT_NODE){processText(root);return;}
  if(root.nodeType!==Node.ELEMENT_NODE)return;
  processElement(root);
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);
  let node;while((node=walker.nextNode()))node.nodeType===Node.TEXT_NODE?processText(node):processElement(node);
}
export function setLanguage(value) {
  language=value==='en'||value==='system'&&!navigator.language.toLowerCase().startsWith('zh')?'en':'zh-Hans';
  document.documentElement.lang=language;render();
  window.dispatchEvent(new CustomEvent('beanpod-language',{detail:language}));
}
const observer=new MutationObserver(changes=>{for(const change of changes){if(change.type==='characterData')render(change.target);else if(change.type==='attributes')processElement(change.target);else for(const node of change.addedNodes)render(node);}});
observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['placeholder','aria-label','title']});
const confirm=window.confirm.bind(window);window.confirm=message=>confirm(t(message));
const alert=window.alert.bind(window);window.alert=message=>alert(t(message));
window.beanpodI18n={t,setLanguage,get language(){return language;}};
async function reloadLanguage(){try {const preferences=location.pathname.endsWith('/settings.html')?await window.beanpod.getSettings():await window.beanpod.getAutomation();setLanguage(preferences.language||'system');}catch{setLanguage('system');}}
window.addEventListener('focus',reloadLanguage);
document.addEventListener('change',event=>{if(event.target.dataset.preference==='language')setLanguage(event.target.value);});
await reloadLanguage();
