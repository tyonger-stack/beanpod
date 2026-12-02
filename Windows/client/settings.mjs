import './i18n.mjs';
import { symbol } from './symbols.mjs';
import { installModelRuntimeUI } from './model-runtime-ui.mjs';
const api = window.beanpod;
const $ = id => document.getElementById(id);
const panes = [{ id: 'general', label: '通用', icon: 'gearshape' }, { id: 'dictation', label: '语音输入', icon: 'mic' }, { id: 'models', label: '模型', icon: 'cpu' }, { id: 'vocabulary', label: '词库', icon: 'character.book.closed' }, { id: 'connect', label: '连接', icon: 'link' }];
let settings;
let modelRuntimeUI;
const localized = (zh, en) => window.beanpodI18n?.language === 'en' ? en : zh;
let activePane = 'general';
let connectionState;
function showPane(id, focus = false) {
  if (!panes.some(pane => pane.id === id)) return;
  for (const pane of panes) {
    const selected = pane.id === id;
    $(pane.id).hidden = !selected;
    $(`tab-${pane.id}`).setAttribute('aria-selected', String(selected));
    $(`tab-${pane.id}`).tabIndex = selected ? 0 : -1;
  }
  localStorage.setItem('settingsPane', id);
  activePane = id;
  document.title = panes.find(pane => pane.id === id).label;
  $('settings-window-title').textContent = document.title;
  document.querySelector('main').scrollTop = 0;
  if (id === 'connect') void refreshConnections();
  if (focus) $(`tab-${id}`).focus();
}
for (const pane of panes) {
  const tab = document.createElement('button');
  tab.type = 'button'; tab.id = `tab-${pane.id}`;
  tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', pane.id);
  tab.innerHTML = `${symbol(pane.icon)}<span>${pane.label}</span>`;
  tab.addEventListener('click', () => showPane(pane.id));
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = panes.indexOf(pane);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? panes.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + panes.length) % panes.length;
    showPane(panes[next].id, true);
  });
  document.querySelector('.tabs').append(tab);
}
for (const element of document.querySelectorAll('[data-icon]')) element.innerHTML = symbol(element.dataset.icon);
for (const button of document.querySelectorAll('[data-open-pane]')) button.onclick = () => showPane(button.dataset.openPane, true);
const miniature = dark => `<span class="mini-window${dark ? ' dark' : ''}" aria-hidden="true"><span class="mini-sidebar"><i></i><i></i><i></i><i></i></span><span class="mini-body"><i></i><i></i><i></i></span></span>`;
for (const [value, name] of [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']]) {
  const tile = document.createElement('button');
  tile.type = 'button'; tile.className = 'appearance-tile'; tile.dataset.appearance = value;
  tile.setAttribute('aria-label', name);
  tile.innerHTML = `${value === 'system' ? `<span class="mini-system">${miniature(false)}${miniature(true)}</span>` : miniature(value === 'dark')}<span><span class="appearance-check" aria-hidden="true">${symbol('circle')}</span> ${name}</span>`;
  tile.onclick = async () => {
    const tiles = [...document.querySelectorAll('[data-appearance]')];
    tiles.forEach(button => { button.disabled = true; });
    try { await api.updateSettings({ appearance: value }); settings = await api.getSettings(); renderSettings(); $('settings-status').textContent = '外观已保存。'; }
    catch (error) { $('settings-status').textContent = error.message; }
    finally { tiles.forEach(button => { button.disabled = false; }); }
  };
  document.querySelector('.appearance-options').append(tile);
}
function renderSettings() {
  void refreshDictationStatus();
  window.beanpodI18n?.setLanguage(settings.language || 'system');
  $('ask-keep').checked = settings.askKeep === true;
  const downloadChoice = $('download-model-choice').value;
  $('download-model-choice').replaceChildren(...settings.downloadableModels.map(model => new Option(`${model.name} · ${(model.bytes / 1e9).toFixed(2)} GB`, model.id)));
  if (downloadChoice) $('download-model-choice').value = downloadChoice;
  $('download-qwen').disabled = settings.modelDownloadActive === true;
  $('cancel-model-download').disabled = settings.modelDownloadActive !== true;
  if (settings.mcpCommand) { $('mcp-command').value = settings.mcpCommand.includes('--library') ? settings.mcpCommand : `"${settings.mcpCommand}" --library "C:\\资料库的绝对路径" mcp`; }
  for (const button of document.querySelectorAll('[data-appearance]')) {
    const selected = button.dataset.appearance === settings.appearance;
    button.setAttribute('aria-pressed', String(selected));
    button.querySelector('.appearance-check').innerHTML = symbol(selected ? 'checkmark.circle.fill' : 'circle');
  }
  for (const element of document.querySelectorAll('[data-preference]')) {
    const value = settings[element.dataset.preference];
    if (element.type === 'checkbox') element.checked = Boolean(value); else element.value = value;
  }
  for (const kind of ['asr', 'analysis']) {
    const mode = settings[kind === 'asr' ? 'asrMode' : 'analysisMode'];
    const config = mode === 'local' ? settings.models?.[kind + 'Local'] : mode === 'cloudFirst' ? settings.models?.[kind + 'Cloud'] || settings.models?.[kind + 'Local'] : settings.models?.[kind];
    $(`${kind}-status`).textContent = config ? '已保存' : '还没设置';
    $(`${kind}-summary`).textContent = config?.model || '';
  }
  $('corrections').replaceChildren();
  $('vocabulary-empty').hidden = Boolean(settings.corrections?.length);
  for (const [index, pair] of (settings.corrections || []).entries()) {
    const row = document.createElement('div'); row.className = 'row';
    const label = document.createElement('span'); label.textContent = `${pair.from} → ${pair.to}`;
    const button = document.createElement('button'); button.textContent = '移除';
    button.onclick = () => savePreference({ corrections: settings.corrections.filter((_, i) => i !== index) });
    row.append(label, button); $('corrections').append(row);
  }
  modelRuntimeUI?.render(settings);
  renderSupplementarySettings();
}
function renderSupplementarySettings() {
  if (!settings) return;
  const enabled = Boolean(settings.dictationEnabled);
  const toggle = settings.dictationMode === 'toggle';
  $('dictation-enable-label').textContent = toggle ? localized('按一下开始录音，再按一下输入文字', 'Press once to record, then again to insert text') : localized('按住按键录音，松开输入文字', 'Hold a key to record, release to insert text');
  $('dictation-enabled-hint').textContent = enabled ? localized(`已打开。使用「${settings.dictationShortcut}」试试。`, `Enabled. Try ${settings.dictationShortcut}.`) : localized('关着的时候，密盒助手不会监听任何按键。', 'When disabled, Mi Box Assistant does not listen for keys.');
  $('dictation-source-label').textContent = settings.captureSourceLabel || localized('声音来源未检查', 'Audio source not checked');
  $('dictation-usage').setAttribute('aria-disabled', String(!enabled));
  for (const control of $('dictation-usage').querySelectorAll('input,select,button')) control.disabled = !enabled || ['dictation-retention','share-dictation'].includes(control.id) && !settings.dictationHistory;
  const allowed = settings.dictationAccessibility;
  $('dictation-accessibility-label').textContent = api.platform === 'darwin' ? localized('辅助功能', 'Accessibility') : localized('输入到其他应用', 'Insert text into other apps');
  $('dictation-permission').textContent = allowed === true ? localized('已允许', 'Allowed') : allowed === false ? localized('未允许', 'Not allowed') : localized('由系统管理', 'Managed by the system');
  $('dictation-permission').classList.toggle('ok', allowed === true);
  if (connectionState) renderConnections();
}
function renderConnections() {
  const endpoint = connectionState.mcpRunning ? connectionState.mcpEndpoint : null;
  $('mcp-endpoint').textContent = endpoint || localized('未开启', 'Not running');
  $('copy-endpoint').disabled = !endpoint;
  const names = {bilibili:'哔哩哔哩',youtube:'YouTube',douyin:'抖音',red:'小红书',channels:'视频号'};
  const saved = Object.keys(connectionState.loginPlatforms || {}).filter(key => connectionState.loginPlatforms[key]);
  $('login-platforms').textContent = saved.length ? `${saved.map(key => names[key] || key).join('、')} · ${localized('已保存会话', 'Saved sessions')}` : localized('没有保存的平台会话。', 'No saved platform sessions.');
}
async function refreshConnections() {
  try { connectionState = await api.workbenchSettings('connections'); renderConnections(); }
  catch (error) { $('login-platforms').textContent = error.message; }
}
$('copy-endpoint').onclick = async () => { if (connectionState?.mcpRunning && connectionState.mcpEndpoint) await navigator.clipboard.writeText(connectionState.mcpEndpoint); };
const keepVideo = $('keep-video');
const videoSegments = document.createElement('div'); videoSegments.className = 'settings-segments'; videoSegments.setAttribute('role','group'); videoSegments.setAttribute('aria-label','保留画面');
for (const option of keepVideo.options) {
  const control = document.createElement('button'); control.type = 'button'; control.textContent = option.textContent; control.dataset.videoKeep = option.value;
  control.onclick = () => { keepVideo.value = option.value; keepVideo.dispatchEvent(new Event('change', {bubbles:true})); renderVideoChoice(); };
  videoSegments.append(control);
}
keepVideo.hidden = true; keepVideo.after(videoSegments);
function renderVideoChoice() { for (const button of videoSegments.children) button.setAttribute('aria-pressed', String(button.dataset.videoKeep === keepVideo.value)); }
api.workbenchSettings('read').then(value => {
  keepVideo.value = value.keepVideo; renderVideoChoice();
  $('video-storage-summary').textContent = Number.isFinite(value.videoStorageBytes) ? value.videoStorageBytes ? `${(value.videoStorageBytes / 1048576).toFixed(1)} MB` : localized('还没有', 'None yet') : localized('清理时检查', 'Checked when cleaning');
}).catch(error => { $('settings-status').textContent = error.message; });
window.addEventListener('beanpod-language', () => {
  document.title = window.beanpodI18n.t(panes.find(pane => pane.id === activePane).label);
  $('settings-window-title').textContent = document.title;
  renderSupplementarySettings();
});
async function savePreference(patch) {
  try { await api.updateSettings(patch); settings = await api.getSettings(); renderSettings(); $('settings-status').textContent = '设置已保存。'; }
  catch (error) { $('settings-status').textContent = error.message; renderSettings(); }
}
async function refreshDictationStatus(){
  const output=$('dictation-shortcut-status');
  try{const result=await api.dictation('status');output.textContent=result.error || (!result.enabled?localized('全局快捷键已关闭。','Global shortcut is disabled.'):result.shortcutRegistered?localized('已注册快捷键 '+result.shortcut,'Registered shortcut: '+result.shortcut):localized('快捷键被占用，请选择其他按键。','This shortcut is unavailable. Choose another key.'));}catch(error){output.textContent=error.message;}
}
$('dictation-status-check').onclick=refreshDictationStatus;
$('settings-dictation-trial').onclick=()=>api.dictation('trial').catch(error=>{$('dictation-shortcut-status').textContent=error.message;});
for (const element of document.querySelectorAll('[data-preference]')) element.onchange = () => savePreference({ [element.dataset.preference]: element.type === 'checkbox' ? element.checked : element.dataset.preference === 'dictationRetentionDays' ? Number(element.value) : element.value });
$('vocabulary-form').onsubmit = async event => {
  event.preventDefault();
  const from = $('correction-from').value.trim();
  if (!from) return;
  await savePreference({ corrections: [...settings.corrections.filter(pair => pair.from !== from), { from, to: $('correction-to').value }] });
  $('correction-from').value = ''; $('correction-to').value = '';
  $('vocabulary-form').querySelector('button').disabled = true;
};
$('vocabulary-form').querySelector('button').disabled = true;
$('correction-from').oninput = () => { $('vocabulary-form').querySelector('button').disabled = !$('correction-from').value.trim(); };
let editingKind = 'asr';
for (const button of document.querySelectorAll('[data-model-kind]')) button.onclick = () => {
  editingKind = button.dataset.modelKind;
  const config = settings.models?.[editingKind] || {};
  $('cloud-heading').textContent = editingKind.startsWith('asr') ? '转写服务' : '整理服务';
  const task = editingKind.startsWith('asr') ? 'asr' : 'analysis';
  const presets = settings.modelPresets.filter(preset => Object.hasOwn(preset, task));
  $('cloud-preset').replaceChildren(...presets.map(preset => { const option = document.createElement('option'); option.value = preset.id; option.textContent = preset.name; return option; }));
  $('cloud-preset').value = presets.find(preset => preset.baseURL === config.baseURL)?.id || 'custom';
  $('cloud-url').value = config.baseURL || '';
  $('cloud-model').value = config.model || '';
  $('cloud-timeout').value = config.timeoutSeconds || 120;
  $('cloud-key').value = ''; $('cloud-clear-key').checked = false;
  $('cloud-timestamps').checked = config.timestamps !== false;
  $('timestamps-label').hidden = !editingKind.startsWith('asr');
  $('cloud-error').textContent = '';
  $('cloud-dialog').showModal();
};
$('cloud-preset').onchange = () => {
  const preset = settings.modelPresets.find(value => value.id === $('cloud-preset').value);
  $('cloud-url').value = preset.baseURL; $('cloud-model').value = preset[editingKind.startsWith('asr') ? 'asr' : 'analysis'];
};
$('cloud-close').onclick = () => $('cloud-dialog').close();
$('cloud-dialog').addEventListener('close', () => { $('cloud-key').value = ''; });
$('cloud-form').onsubmit = async event => {
  event.preventDefault(); $('cloud-configure').disabled = true;
  try {
    await api.saveModel(editingKind, { baseURL: $('cloud-url').value, model: $('cloud-model').value, key: $('cloud-key').value, clearKey: $('cloud-clear-key').checked, timestamps: $('cloud-timestamps').checked, timeoutSeconds: Number($('cloud-timeout').value) });
    settings = await api.getSettings(); renderSettings(); $('cloud-dialog').close();
    $('settings-status').textContent = '服务设置已保存。尚未发送录音或文字。';
  } catch (error) { $('cloud-error').textContent = error.message; }
  finally { $('cloud-configure').disabled = false; }
};
for (const button of document.querySelectorAll('[data-test-model]')) button.onclick = async () => {
  button.disabled = true; $('settings-status').textContent = '正在测试连接…';
  try { $('settings-status').textContent = await api.testModel(button.dataset.testModel); }
  catch (error) { $('settings-status').textContent = error.message; }
  finally { button.disabled = false; }
};
$('ask-keep').onchange = async () => {
  $('ask-keep').disabled = true;
  try { await api.updateSettings({ askKeep: $('ask-keep').checked }); settings = await api.getSettings(); renderSettings(); $('settings-status').textContent = '录音保留偏好已保存。'; }
  catch (error) { renderSettings(); $('settings-status').textContent = error.message; }
  finally { $('ask-keep').disabled = false; }
};
$('copy-command').onclick = async () => {
  try { await navigator.clipboard.writeText($('mcp-command').value); $('settings-status').textContent = '已拷贝命令模板，请替换资料库路径。'; }
  catch { $('mcp-command').focus(); $('mcp-command').select(); $('settings-status').textContent = '请按 Ctrl+C 拷贝所选命令。'; }
};
showPane(new URLSearchParams(location.search).get('pane') || localStorage.getItem('settingsPane') || 'general');
api.onSettingsPane(pane => showPane(pane));
try { settings = await api.getSettings(); renderSettings(); }
catch (error) { $('settings-status').textContent = `无法读取设置：${error.message}`; }

for (const button of document.querySelectorAll('[data-local-provider]')) button.onclick = async () => {
  try { if (await api.chooseLocalModel(button.dataset.localProvider)) { settings = await api.getSettings(); renderSettings(); $('settings-status').textContent = '本机模型设置已保存。'; } }
  catch (error) { $('settings-status').textContent = error.message; }
};
$('bundled-model').onclick = async () => { try { await api.useBundledModel(); settings = await api.getSettings(); renderSettings(); $('settings-status').textContent = '已选用内置离线转写。'; } catch (error) { $('settings-status').textContent = error.message; } };

api.onModelDownload(progress => { $('download-qwen').disabled = progress.received !== progress.total; $('cancel-model-download').disabled = progress.received === progress.total; $('model-download-progress').textContent = `${(progress.received / 1048576).toFixed(0)} / ${(progress.total / 1048576).toFixed(0)} MB`; });
$('download-qwen').onclick = async () => {
  $('download-qwen').disabled = true; $('cancel-model-download').disabled = false; $('model-download-progress').textContent = '准备下载…';
  try { if (await api.downloadModel($('download-model-choice').value)) { settings = await api.getSettings(); renderSettings(); $('model-download-progress').textContent = '校验通过，已启用所选模型。'; } else $('model-download-progress').textContent = '未开始下载。'; }
  catch (error) { $('model-download-progress').textContent = error.message; }
  finally { $('download-qwen').disabled = false; $('cancel-model-download').disabled = true; }
};
$('cancel-model-download').onclick = () => api.cancelModelDownload();

$('check-system-speech').onclick = async () => {
  $('check-system-speech').disabled = true;
  try { const result = await api.systemRecognizers(); $('system-speech-status').textContent = result.reason; $('system-speech-language').replaceChildren(...result.recognizers.map(item => new Option(`${item.language} · ${item.name}`, item.id))); $('system-speech-language').disabled = $('use-system-speech').disabled = !result.available; }
  catch (error) { $('system-speech-status').textContent = error.message; }
  finally { $('check-system-speech').disabled = false; }
};
$('use-system-speech').onclick = async () => { try { await api.useSystemRecognizer($('system-speech-language').value); settings = await api.getSettings(); renderSettings(); $('system-speech-status').textContent = '已选用系统本机识别。首次转写可能需要系统授权。'; } catch (error) { $('system-speech-status').textContent = error.message; } };

modelRuntimeUI = installModelRuntimeUI({ api, getSettings: () => settings, reload: async () => { settings = await api.getSettings(); renderSettings(); } });
