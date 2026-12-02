import {symbol} from './symbols.mjs';

export function installDictationHistory(ui,work) {
  if(!document.querySelector('link[data-dictation-style]')){const link=document.createElement('link');link.rel='stylesheet';link.href=new URL('./dictation.css',import.meta.url).href;link.dataset.dictationStyle='';document.head.append(link);}
  const $=ui.$, nav=document.createElement('button');
  nav.id='show-dictation';nav.innerHTML='<span aria-hidden="true">'+symbol('keyboard')+'</span><span>语音输入</span><span class="badge"></span>';
  $('show-trash').before(nav);
  const page=document.createElement('section');
  page.id='dictation-history-page';page.className='dictation-history';page.hidden=true;
  page.innerHTML='<div class="dictation-content"><header><div><h1>语音输入</h1><p id="dictation-instructions"></p></div><label class="dictation-search-box">'+'<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="m13 13 4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>'+'<input type="search" id="dictation-search" placeholder="搜说过的话" aria-label="搜说过的话"><button id="dictation-clear-search" aria-label="清空搜索" hidden>×</button></label></header><div class="dictation-source-row"><div><p id="dictation-source"></p><p class="dictation-source-help">在侧栏的「声音来源」中切换。使用这台电脑无需连接密盒；选「电脑里的声音」可转写正在播放的人声。</p></div><div class="dictation-entry-actions"><button id="dictation-try" title="试说 5 秒" aria-label="试说 5 秒">'+symbol('mic')+'</button><button id="dictation-settings" title="语音输入设置" aria-label="语音输入设置">'+symbol('gearshape')+'</button></div></div><div id="dictation-days"></div><p id="dictation-retention-note"></p></div>';

  $('overview').after(page);
  const primary=[$('overview'),document.querySelector('.workspace'),$('trash-panel'),$('knowledge-page')];
  function hide() { if(page.hidden)return;page.hidden=true;nav.classList.remove('nav-selected');page.querySelectorAll('audio').forEach(player=>player.pause()); }
  const observer=new MutationObserver(()=>{if(primary.some(p=>p&&!p.hidden))hide();});
  primary.filter(Boolean).forEach(p=>observer.observe(p,{attributes:true,attributeFilter:['hidden']}));
  let rows=[],generation=0,currentStatus={},retentionDays=30;
  const control=(text,fn)=>{
    const b=document.createElement('button');b.textContent=text;b.type='button';b.onclick=()=>ui.action(fn);return b;
  };
  function draw() {
    const target=$('dictation-days'),query=$('dictation-search').value.trim().toLocaleLowerCase();
    $('dictation-clear-search').hidden=!query;
    const matching=rows.filter(row=>[row.transcript,row.typedInto].some(str=>typeof str==='string'&&str.toLocaleLowerCase().includes(query)));
    target.querySelectorAll('audio').forEach(audio=>audio.pause());target.replaceChildren();
    $('dictation-retention-note').textContent=retentionDays>0&&rows.length?'原声保留 '+retentionDays+' 天，文字一直留着。可以在设置里改。':'';
    if(!matching.length){
      const empty=document.createElement('div');empty.className='dictation-empty';empty.innerHTML=symbol('keyboard');const title=document.createElement('h2'),note=document.createElement('p');title.textContent=query?'没找到「'+$('dictation-search').value.trim()+'」':'还没有语音输入';note.textContent=query?'换个词试试。':currentStatus.enabled?'按住快捷键录下所选来源的声音，松开后文字会打进当前的软件，也会记在这里。':'语音输入还没打开，可以在 设置 → 语音输入 里打开。';empty.append(title,note);target.append(empty);return;
    }
    let previous,group;
    const today=new Date();today.setHours(0,0,0,0);const yesterday=new Date(today);yesterday.setDate(yesterday.getDate()-1);
    for(const row of matching){
      const when=new Date(Date.UTC(2001,0,1)+(Number(row.date)||0)*1000),day=when>=today?'今天':when>=yesterday?'昨天':when.toLocaleDateString(document.documentElement.lang,{month:'numeric',day:'numeric',weekday:'short'});
      if(day!==previous){const section=document.createElement('section'),h=document.createElement('h2');section.className='dictation-day';h.textContent=day;group=document.createElement('div');group.className='dictation-group';section.append(h,group);target.append(section);previous=day;}
      const card=document.createElement('article'),time=document.createElement('time'),divider=document.createElement('span'),body=document.createElement('div'),meta=document.createElement('small'),line=document.createElement('p'),actions=document.createElement('div');
      card.dataset.recordId=row.id;time.textContent=when.toLocaleTimeString(document.documentElement.lang,{hour:'2-digit',minute:'2-digit'});time.dateTime=when.toISOString();divider.className='dictation-row-divider';body.className='dictation-row-body';line.dataset.noI18n='';line.textContent=row.transcript||'';
      meta.dataset.noI18n='';meta.textContent=[row.typedInto?'打进了 '+row.typedInto:'',row.textOnly?'原声已清理':row.duration>0?Math.max(1,Math.round(row.duration))+' 秒':''].filter(Boolean).join(' · ')||'语音输入';body.append(line,meta);actions.className='dictation-row-actions';
      const icon=(name,label,fn)=>{const b=control('',fn);b.innerHTML=symbol(name);b.title=label;b.setAttribute('aria-label',label);return b;};
      if(!row.textOnly){
        const audio=document.createElement('audio');audio.hidden=true;audio.preload='none';audio.src='beanpod://audio/'+row.id;audio.setAttribute('aria-label','回听原声');
        const play=icon('play.fill','播放原声',async()=>{if(audio.paused){page.querySelectorAll('audio').forEach(other=>{if(other!==audio)other.pause();});await audio.play();}else audio.pause();});
        const playing=()=>{play.innerHTML=symbol(audio.paused?'play.fill':'pause.fill');play.title=audio.paused?'播放原声':'暂停';play.setAttribute('aria-label',play.title);};audio.onplay=playing;audio.onpause=playing;audio.onended=playing;actions.append(audio,play);
      }
      actions.append(icon('doc.on.doc','拷贝',async()=>{await navigator.clipboard.writeText(row.transcript||'');ui.status('已拷贝');}));
      const more=document.createElement('details'),summary=document.createElement('summary'),menu=document.createElement('div');more.className='dictation-more';summary.innerHTML='<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="10" r="1.5"/><circle cx="10" cy="10" r="1.5"/><circle cx="16" cy="10" r="1.5"/></svg>';summary.title='更多操作';summary.setAttribute('aria-label','更多操作');menu.className='dictation-row-menu';
      menu.append(control('转成录音',async()=>{more.open=false;await work.invoke('promoteDictation',row.id);await ui.refresh(row.id);}),control('删除',async()=>{if(!confirm('把这条语音输入移入最近删除？'))return;await ui.api.moveToTrash(row.id);await reload();}));more.append(summary,menu);actions.append(more);card.append(time,divider,body,actions);group.append(card);
    }
  }
  async function reload(){
    const seq=++generation;
    const [items,status,prefs]=await Promise.all([work.invoke('dictationHistory'),work.invoke('dictation','status'),ui.api.getAutomation()]);
    if(seq!==generation)return;
    currentStatus=status;retentionDays=prefs.dictationRetentionDays;
    rows=items.sort((a,b)=>(b.date||0)-(a.date||0));
    nav.querySelector('.badge').textContent=rows.length;
    const key=status.shortcut?.replace('CommandOrControl',navigator.platform.includes('Mac')?'Command':'Ctrl');
    $('dictation-instructions').textContent=status.error || (status.mode==='toggle'?'按 '+key+' 录下所选来源的声音，再按一次后文字打进当前的软件，同时记在这里。不进录音列表，也不做 AI 整理。':'按住'+key+'录下所选来源的声音，松开后文字打进当前的软件，同时记在这里。不进录音列表，也不做 AI 整理。');
    const sourceLabel=($('capture-source').selectedOptions[0]?.textContent||'').replace(/^自动\s*[·・]\s*/, '');
    $('dictation-source').innerHTML=symbol('mic');$('dictation-source').append(document.createTextNode('声音来源：'+sourceLabel));
    if(!page.hidden)draw();
  }
  async function open(recordId) {
    primary.filter(Boolean).forEach(p=>{p.hidden=true;});
    document.querySelectorAll('.sidebar-nav .nav-selected').forEach(n=>n.classList.remove('nav-selected'));
    if(recordId!=null)$('dictation-search').value='';
    $('player').pause();page.hidden=false;nav.classList.add('nav-selected');await reload();
    if(recordId!=null){
      const card=page.querySelector('article[data-record-id="'+CSS.escape(String(recordId))+'"]');
      if(card){card.tabIndex=-1;card.focus();card.scrollIntoView({block:'nearest'});}
    }
  }
  nav.onclick=()=>ui.action(async()=>{if(ui.allowDiscard())await open();});
  $('dictation-settings').onclick=()=>ui.action(()=>ui.api.openSettings('dictation'));
  $('dictation-try').onclick=()=>ui.action(()=>work.invoke('dictation','trial'));
  $('dictation-search').oninput=draw;
  $('dictation-clear-search').onclick=()=>{$('dictation-search').value='';draw();$('dictation-search').focus();};
  $('capture-source').addEventListener('change',()=>{if(!page.hidden)void reload().catch(e=>ui.status(e.message));});
  document.addEventListener('beanpod-library-changed',()=>void reload().catch(e=>ui.status(e.message)));
  window.addEventListener('focus',()=>{if(!page.hidden)void reload().catch(e=>ui.status(e.message));});
  void reload().catch(e=>ui.status(e.message));
  return open;
}
