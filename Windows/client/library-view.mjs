export const scenes = { meeting: '会议', interview: '访谈', sales: '销售', talk: '沟通', call: '电话', media: '自媒体', conference: '大会', lesson: '课程', memo: '灵感', other: '其他' };
export const recordingDate = item => Number.isFinite(item.date) ? Date.UTC(2001, 0, 1) + item.date * 1000 : 0;
export function materialPlatform(item) {
  if (item.source == null) return '';
  const origin = item.origin?.split(' · ')[0].trim();
  if (origin) return origin;
  try { return new URL(item.source).hostname || '其他来源'; } catch { return '其他来源'; }
}
export function filterRecordings(items, filters, now = Date.now()) {
  const terms = filters.query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const result = items.filter(item => {
    const text = [item.title, item.transcript, item.summary, item.notes, ...(item.tags || []), ...(item.people || []), ...(item.speakers || [])].join(' ').toLocaleLowerCase();
    return terms.every(term => text.includes(term)) && (!filters.materialPlatform || materialPlatform(item) === filters.materialPlatform) && (!filters.scene || item.scene === filters.scene) && (!filters.origin || (item.origin || '密盒') === filters.origin) && (!filters.days || recordingDate(item) >= now - Number(filters.days) * 86400000) && (filters.processing !== 'pending' || !item.summary) && (filters.processing !== 'done' || Boolean(item.summary));
  });
  return result.sort(filters.sort === 'title' ? (a,b) => (a.title || '').localeCompare(b.title || '') : filters.sort === 'duration' ? (a,b) => (b.duration || 0) - (a.duration || 0) : filters.sort === 'oldest' ? (a,b) => recordingDate(a) - recordingDate(b) : (a,b) => recordingDate(b) - recordingDate(a));
}
export function dashboard(items, now = Date.now()) {
  const own = items.filter(item => item.source == null && item.origin !== '语音输入');
  const days = Array.from({ length: 14 }, (_, i) => { const date = new Date(now); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() - 13 + i); const end = new Date(date); end.setDate(end.getDate() + 1); return { date, seconds: own.filter(item => recordingDate(item) >= +date && recordingDate(item) < +end).reduce((sum,item) => sum + (item.duration || 0), 0) }; });
  return { count: own.length, seconds: own.reduce((sum,item) => sum + (item.duration || 0),0), week: own.filter(item => recordingDate(item) >= now - 7 * 86400000).length, days, scenes: Object.entries(scenes).map(([key,name]) => ({ key,name,count:own.filter(item => item.scene === key).length })), pending:own.filter(item => !item.summary && item.origin !== '语音输入').length };
}
export function installLibraryView(ui) {
  const { state, api, $, action, status, refresh, select, drawList } = ui;
  const overflow = document.createElement('details');
  overflow.className = 'native-overflow';
  const more = document.createElement('summary');
  more.textContent = '•••'; more.setAttribute('aria-label', '更多资料操作');
  const menu = document.createElement('div'); menu.id = 'detail-more'; menu.className = 'native-menu';
  const footer = document.querySelector('#editor .editor-heading footer');
  for (const id of ['export-note', 'export-format', 'export-text', 'export-audio']) menu.append($(id));
  overflow.append(more, menu); footer.append(overflow);
  const trashButton = $('trash-record'); trashButton.setAttribute('aria-label', '移到最近删除'); trashButton.title = '移到最近删除'; trashButton.textContent = '⌫';
  const processing = document.querySelector('.editor-content > .cloud-actions');
  const processingNote = processing.nextElementSibling;
  menu.append(processing, processingNote);
  const footerObserver = new MutationObserver(() => {
    for (const child of [...footer.children]) if (child !== overflow && !child.matches('[type="submit"], #toggle-star, #trash-record')) menu.append(child);
  });
  footerObserver.observe(footer, { childList: true });
  const organization = document.querySelector('.record-organization');
  const organizeMenu = document.createElement('details'); organizeMenu.className = 'native-overflow organize-menu';
  const organizeSummary = document.createElement('summary'); organizeSummary.textContent = '分类与标签';
  const organizeBody = document.createElement('div'); organizeBody.className = 'native-menu';
  for (const child of [...organization.children]) if (child.id !== 'record-tags') organizeBody.append(child);
  organizeMenu.append(organizeSummary, organizeBody); organization.append(organizeMenu);
  const listHeading = document.querySelector('.list-heading');
  listHeading.append($('batch-mode')); $('batch-mode').textContent = '选择';
  const listMore = document.createElement('details'); listMore.className = 'native-overflow list-overflow';
  const listSummary = document.createElement('summary'); listSummary.textContent = '•••'; listSummary.setAttribute('aria-label', '筛选与排序');
  const listMenu = document.createElement('div'); listMenu.className = 'native-menu';
  listMenu.append(document.querySelector('.type-filters'), $('material-platform-filter'), document.querySelector('.advanced-filters'));
  listMore.append(listSummary, listMenu); listHeading.append(listMore);
  document.addEventListener('click', event => {
    for (const node of document.querySelectorAll('.native-overflow[open]')) if (!node.contains(event.target)) node.open = false;
  });
  let segments = [], marks = [], speakers = [], loopIndex = null, segmentView = 'raw', waveform = null, waveID = null;
  const chosen = new Set();
  const dirty = () => { state.dirty = true; state.editRevision++; };
  const button = (text, fn) => { const element = document.createElement('button'); element.type = 'button'; element.textContent = text; element.onclick = fn; return element; };
  const guard = () => { if (state.dirty || state.saving) { status('请先保存更改。'); return false; } return true; };
  const filters = () => ({ query: $('search').value, scene: $('filter-scene').value, origin: state.route.kind === 'materials' ? '' : $('filter-origin').value, materialPlatform: state.route.kind === 'materials' ? $('filter-material-platform').value : '', days: $('filter-days').value, processing: $('filter-processing').value, sort: $('list-sort').value });
  for (const [key,name] of Object.entries(scenes)) { $('filter-scene').add(new Option(name,key)); $('record-scene').add(new Option(name,key)); }
  for (const id of ['filter-scene','filter-origin','filter-material-platform','filter-days','filter-processing','list-sort']) $(id).onchange = drawList;
  $('record-scene').onchange = dirty;
  $('personal-notes').oninput = dirty;
  $('batch-mode').onclick = () => { state.multiSelect = !state.multiSelect; chosen.clear(); drawList(); };
  $('batch-all').onclick = () => { for (const id of state.visibleIDs || []) chosen.add(id); drawList(); };
  $('batch-none').onclick = () => { chosen.clear(); drawList(); };
  async function batch(operation, value) {
    if (!guard() || !chosen.size || state.batchBusy) return;
    state.batchBusy = true;
    const ids = [...chosen];
    try {
      if (operation === 'trash') {
        if (!window.confirm(`将 ${ids.length} 条资料移到最近删除？7 天内可以恢复。`)) return;
        for (const id of ids) { await api.moveToTrash(id); chosen.delete(id); }
        if (ids.includes(state.selected?.id)) { state.selected = null; $('editor').hidden = true; $('empty').hidden = false; }
      } else if (operation === 'export') await api.exportMany(ids, $('export-format').value);
      else await api.batchOrganize(ids, operation, value);
      await refresh(); if (operation !== 'trash' && state.selected && ids.includes(state.selected.id)) await select(state.selected.id); status('批量操作已完成。');
    } finally { state.batchBusy = false; drawList(); }
  }
  $('batch-star').onclick = () => action(() => batch('star', true));
  $('batch-unstar').onclick = () => action(() => batch('star', false));
  $('batch-move').onclick = () => action(() => batch('move', $('batch-project').value || null));
  $('batch-trash').onclick = () => action(() => batch('trash'));
  $('batch-export').onclick = () => action(() => batch('export'));
  $('export-text').onclick = () => action(async () => { if (guard() && state.selected) await api.exportMany([state.selected.id], $('export-format').value); });
  $('trash-empty').onclick = () => action(async () => { if (state.trashBusy) return; state.trashBusy = true; try { const count = await api.emptyTrash(); status(`已彻底删除 ${count} 条资料。`); } finally { state.trashBusy = false; await ui.refreshTrash(); } });
  const tagDialog = $('tag-dialog');
  $('rename-tag-global').onclick = () => { $('tag-name').value = state.route.value; tagDialog.showModal(); };
  $('tag-cancel').onclick = () => tagDialog.close();
  $('tag-form').onsubmit = event => { event.preventDefault(); action(async () => { const old = state.route.value; const name = $('tag-name').value; await api.renameTag(old,name); state.route.value = name.replace(/^[#＃ \t\n]+|[#＃ \t\n]+$/g, '').normalize('NFC'); tagDialog.close(); await refresh(); }); };
  $('delete-tag-global').onclick = () => action(async () => { if (!window.confirm(`从全部资料移除标签「${state.route.value}」？录音会保留。`)) return; await api.deleteTag(state.route.value); state.route = { kind:'all' }; await refresh(); });
  const player = $('player');
  const seekAndPlay = time => action(async () => { player.currentTime = Math.max(0, time); await player.play(); });
  const skip = delta => seekAndPlay(Math.min(Number.isFinite(player.duration) ? Math.max(0, player.duration - .2) : Infinity, player.currentTime + delta));
  $('skip-back').textContent = '后退 15 秒'; $('skip-forward').textContent = '前进 15 秒';
  $('skip-back').onclick = () => skip(-15);
  $('skip-forward').onclick = () => skip(15);
  let playRate = 1, rateChanged = false;
  const applyRate = rate => { playRate = rate; $('play-speed').value = String(rate); player.playbackRate = rate; };
  void api.getAutomation().then(prefs => { if (!rateChanged && [0.5, .75, 1, 1.25, 1.5, 2].includes(prefs.playRate)) applyRate(prefs.playRate); }).catch(error => status(error.message));
  player.addEventListener('loadedmetadata', () => { player.playbackRate = playRate; });
  $('play-speed').onchange = () => action(async () => { rateChanged = true; applyRate(Number($('play-speed').value)); await api.setPlaybackRate(playRate); });
  async function persistMark(operation, time) {
    if (!state.selected) return;
    const id = state.selected.id;
    const saved = await api.playbackMark(id, operation, time);
    const item = state.items.find(item => item.id === id); if (item) item.marks = [...saved.marks];
    if (state.selected?.id === id) { marks = [...saved.marks]; state.selected.marks = [...saved.marks]; drawMarks(); }
    drawList();
  }
  $('add-mark').onclick = () => action(() => persistMark('add', player.currentTime || 0));
  $('stop-loop').onclick = () => { loopIndex = null; $('loop-status').textContent = ''; };
  player.addEventListener('timeupdate', () => {
    drawWaveform();
    if (loopIndex === null || !segments[loopIndex]) return;
    const start = segments[loopIndex].start;
    const end = segments[loopIndex].end ?? segments[loopIndex+1]?.start ?? player.duration;
    if (Number.isFinite(end) && end > start && player.currentTime >= end) player.currentTime = start;
  });
  player.addEventListener('ended', () => { if (loopIndex !== null && segments[loopIndex]) { player.currentTime = segments[loopIndex].start; action(() => player.play()); } });
  const wave = $('play-waveform');
  function drawWaveform() {
    wave.hidden = !waveform;
    if (!waveform) return;
    const width = wave.clientWidth || 600, height = 72, ratio = devicePixelRatio || 1;
    wave.width = width * ratio; wave.height = height * ratio;
    const context = wave.getContext('2d'); context.scale(ratio, ratio);
    const style = getComputedStyle(wave), progress = player.currentTime / waveform.duration;
    for (let index = 0; index < waveform.peaks.length; index++) {
      const x = index / waveform.peaks.length * width, h = Math.max(2, waveform.peaks[index] * 60);
      context.fillStyle = index / waveform.peaks.length <= progress ? style.getPropertyValue('--rose') : style.getPropertyValue('--muted');
      context.fillRect(x, (height-h)/2, Math.max(1,width/waveform.peaks.length-1), h);
    }
    context.fillStyle = '#d48b00';
    for (const mark of marks) { const x = mark / waveform.duration * width; context.fillRect(x-1,4,2,64); context.beginPath(); context.arc(x,6,4,0,Math.PI*2); context.fill(); }
    context.fillStyle = style.getPropertyValue('--rose'); context.fillRect(progress*width,0,2,height);
    wave.setAttribute('aria-valuemax',String(waveform.duration));wave.setAttribute('aria-valuenow',String(player.currentTime));
  }
  wave.onclick = event => { if (waveform) seekAndPlay(Math.max(0, Math.min(waveform.duration, (event.clientX-wave.getBoundingClientRect().left)/wave.clientWidth*waveform.duration))); };
  wave.onkeydown = event => { if (!waveform || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return; event.preventDefault(); if (event.key === 'Home') seekAndPlay(0); else if (event.key === 'End') seekAndPlay(Math.max(0, waveform.duration - .2)); else skip(event.key === 'ArrowRight' ? 15 : -15); };
  new ResizeObserver(drawWaveform).observe(wave);
  async function loadWaveform(item) {
    waveID = item.id; waveform = null; drawWaveform(); $('waveform-status').textContent = item.audioAvailable ? '正在读取波形…' : '';
    if (!item.audioAvailable) return;
    try { const result = await api.waveform(item.id); if (waveID !== item.id) return; waveform = result; $('waveform-status').textContent = ''; drawWaveform(); }
    catch(error) { if (waveID === item.id) $('waveform-status').textContent = '波形不可用：' + error.message; }
  }
  function drawMarks() {
    drawWaveform();
    $('play-marks').replaceChildren();
    for (const [index,time] of marks.entries()) {
      const chip = document.createElement('span'); chip.className = 'mark-chip';
      chip.append(button(`重点 ${time.toFixed(1)} 秒`, () => seekAndPlay(Math.max(0, time - 2))), button('×', () => action(() => persistMark('remove', time))));
      chip.firstChild.dataset.time = String(time);
      chip.lastChild.setAttribute('aria-label', `移除重点 ${index+1}`); $('play-marks').append(chip);
    }
  }
  function drawSegments() {
    $('segment-list').replaceChildren(); $('segment-editor').hidden = !segments.length;
    $('transcript').readOnly = segments.length > 0;
    $('segment-hint').hidden = !segments.length;
    for (const [index,segment] of segments.entries()) {
      const row = document.createElement('section'); row.className = 'segment-row';
      const start = document.createElement('input'); start.type = 'number'; start.min = '0'; start.step = '0.1'; start.value = segment.start; start.setAttribute('aria-label', `第 ${index+1} 句开始秒数`);
      const speaker = document.createElement('select'); speaker.setAttribute('aria-label', `第 ${index+1} 句说话人`); speaker.add(new Option('未标记',''));
      for (let i = 0; i < Math.max(speakers.length, ...segments.map(s => (s.speaker ?? -1) + 1), 2); i++) speaker.add(new Option(speakers[i] || `说话人 ${i+1}`, String(i)));
      speaker.value = segment.speaker == null ? '' : String(segment.speaker);
      const text = document.createElement('textarea'); text.value = segmentView === 'clean' ? segment.clean ?? segment.text : segment.text; text.setAttribute('aria-label', `第 ${index+1} 句文字`);
      const change = () => { segments[index] = { ...segments[index], start: Number(start.value), speaker: speaker.value === '' ? null : Number(speaker.value) }; if (segmentView === 'clean') segments[index].clean = text.value; else { segments[index].text = text.value; if (text.value !== segment.text) delete segments[index].clean; } $('transcript').value = segments.map(s => s.text).join('\n'); dirty(); };
      start.oninput = speaker.onchange = text.oninput = change;
      row.append(start, speaker, button('定位', () => { player.currentTime = segments[index].start; }), button('单句循环', () => { loopIndex = index; player.currentTime = segments[index].start; $('loop-status').textContent = `循环第 ${index+1} 句`; action(() => player.play()); }), text);
      $('segment-list').append(row);
    }
    $('speaker-names').value = speakers.join('\n');
  }
  $('segment-version').onchange = () => { segmentView = $('segment-version').value; drawSegments(); };
  $('speaker-names').oninput = () => { speakers = $('speaker-names').value.split('\n'); dirty(); };
  return {
    filter(items) {
      const current = filters();
      if (current.materialPlatform && !items.some(item => materialPlatform(item) === current.materialPlatform)) current.materialPlatform = '';
      return filterRecordings(items,current);
    },
    row(button, item) {
      if (!state.multiSelect) return;
      button.classList.toggle('batch-selected', chosen.has(item.id));
      button.setAttribute('aria-pressed', String(chosen.has(item.id)));
      const check = document.createElement('span'); check.textContent = chosen.has(item.id) ? '☑' : '☐'; check.className = 'selection-box'; button.prepend(check);
      button.onclick = () => { chosen.has(item.id) ? chosen.delete(item.id) : chosen.add(item.id); drawList(); };
    },
    list() {
      const platform = $('filter-material-platform').value;
      $('filter-material-platform').replaceChildren(new Option('所有平台',''), ...[...new Set(state.items.filter(item => item.source != null).map(materialPlatform))].map(value => new Option(value,value)));
      $('filter-material-platform').value = platform;
      $('material-platform-filter').hidden = state.route.kind !== 'materials';
      $('filter-origin').closest('label').hidden = state.route.kind === 'materials';
      $('sidebar-material-count').textContent = state.items.filter(item => item.source != null).length;
      for (const id of chosen) if (!state.items.some(item => item.id === id)) chosen.delete(id);
      $('batch-bar').hidden = !state.multiSelect; $('batch-mode').textContent = state.multiSelect ? '完成' : '选择'; $('batch-count').textContent = `已选 ${chosen.size} 条`;
      $('batch-project').replaceChildren(new Option('未归类',''),...state.projects.map(p => new Option(p.name,p.id)));
      $('tag-actions').hidden = state.route.kind !== 'tag';
      const origin = $('filter-origin').value; $('filter-origin').replaceChildren(new Option('所有来源',''),...[...new Set(state.items.map(item => item.origin || '密盒'))].map(value => new Option(value,value))); $('filter-origin').value = origin;
      for (const control of $('batch-bar').querySelectorAll('button')) control.disabled = Boolean(state.batchBusy);
    },
    overview() {
      const stats = dashboard(state.items);
      $('overview-stats').textContent = `${stats.count} 条记录 · ${(stats.seconds / 3600).toFixed(1)} 小时 · 近 7 天 ${stats.week} 条`;
      $('overview-trend').replaceChildren();
      const top = Math.max(1,...stats.days.map(day => day.seconds));
      for (const day of stats.days) { const cell = document.createElement('div'); const meter = document.createElement('meter'); meter.min = 0; meter.max = top; meter.value = day.seconds; const label = document.createElement('small'); label.textContent = `${day.date.getMonth()+1}/${day.date.getDate()} · ${Math.round(day.seconds / 60)} 分`; cell.append(meter,label); $('overview-trend').append(cell); }
      $('overview-scenes').replaceChildren();
      for (const scene of stats.scenes.filter(s => s.count)) $('overview-scenes').append(button(`${scene.name} ${scene.count}`, () => { $('filter-scene').value = scene.key; ui.showLibrary(); drawList(); }));
      if (!$('overview-scenes').childElementCount) $('overview-scenes').textContent = '整理后会在这里显示场景分布';
      $('overview-queue').textContent = `待整理 ${stats.pending} 条 · ${state.cloudBusy ? '正在处理' : '空闲'}`;
    },
    selection(item) { document.querySelector('.player-dock').hidden = !item.audioAvailable; void loadWaveform(item); segments = structuredClone(item.segments || []); marks = [...(item.marks || [])]; speakers = [...(item.speakers || [])]; loopIndex = null; $('loop-status').textContent = ''; $('personal-notes').value = item.notes || ''; $('record-scene').value = item.scene || ''; drawSegments(); drawMarks(); },
    patch() { return { ...(segments.length ? { segments, speakers } : {}), notes: $('personal-notes').value, scene: $('record-scene').value || null, sceneLocked: Boolean($('record-scene').value) }; }
  };
}
