import { deviceFileIdentity } from './device-file-identity.mjs';
import './i18n.mjs';
import { installWiFiControls } from './wifi-controls.mjs';
import { installGetSeed } from './getseed.mjs';
import { installXiaomiControls } from './xiaomi-controls.mjs';
import { installLibraryView, materialPlatform, recordingDate, scenes } from './library-view.mjs';
import { transcriptMark, transcriptRunOf } from './transcript-run.mjs';
import { sceneSymbol, spokenDuration } from './dashboard-stats.mjs';
import { appendInlineMarkdown, formatRecordingMarkdown } from './recording-markdown.mjs';
import { installRecording } from './recording.mjs';
import { symbol } from './symbols.mjs';
import { WebBluetoothBridge } from './bridge/renderer.mjs';
const api = window.beanpod;
const $ = id => document.getElementById(id);
const state = { detail: 'transcript', trashBusy: false, route: { kind: 'all' }, projects: [], tags: [], organizationBusy: false, projectDialog: null, quick: 'all', starBusy: false, todoBusy: false, saving: false, editRevision: 0, cloudBusy: false, transcribingId: null, speakerPhase: '', items: [], selected: null, dirty: false, filter: 'all' };

for (const element of document.querySelectorAll('[data-symbol]')) element.innerHTML = symbol(element.dataset.symbol);
function status(message) { $('status').textContent = message; }
let leaving = false;
window.addEventListener('beforeunload', () => { leaving = true; });
async function action(fn) { try { await fn(); } catch (error) { if (!leaving) status(`操作失败：${error.message}`); } }
function discard() { return !state.dirty || window.confirm('有未保存的更改。是否放弃这些更改？'); }
let libraryView;
let pendingSave;
const quickFilters = {
  all: { matches: () => true, empty: '暂无资料' },
  starred: { matches: item => item.starred === true, empty: '还没有星标的录音。打开一条记录，点右上角的星。' },
  todos: { matches: item => (item.todos || []).some(todo => !todo.done), empty: '没有还没做完的待办。' },
  marked: { matches: item => (item.marks || []).length > 0, empty: '没有带重点标记的录音。' },
};
const secondsOf = item => Math.max(0, Number.isFinite(item.duration) ? item.duration : 0);
const dateText = (date, options) => new Date(date).toLocaleString(window.beanpodI18n?.language || undefined, options);
function dayLabel(date, today, yesterday) {
  if (!date) return '未注明日期';
  const day = new Date(date).toDateString();
  if (day === today) return '今天';
  if (day === yesterday) return '昨天';
  return dateText(date, { month: 'long', day: 'numeric', weekday: 'short' });
}

function drawRecordMetadata(item) {
  const target = $('meta');
  target.replaceChildren();
  const badge = (icon, text) => {
    const part = document.createElement('span');
    part.className = 'record-meta-badge';
    part.innerHTML = icon;
    part.append(document.createTextNode(text));
    return part;
  };
  const origin = item.origin || (item.textOnly ? '笔记' : '录音');
  const originIcon = item.textOnly ? 'doc.text' : item.source ? 'link' :
    /麦克风|microphone/i.test(origin) ? 'mic' : /密盒/.test(origin) ? 'headphones' : 'waveform';
  target.append(badge(item.textOnly ? symbol('doc.text') : sceneSymbol(item.scene),
    scenes[item.scene] || (item.textOnly ? '笔记' : '其他')));
  target.append(badge(symbol(originIcon), origin));
  const date = recordingDate(item);
  const details = document.createElement('span');
  details.className = 'record-meta-date';
  const caption = [
    date && dateText(date, { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    !item.textOnly && spokenDuration(secondsOf(item)),
  ].filter(Boolean).join(' · ');
  details.textContent = caption ? '· ' + caption : '';
  target.append(details);
  const mark = transcriptMark(item, state.transcribingId === item.id);
  if (mark) target.append(badge(symbol('waveform'), mark));
  if (transcriptRunOf(item) && item.summary) {
    const note = document.createElement('span');
    note.className = 'record-meta-date';
    note.textContent = '这份纪要是按未完成的文字稿整理的。';
    target.append(note);
  }
}

function drawList() {
  const query = $('search').value.toLocaleLowerCase();
  const filtered = (libraryView ? libraryView.filter(state.items) : state.items).filter(item => (state.filter === 'all' || (state.filter === 'note' ? item.textOnly : !item.textOnly)) && quickFilters[state.quick].matches(item) && routeMatches(item));
  state.visibleIDs = filtered.map(item => item.id);
  $('count').textContent = `${filtered.length} 条`; $('sidebar-count').textContent = state.items.filter(item => item.source == null && item.origin !== '语音输入').length;
  const list = $('list');
  list.replaceChildren();
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const groups = new Map();
  const chronological = ['newest', 'oldest'].includes($('list-sort').value);
  for (const item of filtered) {
    const date = recordingDate(item);
    const key = chronological && date ? new Date(date).toDateString() : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const items of groups.values()) {
    if (chronological) {
      const heading = document.createElement('div'); heading.className = 'list-date';
      const label = document.createElement('span');
      label.textContent = dayLabel(recordingDate(items[0]), today.toDateString(), yesterday.toDateString());
      const count = document.createElement('span');
      const seconds = items.reduce((sum, item) => sum + (item.textOnly ? 0 : secondsOf(item)), 0);
      count.textContent = `${items.length} 条${seconds ? ' · ' + spokenDuration(seconds) : ''}`;
      heading.append(label, count); list.append(heading);
    }
    for (const item of items) {
      const date = recordingDate(item);
      const button = document.createElement('button'); button.className = item.id === state.selected?.id ? 'selected' : '';
      button.setAttribute('aria-pressed', String(item.id === state.selected?.id));
      button.dataset.noI18n = '';
      const icon = document.createElement('span'); icon.className = 'row-icon'; icon.innerHTML = item.textOnly ? symbol('doc.text') : sceneSymbol(item.scene); icon.setAttribute('aria-hidden', 'true');
      const copy = document.createElement('span'); copy.className = 'row-copy';
      const title = document.createElement('strong'); title.textContent = item.title || '未命名';
      const top = document.createElement('span'); top.className = 'row-top'; top.append(title);
      if (item.marks?.length) {
        const flags = document.createElement('span'); flags.className = 'row-flag';
        flags.innerHTML = symbol('flag.fill'); flags.append(document.createTextNode(String(item.marks.length))); top.append(flags);
      }
      const details = document.createElement('span'); details.className = 'row-context';
      const origin = document.createElement('span'); origin.className = 'row-origin';
      origin.textContent = item.origin || (item.textOnly ? '笔记' : '录音');
      const meta = document.createElement('small');
      const seconds = secondsOf(item);
      const length = `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
      meta.textContent = [date && dateText(date, { hour: '2-digit', minute: '2-digit' }),
        !item.textOnly && length, scenes[item.scene]].filter(Boolean).join(' · ');
      details.append(origin, meta);
      const mark = transcriptMark(item, state.transcribingId === item.id);
      if (mark) { const tag = document.createElement('span'); tag.className = 'row-tag'; tag.textContent = mark; details.append(tag); }
      for (const value of (item.tags || []).slice(0, 2)) {
        const tag = document.createElement('span'); tag.className = 'row-tag'; tag.textContent = value; details.append(tag);
      }
      copy.append(top, details);
      button.append(icon, copy); button.onclick = () => action(() => select(item.id)); libraryView?.row(button, item); list.append(button);
    }
  }
  if (!filtered.length) { const empty = document.createElement('p'); empty.className = 'list-empty'; empty.textContent = query || state.filter !== 'all' ? '没有匹配的资料。' : quickFilters[state.quick].empty; $('list').append(empty); }
  drawOverview();
  drawOrganization(); libraryView?.list();
}
async function refresh(id) {
  const [items, organization] = await Promise.all([api.list(), api.organization()]);
  state.items = items;
  const current = items.find(item => item.id === state.selected?.id);
  if (current) for (const field of ['project', 'tags', 'tagsEdited', 'starred', 'todos']) state.selected[field] = current[field];
  state.projects = organization.projects; state.tags = organization.tags;
  drawList(); if (id !== undefined && !state.dirty && !state.saving) await select(id, true);
  document.dispatchEvent(new CustomEvent('beanpod-library-changed'));
}
async function select(id, force = false) {
  if (state.trashBusy) { status('正在处理最近删除，请稍候。'); return; }
  if (!force && !discard()) return;
  const revision = state.editRevision;
  const item = await api.get(id);
  if (state.editRevision !== revision) { status('编辑内容已变化，请保存后再打开记录。'); return; }
  showItem(item);
}
function showItem(item) {
  if (state.route.kind === 'all' && item.source != null) state.route = { kind: 'materials' };
  else if (state.route.kind === 'materials' && item.source == null) state.route = { kind: 'all' };
  if (state.route.kind === 'materials' && $('filter-material-platform').value !== materialPlatform(item)) $('filter-material-platform').value = '';
  showLibrary();
  if (state.selected?.id !== item.id) state.detail = item.summary ? 'summary' : 'transcript';
  state.selected = item; state.dirty = false; state.editRevision++;
  $('empty').hidden = true; $('editor').hidden = false; $('title').value = item.title || ''; $('transcript').value = item.transcript || '';
  drawRecordMetadata(item);
  $('player').pause(); $('player').removeAttribute('src'); $('player').hidden = !item.audioAvailable; $('export-audio').hidden = !item.audioAvailable;
  if (item.audioAvailable) $('player').src = `beanpod://audio/${item.id}`;
  $('player').load(); libraryView?.selection(item); document.dispatchEvent(new CustomEvent('beanpod-selection', { detail: item.id })); drawList(); drawAnalysis(item); drawStar(); drawRecordOrganization(); $('transcribe').disabled = state.cloudBusy || !item.audioAvailable;
}
function applySelectedUpdate(item) {
  if (!item || item.id !== state.selected?.id || state.dirty) return;
  state.selected = { ...state.selected, ...item, translation: item.translation, study: item.study };
  $('title').value = state.selected.title || '';
  $('transcript').value = state.selected.transcript || '';
  drawRecordMetadata(state.selected);
  libraryView.update(state.selected);
  drawAnalysis(state.selected);
  drawStar();
  drawRecordOrganization();
}
async function imported(fn) { if (state.trashBusy) return; if (!discard()) return; const revision = state.editRevision; const item = await fn(); if (item) { if (state.editRevision === revision) state.dirty = false; await refresh(item.id); if (!item.textOnly || item.transcript?.trim()) document.dispatchEvent(new CustomEvent('beanpod-imported', { detail: item.textOnly ? item : { ...item, process: true } })); status('已保存到本地资料库。'); } }
$('search').oninput = drawList;
for (const button of document.querySelectorAll('[data-quick]')) button.onclick = () => {
  state.quick = button.dataset.quick;
  for (const option of document.querySelectorAll('[data-quick]')) { const active = option === button; option.classList.toggle('active', active); option.setAttribute('aria-pressed', String(active)); }
  drawList();
};
function drawStar() {
  const starred = state.selected?.starred === true;
  $('toggle-star').innerHTML = symbol(starred ? 'star.fill' : 'star');
  $('toggle-star').setAttribute('aria-pressed', String(starred));
  $('toggle-star').setAttribute('aria-label', starred ? '取消星标' : '添加星标');
  $('toggle-star').title = starred ? '取消星标' : '添加星标';
  $('toggle-star').disabled = state.starBusy;
}
$('toggle-star').onclick = () => action(async () => {
  if (state.starBusy || !state.selected) return;
  if (state.dirty || state.saving) { status('请先保存更改，再更新星标。'); return; }
  const id = state.selected.id; state.starBusy = true; drawStar();
  try {
    const saved = await api.toggleStar(id);
    if (state.selected?.id === id) state.selected = { ...state.selected, starred: saved.starred };
    await refresh(); status(saved.starred ? '已添加星标。' : '已取消星标。');
  } finally { state.starBusy = false; drawStar(); }
});
for (const button of document.querySelectorAll('[data-filter]')) button.onclick = () => {
  state.filter = button.dataset.filter;
  for (const option of document.querySelectorAll('[data-filter]')) { const active = option === button; option.classList.toggle('active', active); option.setAttribute('aria-pressed', String(active)); }
  drawList();
};
$('show-device').onclick = () => { $('device-panel').open = true; $('device-panel').scrollIntoView({ block: 'start' }); $('device-panel').querySelector('summary').focus(); };
$('show-settings').onclick = () => action(() => api.openSettings());
$('model-settings').onclick = () => action(() => api.openSettings('models'));
function showLibrary() {
  $('trash-panel').hidden = true; $('show-trash').classList.remove('nav-selected');
  $('overview').hidden = true; $('overview-recent').replaceChildren(); $('overview-todos').replaceChildren(); document.querySelector('.workspace').hidden = false;
  $('show-library').classList.toggle('nav-selected', state.route.kind === 'all'); $('show-overview').classList.remove('nav-selected');
  $('show-materials').classList.toggle('nav-selected', state.route.kind === 'materials');
}
$('show-library').onclick = () => { state.route = { kind: 'all' }; showLibrary(); drawList(); $('device-panel').open = false; $('search').focus(); };
$('show-materials').onclick = () => { state.route = { kind: 'materials' }; showLibrary(); drawList(); $('device-panel').open = false; $('search').focus(); };
$('show-overview').onclick = () => {
  $('trash-panel').hidden = true; $('show-trash').classList.remove('nav-selected');
  $('overview').hidden = false; document.querySelector('.workspace').hidden = true;
  $('device-panel').open = false;
  $('show-materials').classList.remove('nav-selected');
  $('show-overview').classList.add('nav-selected'); $('show-library').classList.remove('nav-selected'); drawOverview(); drawOrganization();
};
$('overview-record').onclick = () => $('record').click();
$('overview-import').onclick = () => $('import-audio').click();
function drawOverview() {
  if ($('overview').hidden) return;
  const notes = state.items.filter(item => item.textOnly).length;
  $('overview-stats').textContent = `${state.items.length - notes} 段音频 · ${notes} 篇笔记 · 保存在本机`;
  $('overview-recent').replaceChildren(); $('overview-todos').replaceChildren();
  const own = state.items.filter(item=>item.source==null && item.origin!=='语音输入');
  for (const item of own.slice(0, 4)) {
    const button = document.createElement('button'); button.className = 'overview-record';
    const icon = document.createElement('span'); icon.className = 'row-icon'; icon.innerHTML = symbol(item.textOnly ? 'doc.text' : 'waveform'); icon.setAttribute('aria-hidden', 'true');
    const content = document.createElement('span'); content.className = 'overview-record-copy';
    const title = document.createElement('strong'); title.textContent = item.title || '未命名';
    const preview = document.createElement('span'); preview.textContent = item.summary || item.transcript || '还没有文字记录';
    const meta = document.createElement('small'); meta.textContent = item.textOnly ? '本地笔记' : `音频 · ${Math.floor((item.duration || 0) / 60)}:${String(Math.floor((item.duration || 0) % 60)).padStart(2, '0')}`;
    content.append(title, preview, meta); button.append(icon, content);
    button.onclick = () => action(() => select(item.id)); $('overview-recent').append(button);
  }
  if (!own.length) $('overview-recent').textContent = '录一段试试，录完会出现在这里。';
  const todos = state.items.flatMap(item => (item.todos || []).filter(todo => !todo.done).map(todo => ({ item, todo })));
  for (const { item, todo } of todos.slice(0,5)) {
    const row = document.createElement('div'); row.className = 'overview-todo';
    const mark = todoControl(item.id, todo);
    const button = document.createElement('button'); button.className = 'todo-source';
    const content = document.createElement('span'); content.textContent = todo.text;
    const source = document.createElement('small'); source.textContent = `查看记录 · ${item.title || '未命名'}`; content.append(source);
    button.append(content); row.append(mark, button);
    button.onclick = () => action(() => select(item.id)); $('overview-todos').append(row);
  }
  if (!todos.length) $('overview-todos').textContent = '都做完了。';
  libraryView?.overview();
}
function todoControl(recordID, todo) {
  const button = document.createElement('button'); button.type = 'button'; button.className = 'todo-mark';
  button.setAttribute('aria-label', `${todo.done ? '标记为未完成' : '完成待办'}：${todo.text}`);
  button.setAttribute('aria-pressed', String(todo.done)); button.dataset.todoId = todo.id;
  button.textContent = todo.done ? '✓' : ''; button.disabled = state.todoBusy;
  button.onclick = () => action(async () => {
    if (state.todoBusy) return;
    if (state.dirty || state.saving) { status('请先保存更改，再更新待办。'); return; }
    state.todoBusy = true;
    for (const control of document.querySelectorAll('[data-todo-id]')) control.disabled = true;
    try {
      const saved = await api.toggleTodo(recordID, todo.id);
      if (state.selected?.id === recordID) { state.selected = { ...state.selected, todos: saved.todos }; drawAnalysis(state.selected); }
      await refresh(); status('待办状态已保存。');
    } finally {
      state.todoBusy = false;
      for (const control of document.querySelectorAll('[data-todo-id]')) control.disabled = false;
    }
  });
  return button;
}
function detailTab(tab) {
  state.detail = typeof tab === 'boolean' ? (tab ? 'summary' : 'transcript') : tab;
  $('analysis').hidden = state.detail !== 'summary'; document.querySelector('.transcript-card').hidden = state.detail !== 'transcript';
  $('rewrite-panel').hidden = state.detail !== 'rewrite';
  $('summary-empty').hidden = state.detail !== 'summary' || $('analysis').childElementCount > 0;
  for (const name of ['summary', 'transcript', 'rewrite']) {
    const selected = state.detail === name;
    $(`tab-${name}`).classList.toggle('active', selected); $(`tab-${name}`).setAttribute('aria-pressed', String(selected));
  }
}
for (const name of ['summary', 'transcript', 'rewrite']) $(`tab-${name}`).onclick = () => detailTab(name);
function drawRewrites(item) {
  $('rewrite-results').replaceChildren();
  for (const rewrite of item.rewrites || []) {
    const card = document.createElement('section'); card.className = 'analysis-card rewrite-result';
    const head = document.createElement('div'); head.className = 'rewrite-result-heading';
    const heading = document.createElement('h3'); heading.textContent = rewrite.name;
    const date = document.createElement('small'); date.textContent = Number.isFinite(rewrite.date) ? new Date(Date.UTC(2001, 0, 1) + rewrite.date * 1000).toLocaleString() : '';
    const controls = document.createElement('div'); controls.className = 'rewrite-result-actions';
    const control = (label, icon, callback, visibleText = false) => {
      const button = document.createElement('button');
      button.type = 'button'; button.title = label; button.setAttribute('aria-label', label);
      button.innerHTML = symbol(icon);
      if (visibleText) button.append(document.createTextNode(label));
      button.onclick = () => action(() => callback(button));
      return button;
    };
    controls.append(
      control('做成视频', 'film', () => window.beanpodUI.openRewriteVideo(rewrite.text), true),
      control('拷贝改写', 'doc.on.doc', async () => {
        await navigator.clipboard.writeText(rewrite.text);
        status('已拷贝改写。');
      }),
      control('删除这份改写', 'trash', async button => {
        const id = item.id;
        button.disabled = true;
        try {
          const saved = await api.removeRewrite(id, rewrite.id);
          applySelectedUpdate(saved);
          await refresh();
          status('已删除改写。');
        } finally { button.disabled = false; }
      }),
    );
    head.append(heading, date, controls);
    const text = document.createElement('div'); text.className = 'rewrite-result-text';
    text.append(formatRecordingMarkdown(rewrite.text ?? ''));
    card.append(head, text); $('rewrite-results').append(card);
  }
  if (!$('rewrite-results').childElementCount) $('rewrite-results').textContent = '把同一份文字稿，改成另一种表达。';
}
action(async () => { for (const mode of await api.rewriteModes()) $('rewrite-mode').add(new Option(mode.name, mode.id)); });
$('rewrite-run').onclick = () => action(() => cloudAction('rewrite'));

async function showTrash() {
  if (state.dirty || state.saving) { status('请先保存更改，再查看最近删除。'); return; }
  state.editRevision++;
  $('player').pause();
  await api.cancelCloud();
  $('overview').hidden = true; document.querySelector('.workspace').hidden = true; $('trash-panel').hidden = false;
  $('show-trash').classList.add('nav-selected'); $('show-library').classList.remove('nav-selected'); $('show-overview').classList.remove('nav-selected');
  $('show-materials').classList.remove('nav-selected');
  await refreshTrash();
}
async function refreshTrash() {
  $('trash-list').replaceChildren(); $('trash-error').textContent = '';
  try {
    const entries = await api.listTrash();
    for (const entry of entries) {
      const row = document.createElement('section'); row.className = 'analysis-card trash-row'; row.dataset.trashId = entry.id;
      const title = document.createElement('h3'); title.dataset.noI18n = ''; title.textContent = entry.recording.title || '未命名';
      const meta = document.createElement('p'); meta.textContent = `${new Date(entry.deletedAt).toLocaleString()} · 剩余 ${Math.max(0, Math.ceil((new Date(entry.deletedAt).getTime() + 7 * 86400000 - Date.now()) / 86400000))} 天 · ${entry.files.length} 个文件`;
      const icon = document.createElement('span'); icon.className = 'trash-icon'; icon.innerHTML = symbol(entry.recording.textOnly ? 'doc.text' : 'waveform');
      const copy = document.createElement('div'); copy.className = 'trash-copy'; copy.append(title, meta); row.append(icon, copy);
      if (entry.recoveryRequired) {
        const warning = document.createElement('p'); warning.className = 'recovery-warning'; warning.textContent = `操作中断，需要人工修复。请停止资料库使用并完整备份，检查清单和文件。已禁用恢复和删除。恢复路径：${entry.recoveryPath}`; row.append(warning);
      } else {
        for (const [label, method] of [['恢复', 'restoreTrash'], ['彻底删除…', 'deleteTrash']]) {
          const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
          button.disabled = state.trashBusy;
          button.onclick = () => action(async () => {
            if (state.trashBusy) return;
            state.trashBusy = true; for (const control of $('trash-list').querySelectorAll('button')) control.disabled = true;
            try { const result = await api[method](entry.id); status(result === false ? '已取消彻底删除。' : method === 'restoreTrash' ? '资料已恢复到录音列表。' : '资料已彻底删除。'); }
            finally { state.trashBusy = false; await refresh(); await refreshTrash(); }
          });
          if (method === 'deleteTrash') { const menu = document.createElement('details'); menu.className = 'native-overflow'; const summary = document.createElement('summary'); summary.textContent = '•••'; summary.setAttribute('aria-label', '更多删除操作'); const body = document.createElement('div'); body.className = 'native-menu'; body.append(button); menu.append(summary, body); row.append(menu); } else row.append(button);
        }
      }
      $('trash-list').append(row);
    }
    if (!entries.length) $('trash-list').textContent = '最近删除为空';
  } catch (error) { $('trash-error').textContent = `最近删除不可用，需要人工检查。请先停止使用并备份整个资料库。${error.message}`; }
}
$('show-trash').onclick = () => action(showTrash);
$('trash-refresh').onclick = () => action(refreshTrash);
$('trash-record').onclick = () => action(async () => {
  if (!state.selected || state.trashBusy) return;
  if (state.dirty || state.saving) { status('请先保存更改，再移到最近删除。'); return; }
  const id = state.selected.id;
  state.trashBusy = true;
  const controls = [...$('editor').querySelectorAll('input, textarea, select, button')].map(control => [control, control.disabled]);
  for (const [control] of controls) control.disabled = true;
  $('player').pause(); $('player').removeAttribute('src'); $('player').load();
  state.editRevision++;
  try { await api.cancelCloud(); await api.moveToTrash(id); status('已移到最近删除，可从侧栏恢复。'); }
  finally {
    try {
      await refresh();
      if (!state.items.some(item => item.id === id) && state.selected?.id === id) { state.selected = null; state.dirty = false; $('editor').hidden = true; $('empty').hidden = false; }
      else if (state.selected?.id === id && state.selected.audioAvailable) {
        $('player').src = `beanpod://audio/${id}`; $('player').load();
      }
    } finally {
      state.trashBusy = false;
      for (const [control, disabled] of controls) control.disabled = disabled;
      $('transcribe').disabled = state.cloudBusy || !state.selected?.audioAvailable;
      $('analyze').disabled = $('rewrite-run').disabled = state.cloudBusy;
    }
  }
});

$('title').oninput = $('transcript').oninput = () => { state.dirty = true; state.editRevision++; };
$('title').onchange = () => void saveRecordingEdits();
$('import-audio').onclick = () => action(() => imported(api.importAudio));
$('import-note').onclick = () => action(() => imported(api.importNote));
$('new-note').onclick = () => action(() => imported(api.newNote));
async function saveRecordingEdits() {
  const id = state.selected?.id;
  if (id == null || state.trashBusy) return false;
  while (pendingSave) {
    if (!await pendingSave || state.selected?.id !== id) return false;
  }
  if (!state.dirty) return true;
  const title = $('title').value.trim();
  if (!title) {
    $('title').reportValidity();
    return false;
  }
  const revision = state.editRevision;
  const patch = { title, transcript: $('transcript').value, ...libraryView.patch() };
  state.saving = true;
  pendingSave = (async () => {
    try {
      const saved = await api.update(id, patch);
      const unchanged = state.selected?.id === id && state.editRevision === revision;
      if (unchanged) {
        state.dirty = false;
        applySelectedUpdate(saved);
      }
      await refresh();
      status(unchanged ? '更改已保存。' : '已保存提交的内容，之后的编辑仍未保存。');
      return true;
    } catch (error) {
      status(`保存失败：${error.message}`);
      return false;
    } finally {
      state.saving = false;
      pendingSave = undefined;
    }
  })();
  return pendingSave;
}
$('editor').onsubmit = event => {
  event.preventDefault();
  void saveRecordingEdits();
};
$('export-note').onclick = () => action(async () => { if (state.dirty) { status('请先保存更改，再导出。'); return; } if (await api.exportNote(state.selected.id)) status('Markdown 已导出。'); });
$('export-audio').onclick = () => action(async () => { if (await api.exportAudio(state.selected.id)) status('音频已导出。'); });
$('player').onerror = () => { if ($('player').getAttribute('src')) status('无法播放该音频。文件可能缺失或编码不受支持。'); };
window.addEventListener('beforeunload', event => {
  if (state.dirty || recording.hasUnsavedCapture() || state.cloudBusy) { event.preventDefault(); event.returnValue = ''; }
});

function drawAnalysis(item) {
  const target = $('analysis'); target.replaceChildren();
  if (item.summary) { const heading = document.createElement('h3'); heading.textContent = '摘要'; const p = document.createElement('p'); appendInlineMarkdown(p, item.summary); const card = document.createElement('section'); card.className = 'analysis-card'; card.append(heading, p); target.append(card); }
  for (const section of item.sections || []) { const h = document.createElement('h3'); h.textContent = section.heading; const ul = document.createElement('ul'); for (const text of section.items || []) { const li = document.createElement('li'); appendInlineMarkdown(li, text); ul.append(li); } const card = document.createElement('section'); card.className = 'analysis-card'; card.append(h, ul); target.append(card); }
  if (item.todos?.length) { const h = document.createElement('h3'); h.textContent = '待办'; const ul = document.createElement('ul'); for (const todo of item.todos) { const li = document.createElement('li'); li.className = 'summary-todo'; const text = document.createElement('span'); text.textContent = `${todo.done ? '已完成' : '待完成'} · ${todo.text}`; li.append(todoControl(item.id, todo), text); ul.append(li); } const card = document.createElement('section'); card.className = 'analysis-card'; card.append(h, ul); target.append(card); }
  drawRewrites(item); detailTab(state.detail);
}
async function cloudAction(kind, numSpeakers, cloudOptions) {
  if (state.cloudBusy) return;
  if (state.dirty || state.saving || state.trashBusy) { status('请先保存更改，再处理录音。'); return; }
  const id = state.selected.id; const revision = state.editRevision;
  state.cloudBusy = true; $('transcribe').disabled = true; $('analyze').disabled = true; $('rewrite-run').disabled = true; $('cloud-cancel').hidden = false;
  $('rewrite-cancel').hidden = kind !== 'rewrite';
  state.transcribingId = kind === 'transcribe' ? id : state.transcribingId;
  state.speakerPhase = '';
  drawList();
  status(kind === 'speakerRelabel' ? '正在本机重新区分说话人…' : kind === 'transcribe' ? '正在转写…' : kind === 'rewrite' ? '正在改写…' : '正在发送正文并整理…');
  try {
    const token = kind === 'speakerRelabel' ? await api.runSpeakerRelabel(id, numSpeakers)
      : await api.runCloud(id, kind, kind === 'rewrite' ? { mode: $('rewrite-mode').value, extra: $('rewrite-extra').value } : kind === 'transcribe' ? cloudOptions : undefined);
    if (token == null) return;
    if (state.selected?.id !== id || state.editRevision !== revision || state.dirty) { await api.cancelCloud(); status('资料已切换或正文已修改，返回结果已丢弃。'); return; }
    let saved = await api.applyCloud(token);
    const unchanged = state.selected?.id === id && state.editRevision === revision && !state.dirty;
    if (unchanged) applySelectedUpdate(saved);
    await refresh();
    if (kind === 'transcribe' && unchanged && (saved.transcript || '').trim().length >= 8 && !(saved.summary || '').trim() && !transcriptRunOf(saved)) {
      state.transcribingId = null;
      drawList();
      status('转写已完成，正在整理纪要…');
      try {
        const noteToken = await api.runCloud(id, 'analyze');
        if (noteToken == null) return;
        if (state.selected?.id !== id || state.editRevision !== revision || state.dirty) { await api.cancelCloud(); status('正文已修改，纪要未整理。'); return; }
        saved = await api.applyCloud(noteToken);
        if (state.selected?.id === id && state.editRevision === revision && !state.dirty) applySelectedUpdate(saved);
        await refresh();
        status('纪要已整理。');
      } catch (error) {
        status('转写已完成。纪要还没整理好：' + error.message);
      }
      return;
    }
    if (!(kind === 'transcribe' && (state.speakerPhase === 'diarizing' || state.speakerPhase === 'speakers' || state.speakerPhase === 'speakers-queued'))) {
      status(!unchanged ? '结果已保存，之后的编辑仍未保存。' : kind === 'speakerRelabel' ? '说话人标记已更新。' : kind === 'transcribe' ? '转写已完成。' : kind === 'rewrite' ? '改写已保存。' : '整理结果已保存。');
    }
  } finally { state.cloudBusy = false; if (kind === 'transcribe') state.transcribingId = null; drawList(); $('transcribe').disabled = !state.selected?.audioAvailable; $('analyze').disabled = false; $('rewrite-run').disabled = false; $('cloud-cancel').hidden = $('rewrite-cancel').hidden = true; }
}
api.onTranscriptProgress?.(update => {
  const current = state.items.find(item => item.id === update.id);
  if (current && update.transcript) Object.assign(current, { transcript: update.transcript, segments: update.segments, speakers: update.speakers, transcribedBy: update.transcribedBy, transcriptRun: update.transcriptRun || (update.phase === 'transcribed' ? undefined : current.transcriptRun), transcriptPartial: false });
  if (update.phase === 'partial') state.transcribingId = update.id;
  if (update.phase === 'transcribed') state.transcribingId = null;
  if (update.phase === 'diarizing' || update.phase === 'speakers' || update.phase === 'speakers-queued' || update.phase === 'speakers-failed') state.speakerPhase = update.phase;
  drawList();
  if (state.selected?.id === update.id && !state.dirty && !state.saving && update.transcript) applySelectedUpdate({ ...state.selected, transcript: update.transcript, segments: update.segments, speakers: update.speakers, transcribedBy: update.transcribedBy, transcriptRun: update.transcriptRun, transcriptPartial: false });
  document.dispatchEvent(new CustomEvent('beanpod-transcript-mark'));
  if (update.phase === 'partial') status(`正在转写，已保存 ${update.segments.length} 句…`);
  if (update.phase === 'transcribed' && !state.cloudBusy) status('转写已完成。');
  if (update.phase === 'speakers-queued') status('文字稿已保存，说话人区分在后台排队，前一条做完就开始。');
  if (update.phase === 'diarizing') status('文字稿已保存，正在后台区分说话人…');
  if (update.phase === 'speakers') status('说话人已标好。');
  if (update.phase === 'speakers-failed') status('文字稿已保存。说话人区分未完成，可以稍后重试。');
});
document.addEventListener('beanpod-transcript-mark', () => drawList());
$('transcribe').onclick = () => action(() => {
  const restart = $('transcribe').dataset.restart === '1';
  delete $('transcribe').dataset.restart;
  return cloudAction('transcribe', undefined, restart ? { restart: true } : transcriptRunOf(state.selected) ? { resume: true } : undefined);
});
const cloudRetranscribe=document.createElement('button');cloudRetranscribe.id='cloud-retranscribe';cloudRetranscribe.textContent='用云端重新转写…';
cloudRetranscribe.onclick=()=>{if(state.selected?.audioAvailable && window.confirm('将这条音频发送到已配置的云端转写服务？'))void action(()=>cloudAction('transcribeCloud'));};
$('transcribe').after(cloudRetranscribe);
$('analyze').onclick = () => action(() => cloudAction('analyze'));
$('rewrite-cancel').onclick = () => action(async () => { await api.cancelCloud(); status('请求已取消。'); });
$('cloud-cancel').onclick = () => action(async () => { await api.cancelCloud(true); status('转写已暂停。再次打开会停在这里，可以点继续转写。'); });

const device = { recordingState: 'unknown', error: '', connected: false, busy: false, selecting: false, files: [], filesLoaded: false, activeFileID: 0 };
const recording = installRecording({
  api, status, refresh,
  deviceCommand: command => $('device-record-' + command).click(),
  discardSaved: id => action(async () => {
    if ((state.selected?.id === id && (state.dirty || state.saving)) || state.trashBusy) {
      status('录音已留着，以保留正在编辑的内容。'); return;
    }
    const entry = state.items.find(item => item.id === id);
    if (!entry) return;
    if (state.selected?.id === id) { $('trash-record').click(); return; }
    await api.moveToTrash(id); await refresh(); status('录音已移到最近删除。');
  })
});
const bridge = new WebBluetoothBridge({ bluetooth: navigator.bluetooth, send: window.bluetooth.send });
const stopBridge = window.bluetooth.subscribe(message => bridge.receive(message));
function deviceStatus(message) { $('device-status').textContent = message; }
function showDeviceRecording(recordingState) {
  const labels = { recording: '设备已确认：正在录音', paused: '设备已确认：已暂停', idle: '设备已确认：已停止' };
  if (!device.connected || !labels[recordingState]) return false;
  device.recordingState = recordingState; $('device-recording-state').textContent = labels[recordingState];
  recording.deviceState(device.connected, recordingState); return true;
}
function deviceControls() {
  $('device-connect').disabled = device.busy || device.selecting || device.connected;
  $('device-sync').disabled = device.busy || !device.connected;
  $('device-list').disabled = device.busy || !device.connected;
  for (const id of ['device-record-start', 'device-record-pause', 'device-record-stop']) $(id).disabled = device.busy || device.selecting || !device.connected;
  for (const button of $('device-files').querySelectorAll('button')) button.disabled = device.busy || !device.connected || Number(button.dataset.id) === device.activeFileID;
  document.dispatchEvent(new CustomEvent('beanpod-device-changed', { detail: { connected: device.connected, busy: device.busy, files: device.files, filesLoaded: device.filesLoaded, activeFileID: device.activeFileID } }));
}
async function deleteSelectedDeviceFile() {
  const identity = deviceFileIdentity(state.selected);
  if (!identity) { status('这条资料没有可核对的密盒文件来源，请到密盒文件列表手动核对。'); $('show-device').click(); return false; }
  if (!device.connected || device.busy) { status('请先连接来源密盒，并等待当前设备操作结束。'); return false; }
  const listing = await api.listDeviceFiles();
  if (listing.serial !== identity.serial || !listing.complete || !listing.files.some(file => file.id === identity.id)) { status('当前密盒或文件与这条资料的来源不符，未删除任何文件。'); return false; }
  if (listing.activeFileID === identity.id || device.recordingState !== 'idle') { status('录音结束后才能删除设备文件。'); return false; }
  showDeviceFiles(listing);
  const remove = $('device-files').querySelector('button[data-action="remove"][data-id="'+identity.id+'"]');
  if (!remove || remove.disabled) return false;
  remove.click(); return true;
}
function showDeviceFiles(result) {
  device.filesLoaded = true;
  device.files = result.files; device.activeFileID = result.activeFileID; $('device-files').replaceChildren();
  for (const file of result.files) {
    const row = document.createElement('div'); row.className = 'device-file';
    const label = document.createElement('span'); label.textContent = `${file.startDate ? new Date(file.startDate).toLocaleString() : '文件 ' + file.id} · ${file.duration.toFixed(2)} 秒${file.id === result.activeFileID ? ' · 正在录制' : ''}`;
    const button = document.createElement('button'); button.type = 'button'; button.dataset.id = file.id; button.dataset.action = 'download'; button.textContent = '下载并导入';
    button.onclick = () => deviceAction(async () => {
      deviceStatus('正在下载，只有完整录音才会导入…');
      const imported = await api.downloadDeviceFile(file.id); await refresh(); recording.imported?.(imported); document.dispatchEvent(new CustomEvent('beanpod-imported', { detail: imported }));
      showDeviceFiles(await api.listDeviceFiles());
      deviceStatus(`已导入本机资料库：${imported.title}。设备原文件保留。`);
    });
    const remove = document.createElement('button'); remove.type = 'button'; remove.dataset.id = file.id; remove.dataset.action='remove'; remove.textContent = '删除设备文件…';
    remove.onclick = () => { if (!window.confirm('删除设备上的这条录音？此操作无法恢复，本机已下载的副本会保留。')) return; deviceAction(async () => { await api.deleteDeviceFile({ id: file.id, serial: result.serial }); showDeviceFiles(await api.listDeviceFiles()); }); };
    row.append(label, button, remove); $('device-files').append(row);
  }
  if (!result.files.length) $('device-files').textContent = '设备中没有录音';
  deviceControls();
}
async function deviceAction(fn) {
  if (device.busy) return;
  device.error = ''; device.busy = true; deviceControls();
  try { await fn(); } catch (error) { device.error = `设备操作失败：${error.message}`; deviceStatus(device.error); }
  finally { device.busy = false; deviceControls(); }
}
const stopDeviceEvents = api.onDeviceEvent(message => {
  if (message.type === 'imported') { recording.imported?.(message.item); document.dispatchEvent(new CustomEvent('beanpod-imported', { detail: message.item })); action(() => refresh()); }
  else if (message.type === 'listing') showDeviceFiles(message.result);
  else if (message.type === 'choices') {
    $('device-chooser').hidden = false; $('device-choices').replaceChildren();
    for (const item of message.devices) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = item.deviceName || item.deviceId;
      button.onclick = () => action(async () => { await api.chooseDevice(item.deviceId); $('device-chooser').hidden = true; });
      $('device-choices').append(button);
    }
    if (!message.devices.length) $('device-choices').textContent = '正在搜索设备…';
  } else if (message.type === 'state') {
    device.connected = message.connected; device.recordingState = 'unknown'; $('device-recording-state').textContent = '状态未知'; $('sidebar-device-status').textContent = message.connected ? '已连接' : '未连接'; deviceStatus(device.error || message.message);
    if (!message.connected) { device.files = []; device.filesLoaded = false; $('device-files').replaceChildren(); }
    recording.deviceState(device.connected, device.recordingState);
    deviceControls();
  } else if (message.type === 'recording') {
    if (showDeviceRecording(message.recordingState)) deviceStatus('设备录音状态已更新。');
  } else if (message.type === 'progress') deviceStatus(`下载中：${message.received} / ${message.expected} 字节`);
});
$('device-connect').onclick = () => {
  if (device.busy || device.selecting) return;
  const selection = bridge.selectDevice();
  device.selecting = true; deviceControls(); deviceStatus('请选择要连接的 D3200 设备…');
  deviceAction(async () => {
    try {
      const selected = await selection; $('device-chooser').hidden = true; deviceStatus(`正在连接 ${selected.name}…`);
      await api.connectDevice(); device.connected = true; showDeviceFiles(await api.listDeviceFiles());
    } finally { device.selecting = false; $('device-chooser').hidden = true; }
  });
};
$('device-cancel').onclick = () => { api.chooseDevice(null).catch(() => {}); bridge.disconnect(); $('device-chooser').hidden = true; };
$('device-disconnect').onclick = () => { device.error = ''; bridge.disconnect(); $('device-chooser').hidden = true; action(() => api.disconnectDevice()); };
$('device-sync').onclick = () => deviceAction(async () => { await api.syncDeviceFiles(); await refresh(); showDeviceFiles(await api.listDeviceFiles()); });
$('device-list').onclick = () => deviceAction(async () => { showDeviceFiles(await api.listDeviceFiles()); deviceStatus('设备文件列表已刷新。'); });
window.addEventListener('pagehide', () => { stopBridge(); stopDeviceEvents(); bridge.disconnect(); });

for (const [id, method] of [['device-record-start', 'startDeviceRecording'], ['device-record-pause', 'pauseDeviceRecording'], ['device-record-stop', 'stopDeviceRecording']]) {
  $(id).onclick = () => deviceAction(async () => {
    if (!device.connected) throw new Error('请先连接设备');
    deviceStatus('正在等待密盒确认录音操作…');
    const result = await api[method]();
    if (!showDeviceRecording(result?.recordingState)) throw new Error('未收到有效设备状态');
    deviceStatus('录音操作已获设备确认。');
  });
}

const cleanTag = value => value.replace(/^[#＃ \t\n]+|[#＃ \t\n]+$/g, '').normalize('NFC');
function routeMatches(item) {
  if (state.route.kind === 'materials') return item.source != null;
  if (state.route.kind === 'all') return item.source == null && item.origin !== '语音输入';
  if (state.route.kind === 'project') return item.project?.toUpperCase() === state.route.value.toUpperCase();
  if (state.route.kind === 'tag') return (item.tags || []).some(tag => cleanTag(tag) === state.route.value);
  return true;
}
function navigateOrganization(route) {
  state.route = route; showLibrary(); drawList();
}
function drawOrganization() {
  const project = state.projects.find(item => item.id === state.route.value);
  $('list-title').toggleAttribute('data-no-i18n', ['project', 'tag'].includes(state.route.kind));
  $('list-title').textContent = state.route.kind === 'project' ? project?.name || '项目' : state.route.kind === 'tag' ? `#${state.route.value}` : state.route.kind === 'materials' ? '素材库' : '全部录音';
  $('project-actions').hidden = state.route.kind !== 'project' || !project;
  for (const [kind, entries, target] of [['project', state.projects, $('project-list')], ['tag', state.tags, $('tag-list')]]) {
    target.replaceChildren();
    for (const entry of entries) {
      const value = kind === 'project' ? entry.id : entry.name;
      const button = document.createElement('button'); button.type = 'button'; button.dataset.value = value;
      const active = $('overview').hidden && state.route.kind === kind && state.route.value === value;
      button.className = active ? 'nav-selected' : ''; button.setAttribute('aria-pressed', String(active));
      const icon = document.createElement('span'); icon.className = 'organization-icon'; icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = symbol(kind === 'tag' ? 'number' : 'folder');
      const name = document.createElement('span'); name.className = 'organization-name'; name.textContent = entry.name;
      const count = document.createElement('span'); count.className = 'badge';
      count.textContent = kind === 'tag' ? entry.count : state.items.filter(item => item.project?.toUpperCase() === value.toUpperCase()).length;
      button.append(icon, name, count); button.onclick = () => navigateOrganization({ kind, value }); target.append(button);
    }
    if (!entries.length) { const empty = document.createElement('p'); empty.textContent = kind === 'project' ? '把相关的录音和素材放在一起' : '整理过的录音会自动打上标签，也可以在录音页自己加。'; target.append(empty); }
  }
  drawRecordOrganization();
}
function drawRecordOrganization() {
  const select = $('record-project');
  const selectedProject = state.selected?.project || '';
  select.replaceChildren(new Option('未归类', ''));
  for (const project of state.projects) select.add(new Option(project.name, project.id));
  if (selectedProject && !state.projects.some(project => project.id.toUpperCase() === selectedProject.toUpperCase())) select.add(new Option('原项目不可用', selectedProject));
  select.value = state.projects.find(project => project.id.toUpperCase() === selectedProject.toUpperCase())?.id || selectedProject;
  $('record-tags').replaceChildren();
  for (const tag of new Set((state.selected?.tags || []).map(cleanTag).filter(Boolean))) {
    const chip = document.createElement('span'); chip.className = 'record-tag';
    const name = document.createElement('button'); name.type = 'button'; name.textContent = `#${tag}`;
    name.onclick = () => navigateOrganization({ kind: 'tag', value: tag });
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.setAttribute('aria-label', `移除标签 ${tag}`);
    remove.disabled = state.organizationBusy; remove.onclick = () => action(() => organizeRecording(id => api.removeTag(id, tag)));
    chip.append(name, remove); $('record-tags').append(chip);
  }
  for (const id of ['move-project', 'add-tag']) $(id).disabled = state.organizationBusy || !state.selected;
}
async function organizeRecording(change) {
  if (!state.selected || state.organizationBusy) return;
  const id = state.selected.id; state.organizationBusy = true;
  drawRecordOrganization();
  try {
    const saved = await change(id);
    if (state.selected?.id === id) state.selected = { ...state.selected, project: saved.project, tags: saved.tags, tagsEdited: saved.tagsEdited };
    await refresh(); status('项目与标签已保存。');
  } finally { state.organizationBusy = false; drawRecordOrganization(); }
}
$('move-project').onclick = () => { const target = $('record-project').value || null; action(() => organizeRecording(id => api.moveRecording(id, target))); };
$('add-tag').onclick = () => {
  const tag = $('new-tag').value;
  action(async () => { if (!cleanTag(tag)) throw new Error('请输入标签名称'); await organizeRecording(id => api.addTag(id, tag)); if ($('new-tag').value === tag) $('new-tag').value = ''; });
};
$('new-tag').onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); $('add-tag').click(); } };
function openProjectDialog(mode) {
  const project = state.projects.find(item => item.id === state.route.value);
  if (mode !== 'create' && !project) return;
  state.projectDialog = { mode, id: project?.id };
  $('project-dialog-title').textContent = ({ create: '新建项目', rename: '重命名项目', delete: '删除项目' })[mode];
  $('project-name').value = mode === 'rename' ? project.name : '';
  $('project-name').hidden = $('project-name-label').hidden = mode === 'delete';
  $('project-name').required = mode !== 'delete';
  $('project-dialog-message').textContent = mode === 'delete' ? `删除「${project.name}」？仅可删除空项目。请先将其中的录音移出。` : '';
  $('project-dialog-error').textContent = ''; $('project-confirm').textContent = mode === 'delete' ? '删除空项目' : '保存';
  $('project-dialog').showModal();
}
$('new-project').onclick = () => openProjectDialog('create');
$('rename-project').onclick = () => openProjectDialog('rename');
$('delete-project').onclick = () => openProjectDialog('delete');
$('project-cancel').onclick = () => $('project-dialog').close();
$('project-form').onsubmit = async event => {
  event.preventDefault(); if ($('project-confirm').disabled) return;
  const { mode, id } = state.projectDialog; const name = $('project-name').value;
  $('project-confirm').disabled = true;
  try {
    if (mode === 'create') await api.createProject(name);
    else if (mode === 'rename') await api.renameProject(id, name);
    else { await api.removeProject(id); state.route = { kind: 'all' }; showLibrary(); }
    await refresh(); $('project-dialog').close(); status('项目已保存。');
  } catch (error) { $('project-dialog-error').textContent = `操作失败：${error.message}`; }
  finally { $('project-confirm').disabled = false; }
};
window.beanpodUI = { deleteSelectedDeviceFile, state, api, $, refresh, select, status, action, showLibrary, drawList,
  runSpeakerRelabel: numSpeakers => cloudAction('speakerRelabel', numSpeakers),
  allowDiscard: discard, refreshTrash, saveRecordingEdits, applySelectedUpdate };
libraryView = installLibraryView(window.beanpodUI);
const sourceFilter = $('filter-origin').closest('label');
sourceFilter.classList.add('list-source-filter');
sourceFilter.replaceChildren($('filter-origin'));
$('filter-origin').setAttribute('aria-label', '来源');
document.querySelector('.quick-filters').append(sourceFilter);
installGetSeed({ parent: $('device-panel').querySelector('.panel-content'), ui: window.beanpodUI });
installXiaomiControls({ parent: $('device-panel').querySelector('.panel-content'), recording, status });
installWiFiControls({ parent: $('device-panel').querySelector('.panel-content'), api, status, refresh: async () => {
  await refresh();
  try { showDeviceFiles(await api.listDeviceFiles()); }
  catch { deviceStatus('录音已导入，请重新连接设备刷新列表。'); }
} });
await refresh();
await import('./workbench-ui.mjs');
await import('./parity-dashboard.mjs');
const { installAppMenuRenderer } = await import('./app-menu.mjs');
installAppMenuRenderer();
await import('./native-shell.mjs');
import('./notch-bridge.mjs').then(module=>module.installNotchBridge()).catch(error=>status(error.message));
