import { liveCaptionRows } from './live-transcript-assist.mjs';
import { symbol } from './symbols.mjs';
export function stageClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  return total >= 3600 ? `${Math.floor(total / 3600)}:${String(minutes % 60).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}` : `${minutes}:${String(total % 60).padStart(2, '0')}`;
}
export function tidyText(text) {
  return text.replace(/[呃嗯额]+[，,、\s]*/gu, '').replace(/^[，,、。\s]+/u, '').replace(/。{2,}/gu, '。').replace(/[，,]{2,}/gu, '，').trim();
}
export function createRecordingStage(callbacks = {}, parent = document.body) {
  if (!document.querySelector('link[data-recording-stage]')) {
    const style = document.createElement('link'); style.rel = 'stylesheet'; style.href = new URL('./stage.css', import.meta.url).href; style.dataset.recordingStage = ''; document.head.append(style);
  }
  const stage = document.createElement('section');
  stage.id = 'recording-stage'; stage.hidden = true; stage.setAttribute('role', 'dialog'); stage.setAttribute('aria-modal', 'true'); stage.setAttribute('aria-label', '录音舞台');
  stage.innerHTML = `<header class="stage-top"><span class="stage-dot"></span><strong id="stage-status"></strong><span id="stage-source"></span><button id="stage-collapse" title="收起舞台，录音继续进行">${symbol('chevron.down')}收起</button></header>
    <div class="stage-body"><div class="stage-timer"><img src="${new URL('./assets/MiBox.png', import.meta.url).href}" alt=""><svg id="stage-remote" hidden viewBox="0 0 80 160" aria-label="小米遥控器"><rect x="15" y="3" width="50" height="154" rx="22" fill="currentColor"/><circle cx="40" cy="45" r="17" fill="var(--stage-bg,#faf9f7)"/><circle cx="40" cy="45" r="8" fill="currentColor"/><circle cx="40" cy="82" r="6" fill="var(--stage-bg,#faf9f7)"/><rect x="34" y="100" width="12" height="30" rx="6" fill="var(--stage-bg,#faf9f7)"/></svg><div class="stage-clock" aria-label="已录时长"><span id="stage-time">00:00</span><small id="stage-tenth">.0</small></div></div><canvas id="stage-wave" aria-label="正在录音的声音波形"></canvas><div id="stage-speaker" data-no-i18n></div><div id="stage-caption" data-no-i18n></div><small id="stage-assist-state" data-no-i18n></small><div id="stage-transcript" data-no-i18n hidden></div></div>
    <footer class="stage-controls"><button id="stage-mark">${symbol('flag.fill')}<span>标重点</span></button><button id="stage-pause">${symbol('pause.fill')}<span>暂停</span></button><span class="stage-spacer"></span><div class="stage-reading-controls" hidden><button id="stage-vocabulary" title="关键词纠错">关键词纠错</button><button id="stage-tidy" aria-pressed="false">去语气词</button><button id="stage-font-smaller" aria-label="字小一点">${symbol('textformat.size.smaller')}</button><button id="stage-font-larger" aria-label="字大一点">${symbol('textformat.size.larger')}</button><button id="stage-copy" aria-label="拷贝全部文字">${symbol('doc.on.doc')}</button></div><button id="stage-reading">${symbol('text.alignleft')}<span>全部文字</span></button><button id="stage-finish">${symbol('stop.fill')}<span>结束</span></button></footer>`;
  const dock = document.createElement('section'); dock.id = 'recording-dock'; dock.hidden = true; dock.setAttribute('aria-label', '录音控制');
  dock.innerHTML = `<span class="stage-dot"></span><button id="stage-reopen" title="展开录音舞台"><span id="stage-dock-time">00:00</span></button><canvas id="stage-dock-wave" aria-label="录音波形"></canvas><span id="stage-dock-status" hidden></span><button id="stage-dock-pause" aria-label="暂停录音">${symbol('pause.fill')}</button><button id="stage-dock-finish" aria-label="结束录音">${symbol('stop.fill')}<span>结束</span></button>`;
  parent.append(stage, dock);
  const el = id => parent.querySelector(`#${id}`);
  let model = {phase: 'idle', elapsed: 0, levels: [], marks: [], segments: [], sourceName: '', canPause: true, canMark: true, liveFontSize: 26, liveTidy: false};
  let reading = false, opened = false, previousFocus, frame, transcriptKey = '', position = 0, lastFrame = 0;
  const active = () => ['recording', 'paused', 'saving'].includes(model.phase);
  const invoke = async name => { try { await callbacks[name]?.(); } catch (error) { callbacks.onError?.(error); } };
  function visibility() { stage.hidden = !opened || !active(); dock.hidden = opened || !active(); }
  function collapse() { opened = false; visibility(); previousFocus?.focus?.(); void invoke('onCollapse'); }
  function open() { if (!active()) return; previousFocus = document.activeElement; opened = true; visibility(); el('stage-collapse').focus(); }
  el('stage-collapse').onclick = collapse; el('stage-reopen').onclick = open;
  el('stage-dock-wave').onclick = open; el('stage-dock-wave').tabIndex = 0; el('stage-dock-wave').setAttribute('role', 'button'); el('stage-dock-wave').setAttribute('aria-label', '回到录音舞台'); el('stage-dock-wave').onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } };
  for (const id of ['stage-pause', 'stage-dock-pause']) el(id).onclick = () => invoke(model.phase === 'paused' ? 'onResume' : 'onPause');
  for (const id of ['stage-finish', 'stage-dock-finish']) el(id).onclick = () => invoke('onFinish');
  el('stage-vocabulary').onclick = () => invoke('onVocabulary');
  el('stage-mark').onclick = () => invoke('onMark');
  el('stage-reading').onclick = () => { reading = !reading; render(); };
  const settings = values => { Object.assign(model, values); callbacks.onSettingsChange?.(values); render(); };
  el('stage-tidy').onclick = () => settings({liveTidy: !model.liveTidy});
  el('stage-font-smaller').onclick = () => settings({liveFontSize: Math.max(14, model.liveFontSize - 2)});
  el('stage-font-larger').onclick = () => settings({liveFontSize: Math.min(48, model.liveFontSize + 2)});
  el('stage-copy').onclick = async () => { try { await navigator.clipboard.writeText(liveCaptionRows(model.segments, model.liveTranscriptAssist !== false).map(segment => text(segment.text)).filter(Boolean).join('\n')); el('stage-copy').title = '已拷贝'; } catch (error) { callbacks.onError?.(error); } };
  const speakerName = segment => segment?.speaker == null ? '' : model.speakers?.[segment.speaker] || `说话人 ${Number(segment.speaker)+1}`;
  const text = value => model.liveTidy ? tidyText(value) : value;
  const assistState = segment => {
    if (model.liveTranscriptAssist === false) return '';
    const english = window.beanpodI18n?.language === 'en';
    return ({ pending: english ? 'Original · correction pending' : '原文 · 待纠错', draft: english ? 'Draft · revising recent captions' : '草稿 · 正在修订最近几段', confirmed: english ? 'Confirmed · fixed' : '已确认 · 不再改写' })[segment?.state] || '';
  };
  function render() {
    const isRemote = model.sourceKind === 'xiaomi';stage.querySelector('.stage-timer img').hidden=isRemote;el('stage-remote').toggleAttribute('hidden',!isRemote);
    const paused = model.phase === 'paused', saving = model.phase === 'saving';
    const level = paused ? 0 : Math.max(0, ...model.levels.slice(-3)); stage.style.setProperty('--stage-glow', String(.1 + .16 * level));
    stage.classList.toggle('stage-paused', paused); dock.classList.toggle('stage-paused', paused); stage.classList.toggle('stage-reading', reading);
    el('stage-status').textContent = saving ? '正在保存…' : paused ? '已暂停' : '正在录音';
    el('stage-dock-status').textContent = paused ? '已暂停' : '';
    el('stage-dock-status').hidden = !paused;
    dock.classList.toggle('stage-paused', paused);
    el('stage-source').textContent = model.sourceName;
    el('stage-time').textContent = el('stage-dock-time').textContent = stageClock(model.elapsed);
    el('stage-tenth').textContent = `.${Math.floor(Math.max(0, model.elapsed) * 10) % 10}`;
    el('stage-mark').hidden = !model.canMark; el('stage-mark').disabled = paused || saving;
    el('stage-mark').querySelector('span').textContent = `标重点${model.marks.length ? ` · ${model.marks.length}` : ''}`;
    for (const id of ['stage-pause', 'stage-dock-pause']) { el(id).hidden = !model.canPause; el(id).disabled = saving; el(id).innerHTML = symbol(paused ? 'play.fill' : 'pause.fill') + (id === 'stage-pause' ? `<span>${paused ? '继续' : '暂停'}</span>` : ''); el(id).setAttribute('aria-label', paused ? '继续录音' : '暂停录音'); }
    el('stage-finish').disabled = el('stage-dock-finish').disabled = saving;
    el('stage-reading').disabled = !model.segments.length && !reading;
    el('stage-reading').querySelector('span').textContent = reading ? '只看当前' : '全部文字';
    stage.querySelector('.stage-reading-controls').hidden = !reading;
    el('stage-tidy').setAttribute('aria-pressed', String(model.liveTidy));
    el('stage-transcript').hidden = !reading; el('stage-caption').hidden = reading;
    el('stage-speaker').textContent = speakerName(model.segments.at(-1));
    el('stage-speaker').hidden = reading || !el('stage-speaker').textContent;
    const rows = liveCaptionRows(model.segments, model.liveTranscriptAssist !== false);
    const spokenRows = rows.flatMap(segment => { const spoken = text(segment.text); return spoken ? [{ ...segment, spoken }] : []; });
    const current = spokenRows.at(-1);
    el('stage-caption').textContent = current?.spoken || (rows.length ? '' : model.note || '录音结束后会完整转写、整理成纪要。');
    el('stage-assist-state').textContent = current ? assistState(current) : '';
    el('stage-assist-state').hidden = reading || model.liveTranscriptAssist === false || !current?.state;
    el('stage-caption').classList.toggle('stage-has-caption', Boolean(model.segments.length));
    const key = JSON.stringify([model.segments, model.speakers, model.liveTidy, model.liveTranscriptAssist, model.liveFontSize, model.note, paused]);
    if (key !== transcriptKey) {
      transcriptKey = key; const transcript = el('stage-transcript'); transcript.replaceChildren(); transcript.style.fontSize = `${model.liveFontSize}px`;
      for (const segment of spokenRows) { const row = document.createElement('div'); row.className = 'stage-segment'; const time = document.createElement('time'); time.textContent = stageClock(segment.start); const words = document.createElement('span'); words.textContent = segment.spoken; const speaker = document.createElement('small'); speaker.className = 'stage-speaker-name'; speaker.textContent = speakerName(segment); row.dataset.segmentId = segment.id || ''; row.dataset.state = segment.state || ''; const state = document.createElement('small'); state.className = 'stage-assist-state'; state.textContent = assistState(segment); words.append(document.createElement('br'), state); if (segment.sources.length > 1 || segment.sources.some(source => source.clean && source.clean !== source.text)) {
          const details = document.createElement('details'); details.className = 'stage-originals';
          const summary = document.createElement('summary'); summary.textContent = window.beanpodI18n?.language === 'en' ? 'Original captions and timestamps' : '各段原文和时间点'; details.append(summary);
          for (const source of segment.sources) { const original = document.createElement('p'); original.textContent = `${stageClock(source.start)}  ${source.text}`; details.append(original); }
          words.append(details);
        }
        row.append(time, speaker, words); transcript.append(row); }
      const tail = document.createElement('p'); tail.textContent = paused ? '已暂停' : model.note || '在听…'; transcript.append(tail); transcript.scrollTop = transcript.scrollHeight;
    }
    visibility();
  }
  function wave(canvas, timestamp) {
    const {width, height} = canvas.getBoundingClientRect(); if (!width || !height) return;
    const ratio = devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) { canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio); }
    const dockWave=canvas.id==='stage-dock-wave', dockInk=dockWave?getComputedStyle(canvas).color:null;
    const ctx = canvas.getContext('2d'); ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, width, height);
    const paused = model.phase !== 'recording', right = width - 14, lead = position * 2, whole = Math.floor(lead), shift = (lead - whole) * 4;
    const first = (model.levelTotal ?? model.levels.length) - model.levels.length;
    for (let i = 0; i < width / 4 + 2; i++) {
      const x = right - i * 4 - shift; if (x < 0) break;
      const sample = (whole - i) / 2 - first, index = Math.floor(sample), fraction = sample - index;
      const a = model.levels[index] ?? .02, b = model.levels[index + 1] ?? a;
      const amplitude = Math.max(.02, Math.min(1, a + (b - a) * fraction * fraction * (3 - 2 * fraction)));
      const bar = Math.max(2, amplitude * height * .92), fade = Math.min(1, x / (width * .35));
      ctx.fillStyle = dockWave ? dockInk : '#f5edde'; ctx.globalAlpha=fade*(paused?.35:.9); ctx.fillRect(x-1,(height-bar)/2,2,bar);ctx.globalAlpha=1;
      if (!paused && model.levels.length && i < 10) { ctx.fillStyle = `rgba(244,63,94,${(1 - i / 10) * .85})`; ctx.fillRect(x - 1, (height - bar) / 2, 2, bar); }
    }
    ctx.fillStyle = '#fbbf24';
    for (const mark of model.marks) { const x = right - (model.elapsed - mark) * 80; if (x > 0 && x <= right) { ctx.fillRect(x - .75, 6, 1.5, height - 12); ctx.beginPath(); ctx.arc(x, 6, 4, 0, Math.PI * 2); ctx.fill(); } }
    ctx.fillStyle = paused ? '#f5edde66' : '#f43f5e'; ctx.beginPath(); ctx.arc(right + 8, height / 2, 4, 0, Math.PI * 2); ctx.fill();
  }
  function animate(now) {
    const dt = Math.min(.25, Math.max(0, (now - lastFrame) / 1000)); lastFrame = now;
    const target = model.levelTotal ?? model.levels.length;
    if (position > target || target - position > 40) position = Math.max(0, target - 3);
    if (model.phase === 'recording') { const lag = target - position; position = Math.min(target, position + dt * 10 * (lag > 5 ? 1 + Math.min(1.5, (lag - 5) / 6) : lag < 1.5 ? Math.max(.25, lag / 1.5) : 1)); }
    if (!stage.hidden) wave(el('stage-wave'), now); if (!dock.hidden) wave(el('stage-dock-wave'), now);
    frame = requestAnimationFrame(animate);
  }
  const keydown = event => {
    if (stage.hidden) return;
    if (event.key === 'Escape') { event.preventDefault(); collapse(); }
    if (event.key === 'Tab') { const buttons = [...stage.querySelectorAll('button')].filter(button => !button.disabled && button.getClientRects().length); const first = buttons[0], last = buttons.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); } }
  };
  document.addEventListener('keydown', keydown); frame = requestAnimationFrame(animate);
  return { update(next) { const wasActive = active(); model = {...model, ...next}; if (!active()) { if (opened && stage.contains(document.activeElement)) previousFocus?.focus?.(); opened = false; reading = false; } render(); if (!wasActive && active()) open(); }, open, collapse, isOpen: () => opened && active(), destroy() { cancelAnimationFrame(frame); document.removeEventListener('keydown', keydown); stage.remove(); dock.remove(); } };
}
