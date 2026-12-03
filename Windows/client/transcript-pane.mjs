import { createTranscriptPlayback, sentenceSpan } from './transcript-playback.mjs';
import { symbol } from './symbols.mjs';

function changedWord(oldText, newText) {
  const old = Array.from(oldText), next = Array.from(newText);
  let head = 0, tail = 0;
  while (head < old.length && head < next.length && old[head] === next[head]) head++;
  while (tail < old.length - head && tail < next.length - head && old.at(-tail - 1) === next.at(-tail - 1)) tail++;
  const oldLength = old.length - head - tail, newLength = next.length - head - tail;
  if (oldLength === 1 && newLength && head > 0) head--;
  const from = old.slice(head, old.length - tail).join('');
  const to = next.slice(head, next.length - tail).join('');
  if (from !== to && oldLength >= 1 && oldLength <= 12 && newLength >= 1 && newLength <= 16 && Array.from(from).length >= 2) return { from, to };
  return null;
}

export function installTranscriptPane(ui, persistMark) {
  const { $, state, api, action, status } = ui;
  const player = $('player'), host = $('segment-editor'), list = $('segment-list');
  let item = null, segments = [], speakers = [], editing = false, version = 'clean', shown = 'both', active = -1;
  let pendingFix = null, replacing = false;
  const preference = (key, fallback) => { try { const value = localStorage.getItem(key); return value === null ? fallback : value === 'true'; } catch { return fallback; } };
  let loop = preference('sentenceLoop', false), follow = preference('followPlayback', true);
  const remember = (key, value) => { try { localStorage.setItem(key, String(value)); } catch {} };
  const dirty = () => { state.dirty = true; state.editRevision++; };
  const button = (label, run, icon) => {
    const node = document.createElement('button'); node.type = 'button'; node.title = label;
    if (icon) node.innerHTML = symbol(icon);
    node.append(document.createTextNode(label)); node.onclick = run; return node;
  };
  const check = (label, value, change) => {
    const wrapper = document.createElement('label'), input = document.createElement('input'); input.type = 'checkbox'; input.checked = value;
    input.onchange = () => change(input.checked); wrapper.append(input, document.createTextNode(label)); return { wrapper, input };
  };
  const time = value => Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0');
  const textOf = segment => version === 'clean' ? segment.clean ?? segment.text : segment.text;
  const snapshot = () => item ? { ...item, segments } : null;
  const playback = createTranscriptPlayback(player, snapshot, updateProgress);
  ui.playback = playback;
  const playSentence = (index, once = false) => { if (editing || !segments[index]) return; return action(() => playback.playAt(segments[index].start, { index, once, loop: !once && loop })); };
  const step = delta => playSentence(Math.max(0, Math.min(segments.length - 1, playback.currentIndex() + delta)));
  async function save() {
    return await ui.saveRecordingEdits() && !state.dirty;
  }
  const tools = document.createElement('div'); tools.className = 'transcript-tools'; tools.id = 'transcript-tools';
  const versionPicker = $('segment-version'); versionPicker.value = version;
  versionPicker.onchange = () => action(async () => { if (!(await save())) { versionPicker.value = version; return; } version = versionPicker.value; draw(); });
  const versions = document.createElement('div'); versions.className = 'transcript-versions'; versions.setAttribute('aria-label', '显示文字');
  for (const [value, title] of [['clean','润色版'], ['raw','原文']]) { const choice = button(title, () => { versionPicker.value = value; versionPicker.dispatchEvent(new Event('change')); }); choice.dataset.version = value; versions.append(choice); }
  versionPicker.hidden = true;
  const editButton = button('修改', () => action(async () => { if (editing && !(await save())) return; editing = !editing; draw(); })); editButton.id = 'transcript-edit';
  const replaceButton = button('替换词语', () => openReplace(), 'arrow.triangle.2.circlepath'); replaceButton.id = 'transcript-replace';
  const displayPicker = document.createElement('div'); displayPicker.className = 'transcript-versions'; displayPicker.id = 'transcript-display';
  displayPicker.setAttribute('aria-label', '译文显示');
  for (const [value, title] of [['original','原文'], ['both','双语'], ['translated','译文']]) {
    const choice = button(title, () => { shown = value; draw(); }); choice.dataset.display = value; displayPicker.append(choice);
  }
  const translationLabel = document.createElement('span'); translationLabel.className = 'translation-label';
  const translate = button('翻译', () => action(() => ui.openRecordingTranslation()), 'character.bubble'); translate.id = 'transcript-translate';
  tools.append(versionPicker, versions, editButton, replaceButton, displayPicker, translationLabel, translate);
  const listen = document.createElement('div'); listen.className = 'transcript-listen'; listen.id = 'transcript-listen';
  const loopCheck = check('单句循环', loop, on => { loop = on; remember('sentenceLoop', on); playback.setLoop(on); }); loopCheck.input.id = 'sentence-loop';
  loopCheck.wrapper.classList.add('transcript-loop-control');
  const loopIcon = document.createElement('span'); loopIcon.innerHTML = symbol('arrow.triangle.2.circlepath');
  loopCheck.wrapper.prepend(loopIcon);
  const followCheck = check('跟着滚动', follow, on => { follow = on; remember('followPlayback', on); }); followCheck.input.id = 'follow-playback';
  const previous = button('上一句', () => step(-1), 'chevron.down'); previous.id = 'sentence-previous';
  const next = button('下一句', () => step(1), 'chevron.down'); next.id = 'sentence-next';
  const replayCurrent = () => playSentence(Math.max(0, playback.currentIndex()), !loop);
  const replay = button('这句再听', replayCurrent, 'arrow.triangle.2.circlepath'); replay.id = 'sentence-replay';
  const loopCount = document.createElement('span'); loopCount.id = 'sentence-loop-count';
  listen.append(loopCheck.wrapper, previous, next, replay, followCheck.wrapper, loopCount);
  const hint = document.createElement('p'); hint.className = 'transcript-listen-hint'; hint.textContent = '点一句就从那里播 · 空格 暂停 · Alt ↑ ↓ 换句 · Alt R 这句再听 · Alt L 单句循环';
  const fixBar = document.createElement('div'); fixBar.className = 'transcript-fix'; fixBar.hidden = true;
  const plainTranslation = document.createElement('p'); plainTranslation.className = 'transcript-translation'; plainTranslation.id = 'plain-translation';
  const transcriptLabel = document.querySelector('label[for="transcript"]'); transcriptLabel.hidden = true;
  const noteField = $('personal-notes'), noteLabel = document.querySelector('label[for="personal-notes"]');
  const notePreview = document.createElement('p'); notePreview.className = 'transcript-note'; notePreview.dataset.noI18n = '';
  noteField.after(notePreview);
  $('transcript').before(tools, fixBar); $('transcript').after(plainTranslation);
  host.replaceChildren(list); host.prepend(listen, hint);
  $('segment-hint').hidden = true;
  const scrollArea = document.querySelector('.editor-content');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  function showProgress(row, progress) {
    const text = row?.querySelector('.sentence-text');
    if (!text) return;
    const characters = Array.from(text.dataset.source || '');
    let cutoff = Math.round(characters.length * progress);
    while (cutoff > 0 && cutoff < characters.length && /[a-z]/i.test(characters[cutoff - 1]) && /[a-z]/i.test(characters[cutoff])) cutoff++;
    if (text.dataset.cutoff === String(cutoff)) return;
    text.dataset.cutoff = String(cutoff);
    const played = document.createElement('span'); played.className = 'sentence-spoken';
    played.textContent = characters.slice(0, cutoff).join('');
    text.replaceChildren(played, document.createTextNode(characters.slice(cutoff).join('')));
  }
  function updateProgress() {
    if (!item) return;
    const index = playback.currentIndex(), moved = index !== active;
    const previousRow = list.children[active];
    if (moved && previousRow) {
      previousRow.classList.remove('playing'); previousRow.removeAttribute('aria-current'); showProgress(previousRow, 0);
    }
    active = index;
    const row = list.children[index];
    if (row) {
      row.classList.add('playing'); row.setAttribute('aria-current', 'true');
      const span = sentenceSpan(segments, index, item.duration);
      const progress = span ? Math.max(0, Math.min(1, (player.currentTime - span.start) / (span.end - span.start))) : 0;
      showProgress(row, progress);
      if (moved && follow && !editing && !player.paused && host.getClientRects().length) {
        const bounds = row.getBoundingClientRect(), viewport = scrollArea.getBoundingClientRect();
        scrollArea.scrollTo({ top: scrollArea.scrollTop + bounds.top - viewport.top + (bounds.height - viewport.height) / 2,
          behavior: reducedMotion.matches ? 'instant' : 'smooth' });
      }
    }
    const bound = playback.bound;
    loopCount.textContent = bound?.mode === 'loop' ? `第 ${bound.passes} 遍` : '';
    $('loop-status').textContent = bound?.mode === 'loop' ? `循环第 ${bound.index + 1} 句 · 第 ${bound.passes} 遍` : '';
  }
  function drawFix() {
    fixBar.replaceChildren(); fixBar.hidden = !pendingFix;
    if (!pendingFix) return;
    const fix = pendingFix;
    fixBar.append(document.createTextNode(`你把「${fix.from}」改成了「${fix.to}」。`),
      button('全部替换并记住', () => action(() => replaceWords(item?.id, { ...fix, everywhere: true, remember: true }))),
      button('只改这一处', () => { pendingFix = null; drawFix(); }));
  }
  function translationAt(index) {
    const lines = item?.translation?.lines;
    return shown !== 'original' && lines?.length === Math.max(1, segments.length) ? lines[index]?.trim() : '';
  }
  function updateTranslationTools() {
    displayPicker.hidden = !item?.translation || item.translation.lines?.length !== Math.max(1, segments.length);
    for (const choice of displayPicker.children) { choice.disabled = editing; choice.setAttribute('aria-pressed', String(choice.dataset.display === shown)); }
    translationLabel.textContent = item?.translation ? [item.translation.language, item.translation.style].filter(Boolean).join(' · ') : '';
    translate.lastChild.textContent = item?.translation ? '重新翻译' : '翻译';
    translate.disabled = !item?.transcript;
  }
  function draw() {
    const scroll = scrollArea.scrollTop;
    host.hidden = !segments.length; $('transcript').hidden = segments.length > 0 || (shown === 'translated' && Boolean(translationAt(0)) && !editing);
    $('transcript').readOnly = !editing;
    $('transcript').classList.toggle('transcript-reading', !editing);
    noteField.hidden = !editing;
    notePreview.textContent = noteField.value;
    notePreview.hidden = editing || !notePreview.textContent.trim();
    noteLabel.hidden = noteField.hidden && notePreview.hidden;
    editButton.setAttribute('aria-pressed', String(editing)); editButton.classList.toggle('active', editing); editButton.lastChild.textContent = editing ? '完成' : '修改';
    versions.hidden = !segments.some(segment => segment.clean != null); versionPicker.disabled = editing;
    for (const choice of versions.children) { choice.disabled = editing; choice.setAttribute('aria-pressed', String(choice.dataset.version === version)); }
    updateTranslationTools();
    plainTranslation.textContent = segments.length ? '' : translationAt(0); plainTranslation.hidden = !plainTranslation.textContent;
    listen.hidden = hint.hidden = !item?.audioAvailable || !segments.length;
    for (const control of listen.querySelectorAll('button,input')) control.disabled = editing;
    list.replaceChildren();
    for (const [index, segment] of segments.entries()) {
      const row = document.createElement('section'); row.className = 'segment-row transcript-sentence'; row.dataset.index = index;
      const stamp = button(time(segment.start), () => playSentence(index)); stamp.className = 'sentence-time'; stamp.disabled = editing || !item.audioAvailable; stamp.setAttribute('aria-label', `播放第 ${index + 1} 句，${time(segment.start)}`);
      const body = document.createElement('div'); body.className = 'sentence-body';
      const heading = document.createElement('div'); heading.className = 'sentence-heading';
      heading.append(speakerMenu(index));
      const menu = document.createElement('details'); menu.className = 'native-overflow sentence-menu';
      const trigger = document.createElement('summary'); trigger.textContent = '•••'; trigger.setAttribute('aria-label', `第 ${index + 1} 句操作`);
      const choices = document.createElement('div'); choices.className = 'native-menu';
      choices.append(button('复制', () => action(async () => { await navigator.clipboard.writeText(textOf(segments[index])); menu.open = false; status('已复制。'); })), button('这句再听', () => { menu.open = false; playSentence(index, true); }), button('标为重点', () => action(async () => { await persistMark('add', segment.start); menu.open = false; })), button('替换词语', () => { menu.open = false; openReplace(); }));
      choices.append(button('修改时间…', () => { menu.open = false; editSentenceTime(index); }));
      menu.append(trigger, choices); heading.append(menu); body.append(heading);
      row.oncontextmenu = event => { if (!editing && !event.target.closest('details')) { event.preventDefault(); menu.open = true; } };
      const translated = translationAt(index);
      if (editing) {
        const field = document.createElement('textarea'); field.value = textOf(segment); field.rows = Math.max(1, Math.ceil(field.value.length / 55)); field.setAttribute('aria-label', `第 ${index + 1} 句文字`);
        const before = field.value, original = { ...segment }, useClean = version === 'clean' && segment.clean != null;
        field.oninput = () => {
          const value = field.value.trim();
          const current = segments[index];
          if (!value || value === before) {
            current.text = original.text;
            if (original.clean == null) delete current.clean; else current.clean = original.clean;
          } else if (useClean) current.clean = value;
          else { current.text = value; delete current.clean; }
          $('transcript').value = segments.map(s => s.text).join('\n'); dirty();
        };
        const commit = () => action(async () => {
          const value = field.value.trim();
          if (!value) field.value = before;
          const fix = value && changedWord(before, value);
          if (await save() && fix) { pendingFix = fix; drawFix(); }
        });
        field.onblur = commit; field.onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); field.blur(); } };
        body.append(field);
      } else if (shown !== 'translated' || !translated) {
        const text = document.createElement('p'); text.className = 'sentence-text'; text.textContent = textOf(segment); text.dataset.source = text.textContent; text.dataset.noI18n = ''; body.append(text);
      }
      if (translated) { const line = document.createElement('p'); line.className = 'transcript-translation'; line.classList.toggle('translation-solo', shown === 'translated'); line.textContent = translated; body.append(line); }
      row.onclick = event => { if (!editing && !event.target.closest('button,summary,details,input,textarea,select') && !window.getSelection()?.toString()) playSentence(index); };
      row.append(stamp, body); list.append(row);
    }
    drawFix(); updateProgress(); scrollArea.scrollTop = scroll;
  }
  function speakerMenu(index) {
    const speaker = segments[index].speaker;
    const menu = document.createElement('details'); menu.className = 'native-overflow speaker-menu';
    const trigger = document.createElement('summary'); trigger.className = 'speaker-badge'; trigger.title = speaker == null ? '标记说话人' : '修改说话人'; trigger.setAttribute('aria-label', trigger.title); if (speaker == null) { trigger.innerHTML = symbol('person.crop.circle'); trigger.classList.add('speaker-unassigned'); } else trigger.textContent = speakers[speaker] || `说话人 ${speaker + 1}`; trigger.dataset.color = String((speaker ?? 0) % 6);
    const choices = document.createElement('div'); choices.className = 'native-menu';
    const assign = number => action(async () => { segments[index].speaker = number; dirty(); menu.open = false; await save(); draw(); });
    const size = segments.reduce((count, segment) => Math.max(count, (segment.speaker ?? -1) + 1), speakers.length);
    for (let i = 0; i < size; i++) choices.append(button(speakers[i] || `说话人 ${i + 1}`, () => assign(i)));
    choices.append(button('新增说话人', () => { while (speakers.length < size) speakers.push(''); speakers.push(`说话人 ${size + 1}`); assign(size); }));
    if (speaker != null) choices.append(button('取消标记', () => assign(null)));
    if (speaker != null) choices.append(button('重命名…', () => nameSpeaker(index, speaker)));
    menu.append(trigger, choices); return menu;
  }
  const naming = document.createElement('dialog'); naming.id = 'speaker-name-dialog';
  const nameForm = document.createElement('form'); nameForm.method = 'dialog';
  const nameTitle = document.createElement('h2'); nameTitle.textContent = '给这位说话人起个名字';
  const nameInput = document.createElement('input'); nameInput.required = true; nameInput.maxLength = 200; nameInput.setAttribute('aria-label', '说话人名字');
  const nameSave = document.createElement('button'); nameSave.type = 'submit'; nameSave.textContent = '好';
  nameForm.append(nameTitle, nameInput, button('取消', () => naming.close()), nameSave); naming.append(nameForm); document.body.append(naming);
  function nameSpeaker(index, speaker) {
    const id = item.id; nameInput.value = speaker == null ? '' : speakers[speaker] || ''; naming.showModal(); nameInput.focus();
    nameForm.onsubmit = event => { event.preventDefault(); action(async () => {
      const name = nameInput.value.trim(); if (!name || state.selected?.id !== id) return;
      while (speakers.length <= speaker) speakers.push(''); speakers[speaker] = name; segments[index].speaker = speaker; dirty(); naming.close(); await save(); draw();
    }); };
  }
  const timeDialog = document.createElement('dialog'); timeDialog.id = 'sentence-time-dialog';
  const timeForm = document.createElement('form');
  const timeTitle = document.createElement('h2'); timeTitle.textContent = '修改分句开始时间';
  const timeField = document.createElement('input'); timeField.type = 'number'; timeField.step = 'any'; timeField.required = true;
  timeField.setAttribute('aria-label', '开始秒数');
  const saveTime = document.createElement('button'); saveTime.type = 'submit'; saveTime.textContent = '保存';
  timeForm.append(timeTitle, timeField, button('取消', () => timeDialog.close()), saveTime);
  timeDialog.append(timeForm); document.body.append(timeDialog);
  function editSentenceTime(index) {
    const id = item.id;
    timeField.value = String(segments[index].start);
    timeField.min = String(segments[index - 1]?.start ?? 0);
    const end = Math.min(segments[index + 1]?.start ?? Infinity, segments[index].end ?? Infinity,
      item.duration > 0 ? item.duration : Infinity);
    if (Number.isFinite(end)) timeField.max = String(end); else timeField.removeAttribute('max');
    timeDialog.showModal(); timeField.select();
    timeForm.onsubmit = event => { event.preventDefault(); action(async () => {
      if (state.selected?.id !== id || !timeField.reportValidity()) return;
      segments[index].start = timeField.valueAsNumber; dirty(); playback.clear();
      if (await save()) { timeDialog.close(); draw(); }
    }); };
  }
  const replacement = document.createElement('dialog'); replacement.id = 'transcript-replace-dialog';
  const form = document.createElement('form'); const title = document.createElement('h2'); title.textContent = '替换词语';
  const from = document.createElement('input'), to = document.createElement('input');
  from.placeholder = '把这个词'; from.required = true; from.setAttribute('aria-label', '原词'); to.placeholder = '换成'; to.setAttribute('aria-label', '替换为');
  const everywhere = check('全部录音', false, () => {}), vocabulary = check('记住这个词，下次优先识别', true, () => {});
  const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = '替换'; submit.className = 'primary';
  form.append(title, from, to, everywhere.wrapper, vocabulary.wrapper, button('取消', () => replacement.close()), submit); replacement.append(form); document.body.append(replacement);
  let replaceID = null;
  function openReplace(wrong = '', right = '') { if (!item) return; replaceID = item.id; from.value = wrong; to.value = right; everywhere.input.checked = false; replacement.showModal(); from.focus(); }
  async function replaceWords(id, options) {
    if (replacing || id == null || state.selected?.id !== id) return;
    replacing = true;
    try {
      if (!(await save()) || state.selected?.id !== id) return;
      const revision = state.editRevision;
      const result = await api.replaceTranscriptWords(id, options);
      if (state.selected?.id === id && state.editRevision === revision) ui.applySelectedUpdate(result.recording);
      pendingFix = null; drawFix();
      if (replacement.open) replacement.close();
      const detail = result.remembered ? '，已加入词库' : result.vocabularyError ? '，词库保存失败' : '';
      status(`已替换 ${result.count} 处${detail}。`);
      await ui.refresh();
    } finally { replacing = false; }
  }
  form.onsubmit = event => { event.preventDefault(); action(async () => {
    if (submit.disabled || !from.value || state.selected?.id !== replaceID) return;
    submit.disabled = true;
    try {
      await replaceWords(replaceID, { from: from.value, to: to.value, everywhere: everywhere.input.checked, remember: vocabulary.input.checked });
    } finally { submit.disabled = false; }
  }); };
  $('transcript').addEventListener('blur', () => { if (!segments.length && state.dirty) action(save); });
  $('transcript').addEventListener('keydown', event => { if (!segments.length && event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('transcript').blur(); } });
  $('stop-loop').onclick = () => playback.clear();
  document.addEventListener('keydown', event => {
    if (editing || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.shiftKey || document.querySelector('dialog[open]') || event.target.closest('input,textarea,select,[contenteditable="true"]') || !scrollArea.getClientRects().length || $('tab-transcript').getAttribute('aria-pressed') !== 'true' || !item?.audioAvailable) return;
    if (event.code === 'Space' && !event.altKey && !event.target.closest('button,summary')) { event.preventDefault(); action(async () => { if (player.paused) await player.play(); else player.pause(); }); }
    else if (segments.length && event.altKey && ['arrowup','arrowdown','r','l'].includes(event.key.toLowerCase())) {
      event.preventDefault(); const key = event.key.toLowerCase();
      if (key === 'arrowup') step(-1); else if (key === 'arrowdown') step(1); else if (key === 'r') replayCurrent(); else loopCheck.input.click();
    }
  });
  return {
    selection(recording) { playback.reset(); item = recording; segments = structuredClone(recording.segments || []); speakers = [...(recording.speakers || [])]; editing = false; active = -1; pendingFix = null; shown = 'both'; version = 'clean'; versionPicker.value = version; draw(); },
    update(recording) {
      if (item?.id !== recording.id) return;
      item = recording; segments = structuredClone(recording.segments || []); speakers = [...(recording.speakers || [])];
      if (!list.contains(document.activeElement)) draw();
      else {
        for (const [index, row] of [...list.children].entries()) {
          const line = row.querySelector('.transcript-translation');
          if (line) { line.textContent = translationAt(index); line.hidden = !line.textContent; }
        }
        updateTranslationTools();
      }
    },
    patch() { return segments.length ? { segments: structuredClone(segments), speakers: [...speakers] } : {}; }
  };
}
