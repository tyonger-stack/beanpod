import { symbol } from './symbols.mjs';
import { transcriptRunOf } from './transcript-run.mjs';
import { deviceFileIdentity } from './device-file-identity.mjs';

export function installRecordingToolbar(ui, scenes) {
  const { $, state, api } = ui;
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const button = (id, label, action) => {
    const node = element('button', label);
    node.type = 'button'; node.id = id;
    node.onclick = () => ui.action(async () => {
      await action();
      node.closest('.native-overflow')?.removeAttribute('open');
    });
    return node;
  };
  const click = id => $(id)?.click();
  const section = (menu, label) => menu.append(element('h3', label, 'native-menu-heading'));
  const menu = (id, label, icon) => {
    const root = element('details', null, 'native-overflow');
    root.id = id;
    const trigger = element('summary');
    trigger.title = label; trigger.setAttribute('aria-label', label);
    if (icon) trigger.innerHTML = symbol(icon); else trigger.textContent = '•••';
    const body = element('div', null, 'native-menu');
    root.append(trigger, body);
    return { root, body };
  };
  const iconButton = (node, name, label) => {
    node.innerHTML = symbol(name);
    node.title = label; node.setAttribute('aria-label', label);
    node.classList.add('recording-icon-button');
  };
  const footer = document.querySelector('#editor .editor-heading footer');
  const save = footer.querySelector('[type=submit]');
  save.classList.add('recording-save');
  const exports = menu('record-export-menu', '导出', 'square.and.arrow.up');
  const more = menu('record-more-menu', '更多操作');
  more.body.id = 'detail-more';
  const deletion = menu('record-delete-menu', '删除', 'trash');
  footer.append(exports.root, more.root, deletion.root);
  const reprocess = $('analyze');
  iconButton(reprocess, 'arrow.triangle.2.circlepath', '重新整理纪要');
  const star = $('toggle-star');
  star.classList.add('recording-icon-button');
  const retitle = button('record-retitle', '让 AI 重新起标题', () => click('retitle-record'));
  iconButton(retitle, 'wand.and.sparkles', '让 AI 重新起标题');
  exports.body.append($('export-note'));
  $('export-note').textContent = '导出为 Markdown…';
  const formats = [['m4a', '导出音频（M4A，体积小）…'], ['wav', '导出音频（WAV，无损）…']];
  for (const [format, label] of formats) {
    exports.body.append(button('record-export-' + format, label, async () => {
      if (state.dirty || state.saving) throw new Error('请先保存更改，再导出。');
      if (await window.workbench.invoke('exportAudio', state.selected.id, format)) ui.status('音频已导出。');
    }));
  }
  const copy = button('record-copy-transcript', '拷贝文字稿', async () => {
    await window.workbench.invoke('source', state.selected.id, 'copyTranscript');
    ui.status('文字稿已拷贝。');
  });
  exports.body.append(copy);
  const otherExports = element('details');
  otherExports.append(element('summary', '其他导出格式'), $('export-format'), $('export-text'), $('export-audio'));
  exports.body.append(otherExports);
  const projectMenu = menu('record-project-menu', '移到项目');
  projectMenu.root.firstElementChild.textContent = '移到项目';
  more.body.append(projectMenu.root);
  more.body.append(button('record-reprocess', '重新整理纪要', () => click('analyze')));
  more.body.append($('transcribe'));
  $('transcribe').textContent = '重新转写';
  const restart = button('record-retranscribe-restart', '从头重新转写', () => { $('transcribe').dataset.restart = '1'; $('transcribe').click(); });
  restart.hidden = true;
  more.body.append(restart);
  const cloud = $('cloud-retranscribe');
  if (cloud) { cloud.textContent = '交给云端重转'; more.body.append(cloud); }
  const relabel = button('record-relabel-speakers', '区分说话人', () => {
    if (state.dirty || state.saving) throw new Error('请先保存更改。');
    const id = state.selected.id;
    const revision = state.editRevision;
    const labeled = Array.isArray(state.selected?.segments) && state.selected.segments.some(segment => Number.isInteger(segment?.speaker));
    const dialog = element('dialog');
    dialog.id = 'speaker-relabel-dialog';
    dialog.setAttribute('aria-labelledby', 'speaker-relabel-title');
    dialog.setAttribute('aria-describedby', 'speaker-relabel-description');
    const title = element('h2', labeled ? '重新区分说话人' : '区分说话人'); title.id = 'speaker-relabel-title';
    const description = element('p', labeled
      ? '将使用本机音频重新分组，替换已有说话人标记和姓名。文字、时间戳、翻译和笔记保持不变。'
      : '将使用本机音频按说话人分段，标到现有句子上。文字、时间戳、翻译和笔记保持不变。');
    description.id = 'speaker-relabel-description';
    const form = element('form');
    const modeLabel = element('label', '说话人数 ');
    const mode = element('select'); mode.id = 'speaker-relabel-mode';
    for (const [value, label] of [['auto', 'Auto（自动）'], ['fixed', '指定人数']]) {
      const option = element('option', label); option.value = value; mode.append(option);
    }
    modeLabel.append(mode);
    const countLabel = element('label', '人数 ');
    const count = element('input'); count.id = 'speaker-relabel-count'; count.type = 'number';
    count.min = '1'; count.max = '2147483647'; count.step = '1'; count.required = true; count.value = '3';
    countLabel.append(count); countLabel.hidden = true; count.disabled = true;
    const error = element('p'); error.id = 'speaker-relabel-error'; error.setAttribute('role', 'alert');
    const controls = element('footer');
    const cancel = element('button', '取消'); cancel.type = 'button'; cancel.id = 'speaker-relabel-cancel'; cancel.onclick = () => dialog.close();
    const confirm = element('button', labeled ? '重新区分' : '开始区分'); confirm.type = 'submit'; confirm.id = 'speaker-relabel-confirm';
    controls.append(cancel, confirm);
    mode.onchange = () => { countLabel.hidden = count.disabled = mode.value !== 'fixed'; error.textContent = ''; if (!count.disabled) count.focus(); };
    form.onsubmit = event => {
      event.preventDefault();
      const numSpeakers = mode.value === 'fixed' ? Number(count.value) : null;
      if (numSpeakers != null && (!Number.isInteger(numSpeakers) || numSpeakers < 1 || numSpeakers > 2147483647)) {
        error.textContent = '说话人数应为 1 至 2147483647 的整数'; count.focus(); return;
      }
      if (state.selected?.id !== id || state.editRevision !== revision || state.dirty || state.saving || state.cloudBusy) {
        error.textContent = '录音已切换、正在处理或存在未保存的更改，请关闭后重试。'; return;
      }
      dialog.close();
      void ui.action(() => ui.runSpeakerRelabel(numSpeakers));
    };
    form.append(modeLabel, element('p'), countLabel, error, controls);
    dialog.append(title, description, form); document.body.append(dialog);
    dialog.onclose = () => { dialog.remove(); relabel.focus(); };
    dialog.showModal(); mode.focus();
  });
  more.body.append(relabel);
  more.body.append($('cloud-cancel'));
  const source = button('record-open-source', '打开原链接', () => window.workbench.invoke('source', state.selected.id, 'source'));
  const copySource = button('record-copy-source', '拷贝原链接', async () => {
    await window.workbench.invoke('source', state.selected.id, 'copySource');
    ui.status('原链接已拷贝。');
  });
  const reveal = button('record-reveal-audio', '显示音频文件', () => window.workbench.invoke('source', state.selected.id, 'reveal'));
  more.body.append(source, copySource, reveal);
  deletion.body.append($('trash-record'));
  $('trash-record').textContent = '移到最近删除';
  const deleteDevice = button('record-delete-device', '从密盒删除…', () => ui.deleteSelectedDeviceFile());
  deletion.body.append(deleteDevice);
  const processing = document.querySelector('.editor-content > .cloud-actions');
  const processingNote = processing.nextElementSibling;
  processing.remove(); processingNote.remove();
  footer.replaceChildren(reprocess, exports.root, star, retitle, more.root, deletion.root, save);
  const toolbarItems = new Set(footer.children);
  new MutationObserver(() => {
    for (const child of [...footer.children]) if (!toolbarItems.has(child)) more.body.append(child);
  }).observe(footer, { childList: true });
  const watchRetitle = new MutationObserver(() => {
    const action = $('retitle-record');
    if (!action) return;
    action.hidden = true;
    new MutationObserver(update).observe(action, { attributes: true, attributeFilter: ['disabled'] });
    watchRetitle.disconnect();
  });
  watchRetitle.observe(more.body, { childList: true });

  const heading = document.querySelector('.list-heading');
  heading.append($('batch-mode')); $('batch-mode').textContent = '选择';
  const list = menu('record-list-menu', '导入、密盒、按场景看');
  list.root.classList.add('list-overflow');
  section(list.body, '导入');
  list.body.append(button('record-import-files', '从文件导入…', () => click('import-files')),
    button('record-import-link', '从链接导入…', () => click('import-link')));
  section(list.body, '密盒');
  const reload = button('record-reload-device', '重新读取密盒', () => click('device-list'));
  const download = button('record-download-device', '全部下载', () => click('device-sync'));
  list.body.append(reload, download);
  section(list.body, '按场景看');
  const sceneMenu = element('div', null, 'recording-scene-menu');
  list.body.append(sceneMenu);
  const filters = element('details', null, 'recording-extra-filters');
  filters.append(element('summary', '更多筛选与排序'), document.querySelector('.type-filters'), $('material-platform-filter'), document.querySelector('.advanced-filters'));
  list.body.append(filters); heading.append(list.root);
  let device = { connected: false, busy: false, files: [] };
  let configured = false;
  let cloudConfigured = false;
  const updateModels = async () => {
    const preferences = await api.getAutomation();
    configured = Boolean(preferences.analysisConfigured);
    cloudConfigured = Boolean(preferences.cloudASRConfigured) && preferences.asrMode !== 'cloud';
    update();
  };
  function update() {
    const item = state.selected;
    const busy = Boolean(state.cloudBusy || state.saving || state.trashBusy);
    const text = Boolean(item?.transcript?.trim());
    const unfinished = Boolean(transcriptRunOf(item));
    $('transcribe').textContent = unfinished && state.transcribingId !== item?.id ? '继续转写' : '重新转写';
    restart.hidden = !unfinished;
    reprocess.disabled = busy || !text;
    $('record-reprocess').disabled = reprocess.disabled;
    retitle.disabled = busy || !text || !configured || Boolean($('retitle-record')?.disabled);
    copy.disabled = !text || state.dirty;
    $('export-note').disabled = !item?.summary || state.dirty;
    for (const [format] of formats) $('record-export-' + format).hidden = !item?.audioAvailable;
    source.hidden = copySource.hidden = !item?.source;
    reveal.hidden = !item?.audioAvailable;
    const segmentsReady = item?.audioAvailable && Array.isArray(item.segments) && item.segments.length > 0 && item.segments.every((segment, index) =>
      segment && Number.isFinite(segment.start) && segment.start >= 0 && typeof segment.text === 'string' && (index === 0 || segment.start >= item.segments[index - 1].start));
    const labeled = segmentsReady && item.segments.some(segment => Number.isInteger(segment?.speaker));
    relabel.hidden = !segmentsReady;
    relabel.textContent = labeled ? '重新区分说话人' : '区分说话人';
    relabel.disabled = busy || state.dirty;
    deleteDevice.hidden = !deviceFileIdentity(item);
    deleteDevice.disabled = !device.connected || device.busy;
    if (cloud) cloud.disabled = busy || !item?.audioAvailable || !cloudConfigured;
    reload.disabled = !device.connected || device.busy || $('device-list').disabled;
    download.hidden = !device.files.some(file => !file.downloaded && file.id !== device.activeFileID);
    download.disabled = !device.connected || device.busy || $('device-sync').disabled;
    save.hidden = !state.dirty;
  }
  function updateMenus() {
    const sceneButton = (key, label) => {
      const node = button('record-scene-' + (key || 'all'), label, () => {
        $('filter-scene').value = key;
        $('filter-scene').dispatchEvent(new Event('change', { bubbles: true }));
      });
      node.setAttribute('aria-pressed', String($('filter-scene').value === key));
      return node;
    };
    const keys = new Set(state.items.filter(item => item.source == null && item.origin !== '语音输入').map(item => item.scene));
    sceneMenu.replaceChildren(sceneButton('', '全部场景'), ...Object.entries(scenes).filter(([key]) => keys.has(key)).map(([key, label]) => sceneButton(key, label)));
    projectMenu.body.replaceChildren(...[{ id: null, name: '未归类' }, ...state.projects].map(project =>
      button('record-project-' + (project.id || 'none'), project.name, async () => {
        if (state.dirty || state.saving) throw new Error('请先保存更改。');
        const id = state.selected.id;
        await api.moveRecording(id, project.id);
        await ui.refresh(id);
      })));
    update();
  }
  document.addEventListener('beanpod-selection', () => { updateMenus(); void updateModels().catch(error => ui.status(error.message)); });
  document.addEventListener('beanpod-transcript-mark', update);
  document.addEventListener('beanpod-library-changed', updateMenus);
  document.addEventListener('beanpod-device-changed', event => { device = event.detail; update(); });
  document.addEventListener('input', update);
  new MutationObserver(update).observe($('status'), { childList: true, characterData: true, subtree: true });
  for (const disclosure of [list.root, more.root, exports.root, deletion.root]) disclosure.addEventListener('toggle', () => { if (disclosure.open) updateMenus(); });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const openMenus = document.querySelectorAll('.native-overflow[open]');
    if (!openMenus.length) return;
    event.preventDefault(); event.stopImmediatePropagation();
    for (const node of openMenus) { node.open = false; node.firstElementChild.focus(); }
  }, true);
  document.addEventListener('click', event => {
    for (const node of document.querySelectorAll('.native-overflow[open]')) if (!node.contains(event.target)) node.open = false;
  });
  updateMenus();
  void updateModels().catch(error => ui.status(error.message));
}
