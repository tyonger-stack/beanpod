import { symbol } from './symbols.mjs';
import { selectModel } from '../cloud/router.mjs';

export function analysisRouteStatus(settings, runtime) {
  const models = settings.models || {};
  const state = (ok, zh, en) => ({ ok, label: [zh, en] });
  function status(config) {
    if (!config) return state(false, '还没选模型', 'No model selected');
    if (config.provider) {
      if (!config.executable || !config.modelPath) return state(false, '本机配置不完整', 'Local setup incomplete');
      let inspected;
      try { inspected = selectModel(models, 'analysis', 'local'); } catch {}
      const checked = config.modelPath === inspected?.modelPath && config.executable === inspected?.executable ? runtime?.modelStatus?.analysisLocal : undefined;
      if (!checked) return state(false, '文件待检查', 'Files not yet checked');
      if (!checked.filesAvailable) return state(false, '模型或程序缺失', 'Model or runtime missing');
      const tool = runtime.tools?.find(item => item.id === 'llama-completion');
      if (!tool?.available || runtime.backendUsable === false) return state(false, '运行环境未就绪', 'Runtime not ready');
      return state(true, '文件已就绪', 'Files ready');
    }
    if (!config.baseURL || !config.model?.trim()) return state(false, '服务配置不完整', 'Service setup incomplete');
    let url;
    try { url = new URL(config.baseURL); } catch { return state(false, '服务地址无效', 'Invalid service address'); }
    if (!['https:', 'http:'].includes(url.protocol)) return state(false, '服务地址无效', 'Invalid service address');
    const preset = settings.modelPresets?.find(item => item.baseURL === config.baseURL);
    if (preset && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !config.hasKey) return state(false, '缺少服务密钥', 'Service key missing');
    return state(true, '已配置', 'Configured');
  }
  let route;
  try { route = selectModel(models, 'analysis', settings.analysisMode || 'selected'); }
  catch { return state(false, '还没选模型', 'No model selected'); }
  const primary = status(route);
  if (!route.fallback) return primary;
  const fallback = status(route.fallback);
  if (!primary.ok && fallback.ok) return { ...state(true, '本机备用已就绪', 'Local fallback ready'), warning: primary.label, fallbackOnly: true };
  return { ...primary, ...(!fallback.ok ? { warning: fallback.label, fallbackWarning: true } : {}) };
}

export function asrRouteStatus(settings, runtime) {
  const state = (ok, zh, en, configuredOnly = false) => ({ ok, label: [ok ? '已就绪' : '还差一步', ok ? 'Ready' : 'One more step'], detail: [zh, en], configuredOnly });
  let config;
  try { config = selectModel(settings.models || {}, 'asr', settings.asrMode || 'selected'); } catch {}
  if (!config) return state(false, '还没选模型', 'No model selected');
  if (config.provider === 'system') {
    const recognizers = runtime?.systemRecognizers;
    if (!recognizers) return state(false, '系统识别器待检查', 'System recognizer not yet checked');
    const installed = recognizers.recognizers?.some(item => item.id === config.recognizerId);
    return installed ? state(true, '已找到所选系统识别器，首次转写可能需要系统授权。', 'Selected system recognizer is installed; first use may require authorization.') : state(false, '未找到所选系统识别器，请重新检查并选择语言。', 'Selected system recognizer is unavailable; check again and choose a language.');
  }
  if (config.baseURL) {
    try { if (!['http:', 'https:'].includes(new URL(config.baseURL).protocol)) throw new Error(); } catch { return state(false, '服务地址无效', 'Invalid service address'); }
    if (!config.model?.trim()) return state(false, '服务配置不完整', 'Service setup incomplete');
    const preset = settings.modelPresets?.find(item => item.baseURL === config.baseURL);
    if (preset && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(config.baseURL).hostname) && !config.hasKey) return state(false, '缺少服务密钥', 'Service key missing');
    return state(true, '服务已配置，尚未验证实际转写。', 'Service configured; actual transcription has not been verified.', true);
  }
  if (!runtime) return state(false, '文件待检查', 'Files not yet checked');
  const effective = runtime.qwenASR?.effective;
  if (config.provider === 'qwen-asr' && effective) {
    if (effective.error) return state(false, effective.error, 'Selected model is incomplete. Check the model files below.');
    if (!effective.runtimeAvailable) return state(false, '运行环境未就绪', 'Runtime not ready');
    if (!effective.ready) return state(false, effective.error || '模型文件缺失', effective.error ? 'Selected model is incomplete. Check the model files below.' : 'Model files missing');
    return state(true, '所选模型文件和运行程序已就绪。', 'Selected model files and runtime are ready.');
  }
  if (runtime.modelStatus?.asrLocal?.filesAvailable !== true) return state(false, '模型或程序缺失', 'Model or runtime missing');
  return state(true, '模型文件和运行程序已就绪。', 'Model files and runtime are ready.');
}

export function supportsManagedQwen(platform, catalog = []) {
  return platform === 'win32' && ['0.6B', '1.7B'].every(tier => catalog.some(model => model.id === `qwen3-asr-dflash-${tier}`));
}

export function installModelRuntimeUI({ api, getSettings, reload, getModelDownload, startModelDownload, cancelModelDownload }) {
  const $ = id => document.getElementById(id);
  const localized = new Map();
  const accessibleNames = new Map();
  const english = () => window.beanpodI18n?.language === 'en';
  const text = (zh, en) => english() ? en : zh;
  function node(tag, zh, en = zh, className) {
    const element = document.createElement(tag);
    if (zh !== undefined) { element.dataset.noI18n = ''; localized.set(element, [zh, en]); element.textContent = text(zh, en); }
    if (className) element.className = className;
    return element;
  }
  function button(zh, en, action, id) {
    const control = node('button', zh, en);
    control.type = 'button';
    if (id) control.id = id;
    control.onclick = async () => {
      control.disabled = true;
      try { await action(); }
      catch (error) { $('settings-status').textContent = error.message; }
      finally { control.disabled = false; render(getSettings()); }
    };
    return control;
  }
  function heading(parent, zh, en, icon, badge) {
    const head = node('div', undefined, undefined, 'runtime-card-heading');
    const glyph = node('span'); glyph.innerHTML = symbol(icon); glyph.setAttribute('aria-hidden', 'true');
    head.append(glyph, node('h2', zh, en));
    if (badge) head.append(badge);
    parent.prepend(head);
  }
  function row(parent, zh, en, control) {
    const line = node('div', undefined, undefined, 'runtime-row');
    line.append(node('span', zh, en), control);
    parent.append(line);
    return line;
  }
  function segments(options, choose, id) {
    const group = node('div', undefined, undefined, 'runtime-segments');
    group.id = id; group.setAttribute('role', 'group');
    const names = { 'runtime-acceleration': ['加速方式', 'Acceleration'], 'asr-engine-segments': ['转写引擎', 'Transcription engine'], 'local-asr-models': ['本机转写模型', 'Local ASR model'], 'analysis-route-segments': ['整理路由', 'Analysis routing'], 'local-analysis-models': ['本机整理模型', 'Local analysis model'] };
    group.setAttribute('aria-label', text(...names[id]));
    accessibleNames.set(group, names[id]);
    for (const [value, zh, en = zh] of options) {
      const control = button(zh, en, () => choose(value));
      control.dataset.value = value; control.setAttribute('aria-pressed', 'false');
      group.append(control);
    }
    return group;
  }
  function selectSegment(group, value) {
    for (const control of group.children) control.setAttribute('aria-pressed', String(control.dataset.value === value));
  }
  const save = async patch => { await api.updateSettings(patch); await reload(); };
  const stylesheet = node('link'); stylesheet.rel = 'stylesheet'; stylesheet.href = 'model-runtime.css'; document.head.append(stylesheet);
  const root = $('models'); root.classList.add('runtime-models');
  const original = [...root.querySelectorAll(':scope > .model-card')];
  const [asrCard, analysisCard, manualCard, systemCard, downloadCard] = original;
  const runtimeCard = node('section', undefined, undefined, 'model-card runtime-card');
  runtimeCard.id = 'model-runtime-card';
  const runtimeBadge = node('span', '检查中', 'Checking', 'pill'); runtimeBadge.id = 'runtime-ready';
  heading(runtimeCard, '本机运行环境', 'Local runtime', 'cpu', runtimeBadge);
  const install = node('span'); install.id = 'runtime-installation';
  const runtimeActions = node('div', undefined, undefined, 'runtime-inline');
  runtimeActions.append(install, button('重新检查', 'Check again', () => inspect(true), 'runtime-recheck'));
  row(runtimeCard, '推理程序 llama.cpp', 'llama.cpp inference runtime', runtimeActions);
  runtimeCard.append(node('p', 'Qwen3-ASR、Gemma 4 E2B 和本机整理模型靠它运行；Paraformer 不需要它。', 'Qwen3-ASR, Gemma 4 E2B and local summaries use llama.cpp; Paraformer does not.'));
  const advanced = node('details'); advanced.id = 'runtime-advanced';
  advanced.append(node('summary', '高级', 'Advanced'));
  const acceleration = segments([['auto', '自动', 'Automatic'], ['cpu', 'CPU'], ['vulkan', 'Vulkan']], async value => { await save({ llamaAcceleration: value }); await inspect(true); }, 'runtime-acceleration');
  row(advanced, '加速方式', 'Acceleration', acceleration);
  const devices = node('div', undefined, undefined, 'runtime-device-info'); devices.id = 'runtime-devices';
  const toolInfo = node('div', undefined, undefined, 'runtime-tool-info'); toolInfo.id = 'runtime-tools';
  const observed = node('p'); observed.id = 'runtime-last-inference';
  const benchmarkStatus = node('p'); benchmarkStatus.id = 'runtime-benchmark-result'; benchmarkStatus.setAttribute('role', 'status');
  let benchmarkResult;
  function benchmarkText(result) {
    if (result.success === false) return text('测试失败，不能确认推理可用。', 'Test failed. Inference availability was not established.');
    const values = [String(result.backend || text('未知后端', 'Unknown backend'))];
    if (Number.isFinite(result.evalTokensPerSecond)) values.push(`${text('生成', 'Generation')} ${result.evalTokensPerSecond.toFixed(1)} token/s`);
    if (result.success && result.verifiedGpuOffload && Number.isFinite(result.offloadedLayers) && Number.isFinite(result.totalLayers)) values.push(`${result.offloadedLayers}/${result.totalLayers} ${text('层已在 GPU 上运行', 'layers ran on GPU')}`);
    if (Number.isFinite(result.speedup) && Number.isFinite(result.cpu?.evalTokensPerSecond)) values.push(`${text('本次 CPU 基准', 'CPU baseline for this run')} ${result.cpu.evalTokensPerSecond.toFixed(1)} token/s · ${result.speedup.toFixed(2)}×`);
    values.push(text('这是一次诊断测试，不代表实际大模型处理速度。', 'This is one diagnostic run, not a measure of real model workloads.'));
    return values.join(' · ');
  }
  advanced.append(devices, toolInfo, observed, button('测试本机推理', 'Test local inference', async () => {
    benchmarkResult = undefined;
    benchmarkStatus.textContent = text('正在运行本机测试…', 'Running local inference test…');
    try { benchmarkResult = await api.benchmarkRuntime(); benchmarkStatus.textContent = benchmarkText(benchmarkResult); }
    catch (error) { benchmarkStatus.textContent = text('测试失败：', 'Test failed: ') + error.message; throw error; }
    finally { await inspect(); }
  }, 'runtime-benchmark'), node('p', '没有配置本机整理模型时，首次测试会下载约 1.2 MB 的公开诊断模型。', 'If no local analysis model is configured, the first test downloads a public diagnostic model of about 1.2 MB.'), benchmarkStatus);
  runtimeCard.append(advanced); root.prepend(runtimeCard);

  for (const [card, kind, zh, en, icon] of [[asrCard, 'asr', '转写：把声音变成文字', 'Transcription: speech to text', 'waveform'], [analysisCard, 'analysis', '整理：写纪要、回答提问', 'Analysis: summaries and answers', 'doc.text']]) {
    card.querySelector('h2')?.remove();
    const status = $(`${kind}-status`);
    heading(card, zh, en, icon, status);
    card.querySelector(`[data-preference="${kind}Mode"]`).hidden = true;
    card.classList.add('runtime-task-card');
  }
  const providerChoices = [['qwen-asr', 'Qwen3-ASR'], ['gemma-asr', 'Gemma 4 E2B'], ['paraformer', 'Paraformer'], ['funasr-nano', 'Fun-ASR-Nano']];
  const downloads = { 'qwen-asr': 'qwen3-asr', 'gemma-asr': 'gemma4-asr', paraformer: 'paraformer', 'funasr-nano': 'funasr-nano', llama: 'qwen3-4b', 'gemma-text': 'gemma4-text' };
  let candidate = providerChoices.some(([value]) => value === getSettings().models?.asrLocal?.provider) ? getSettings().models.asrLocal.provider : 'qwen-asr';
  let analysisCandidate = getSettings().models?.analysisLocal?.family === 'gemma' ? 'gemma-text' : 'llama';
  const asrEngines = segments([['local', '本机', 'Local'], ['system', '系统识别', 'System'], ['cloud', '云端', 'Cloud'], ['gateway', '高阶网关/密盒', 'Gateway / Mi Box']], async value => { await save({ asrMode: value }); await inspect(); }, 'asr-engine-segments');
  asrCard.querySelector('.runtime-card-heading').after(row(asrCard, '引擎', 'Engine', asrEngines));
  const asrHelp = asrCard.querySelector(':scope > p');
  asrCard.id = 'transcription-model-card';
  const wave = asrCard.querySelector('.runtime-card-heading svg path');
  if (wave) wave.setAttribute('d', 'M6 8.5' + wave.getAttribute('d').split('m4-1.5')[1]);
  const asrReadiness = node('p'); asrReadiness.id = 'asr-readiness-detail';
  asrEngines.parentElement.after(asrReadiness);
  const correction = asrCard.querySelector('[data-preference="transcriptAssist"]').closest('label');
  correction.className = 'runtime-row';
  correction.firstChild.textContent = '';
  correction.prepend(node('span', '转写后纠错', 'Correct after transcription'));
  const correctionSelect = correction.querySelector('select');
  for (const [value, zh, en] of [['off', '关闭转写纠错', 'Correction off'], ['local', '仅本机纠错', 'Local correction only'], ['analysis', '跟随整理模型', 'Follow analysis model']]) {
    localized.set(correctionSelect.querySelector(`[value="${value}"]`), [zh, en]);
  }
  const correctionHint = correction.nextElementSibling;
  correctionHint.dataset.noI18n = '';
  localized.set(correctionHint, ['只纠正标点和明显识别错误，保留原文。仅本机模式不会回退到云端；跟随整理模型时，如配置了远程服务，只发送文字稿和相关纠错词库，不发送音频。', 'Corrects punctuation and clear recognition errors while preserving the original. Local-only mode never falls back to the cloud. Following the analysis model sends only text and relevant correction vocabulary to a configured remote service, never audio.']);
  const liveRow = $('live-transcript-assist').closest('label'); liveRow.className = 'runtime-toggle-row';
  asrEngines.parentElement.after(correction, liveRow, $('live-assist-help'), correctionHint);
  const localASR = node('div'); localASR.id = 'local-asr-options';
  const modelSegments = segments(providerChoices, async value => { candidate = value; verificationNote = ''; render(getSettings()); if (value === 'qwen-asr' && windowsDraft) { await save({ qwenASRTier: getSettings().qwenASRTier || 'auto' }); await inspect(true); } else if (runtime?.modelStatus?.[downloadID(value)]?.filesAvailable) { await api.selectDownloadedModel(downloadID(value)); await reload(); await inspect(true); } }, 'local-asr-models');
  row(localASR, '本机转写\n模型', 'Local ASR\nmodel', modelSegments);
  const speakerToggle = node('input'); speakerToggle.type = 'checkbox'; speakerToggle.id = 'qwen-speaker-diarization';
  const speakerRow = row(localASR, '录完后区分说话人', 'Identify speakers after recording', speakerToggle);
  speakerToggle.setAttribute('aria-label', text('录完后区分说话人', 'Identify speakers after recording'));
  accessibleNames.set(speakerToggle, ['录完后区分说话人', 'Identify speakers after recording']);
  speakerToggle.onchange = async () => {
    try { await save({ qwenSpeakerDiarization: speakerToggle.checked }); }
    catch (error) { $('settings-status').textContent = error.message; render(getSettings()); }
  };
  const speakerHint = node('p', '用本机模型在录完后按说话人分段。开启自动处理后适用于新录音和导入的音频，也可以手动重新转写。',
    'The local model groups speakers after recording. Turn on automatic processing for new recordings and imports, or retranscribe manually.');
  speakerHint.classList.add('runtime-speaker-help');
  localASR.append(speakerHint);
  const windowsDraft = supportsManagedQwen(api.platform, getSettings().downloadableModels);
  const draftToggle = node('input'); draftToggle.type = 'checkbox'; draftToggle.setAttribute('role', 'switch'); draftToggle.id = 'qwen-draft-enabled';
  const draftRow = row(localASR, 'DFlash 草稿模型加速', 'DFlash speculative decoding', draftToggle);
  draftToggle.setAttribute('aria-label', text('DFlash 草稿模型加速', 'DFlash speculative decoding'));
  accessibleNames.set(draftToggle, ['DFlash 草稿模型加速', 'DFlash speculative decoding']);
  draftToggle.onchange = async () => {
    try { await save({ qwenDraftEnabled: draftToggle.checked }); await inspect(true); }
    catch (error) { $('settings-status').textContent = error.message; render(getSettings()); }
  };
  draftRow.classList.add('runtime-toggle-row');
  speakerRow.classList.add('runtime-checkbox-row');
  const qwenPanel = node('div'); qwenPanel.id = 'qwen-model-options';
  const tierSelect = node('select'); tierSelect.id = 'qwen-asr-tier';
  accessibleNames.set(tierSelect, ['Qwen3-ASR 模型规格', 'Qwen3-ASR model size']);
  for (const [value, zh, en] of [['auto', '自动推荐', 'Automatic recommendation'], ['0.6B', '0.6B · 轻量', '0.6B · Lightweight'], ['1.7B', '1.7B · 更高精度', '1.7B · Higher accuracy']]) {
    const option = node('option', zh, en); option.value = value; tierSelect.append(option);
  }
  tierSelect.onchange = async () => { verificationNote = ''; verificationFailed = false; try { await save({ qwenASRTier: tierSelect.value }); await inspect(true); } catch (error) { $('settings-status').textContent = error.message; render(getSettings()); } };
  const qwenTitle = node('div', undefined, undefined, 'qwen-model-title');
  const qwenIcon = node('span'); qwenIcon.innerHTML = symbol('cpu');
  const qwenDescription = node('div'); qwenDescription.append(node('span', 'Qwen3-ASR'), node('p', '录音转写与语音输入共用模型和草稿设置。', 'Recording transcription and dictation share the model and draft settings.'));
  qwenTitle.append(qwenIcon, qwenDescription, tierSelect); qwenPanel.append(qwenTitle);
  const qwenRuntime = node('span', undefined, undefined, 'pill'); qwenRuntime.id = 'qwen-runtime-status';
  row(qwenPanel, 'llama.cpp 运行程序', 'llama.cpp runtime', qwenRuntime);
  const qwenTarget = node('span', undefined, undefined, 'pill'); qwenTarget.id = 'qwen-target-status';
  const targetRow = row(qwenPanel, '', '', qwenTarget);
  const qwenDraft = node('span', undefined, undefined, 'pill'); qwenDraft.id = 'qwen-matched-draft-status';
  const matchedRow = row(qwenPanel, '', '', qwenDraft);
  const currentModel = node('p'); currentModel.id = 'asr-current-model';
  localASR.append(currentModel);
  const fallbackHint = node('p'); fallbackHint.id = 'qwen-active-tier';
  const draftHint = node('p'); draftHint.id = 'qwen-draft-help';
  const qwenProgress = node('progress'); qwenProgress.id = 'qwen-model-progress'; qwenProgress.max = 1;
  const qwenNote = node('p'); qwenNote.id = 'qwen-model-note'; qwenNote.setAttribute('role', 'status');
  let verificationNote = '', verifying = false, verificationFailed = false, verificationTier;
  const selectedTier = () => runtime?.qwenASR?.selectedTier || (getSettings().qwenASRTier !== 'auto' && getSettings().qwenASRTier) || runtime?.qwenASR?.recommendedTier;
  const qwenDownload = button('下载主模型和匹配草稿', 'Download target and matching draft', async () => { verificationNote = ''; verificationFailed = false; await startModelDownload(`qwen3-asr-dflash-${selectedTier()}`); }, 'qwen-model-download');
  const qwenVerify = button('校验整套模型', 'Verify complete model', async () => {
    verificationTier = selectedTier(); verifying = true; verificationFailed = false; verificationNote = text('正在校验整套模型…', 'Verifying the complete model…'); render(getSettings());
    try { await api.verifyQwenModel(selectedTier()); verificationNote = text('主模型与匹配草稿已通过校验。', 'Target and matching draft verified.'); }
    catch (error) {
      verificationFailed = true;
      verificationNote = error.message.replace(/^Error invoking remote method 'models:verifyQwen': (?:Error: )?/u, '');
    }
    finally { verifying = false; await inspect(true); }
  }, 'qwen-model-verify');
  const qwenRecheck = button('重新检查', 'Check again', () => inspect(true), 'qwen-model-recheck');
  const qwenCancel = button('取消下载', 'Cancel download', cancelModelDownload, 'qwen-model-cancel');
  const qwenActions = node('div', undefined, undefined, 'runtime-inline'); qwenActions.append(qwenDownload, qwenVerify, qwenRecheck, qwenCancel);
  qwenPanel.append(draftRow, fallbackHint, draftHint, qwenProgress, qwenActions, qwenNote);
  const draftInfo = node('p'); draftInfo.id = 'qwen-draft-profile'; localASR.append(draftInfo);
  function downloadID(provider) {
    if (provider === 'qwen-asr' && windowsDraft) return runtime?.qwenASR?.tiers?.[selectedTier()]?.id || runtime?.draftProfile?.id;
    return downloads[provider];
  }
  const localStatus = node('p'); localStatus.id = 'local-asr-model-status'; localStatus.setAttribute('role', 'status');
  const actions = node('div', undefined, undefined, 'runtime-inline');
  const activate = button('使用已下载模型', 'Use downloaded model', async () => {
    if (candidate === 'whisper') await api.useBundledModel(); else await api.selectDownloadedModel(downloadID(candidate));
    await save({ asrMode: 'local' }); await inspect(true);
  }, 'local-asr-activate');
  const choose = button('选择模型文件…', 'Choose model files…', () => document.querySelector(`[data-local-provider="${candidate}"]`).click(), 'local-asr-choose');
  actions.append(activate, choose);
  const directDownloads = [];
  function downloadControls(kind, slot, provider) {
    const group = node('div', undefined, undefined, 'runtime-direct-download');
    const start = button('下载', 'Download', () => startModelDownload(downloadID(provider())), `local-${kind}-download`);
    const cancel = button('取消下载', 'Cancel download', cancelModelDownload, `local-${kind}-download-cancel`);
    const status = node('span'); status.id = `local-${kind}-download-status`; status.setAttribute('role', 'status');
    group.append(start, cancel, status);
    directDownloads.push({ group, start, cancel, status, slot, provider });
    return group;
  }
  const modelFile = node('div', undefined, undefined, 'runtime-inline');
  const asrManagement = node('details', undefined, undefined, 'runtime-model-management');
  asrManagement.id = 'local-asr-management';
  asrManagement.append(node('summary', '管理…', 'Manage…'), actions, node('p', '选择已安装模型会切换转写模型；缺少文件时请先下载。手动选择模型文件可保留自定义配置。', 'Selecting an installed model switches transcription. Download missing files first. Choose model files manually to use a custom configuration.'));
  modelFile.classList.add('runtime-model-files');
  modelFile.append(localStatus, downloadControls('asr', 'asrLocal', () => candidate), asrManagement);
  const modelFileRow = row(localASR, '模型文件', 'Model files', modelFile);
  localASR.append(qwenPanel, speakerRow, speakerHint);
  const qwenDetails = node('details', undefined, undefined, 'runtime-extra'); qwenDetails.id = 'qwen-advanced'; qwenDetails.append(node('summary', '高级模型管理', 'Advanced model management'), draftInfo);
  asrCard.append(localASR);
  const systemWrap = node('div'); systemWrap.id = 'runtime-system-options';
  systemCard.querySelector('h2')?.remove(); systemCard.classList.remove('model-card'); systemWrap.append(systemCard); asrCard.append(systemWrap);
  const asrService = asrCard.querySelector('.line'); asrCard.append(asrService);
  const asrTest = asrService.querySelector('[data-test-model]');
  const analysisHelp = analysisCard.querySelector(':scope > p');
  const cloudRetranscribe = node('span', '云端重转', 'Cloud retranscription');
  asrService.prepend(cloudRetranscribe);
  asrService.classList.add('runtime-service-row');
  const retranscribeHint = node('p', '本机转得不准的录音，可以在录音页的「⋯」菜单里按需交给云端再转一遍。', 'When local transcription needs improvement, use the recording actions menu to transcribe it again with the cloud service.');
  asrCard.append(retranscribeHint);
  localASR.append(asrHelp);
  const cloudHelp = node('p'); asrCard.insertBefore(cloudHelp, asrService);

  const analysisRoutes = segments([['cloudFirst', '云端优先', 'Cloud first'], ['cloud', '只用云端', 'Cloud only'], ['local', '只用本机', 'Local only'], ['gateway', '高阶网关/密盒', 'Gateway / Mi Box']], value => save({ analysisMode: value }), 'analysis-route-segments');
  const analysisService = analysisCard.querySelector('.line');
  const analysisTest = analysisService.querySelector('[data-test-model]');
  const analysisServiceLabel = node('span'); analysisService.prepend(analysisServiceLabel);
  analysisService.classList.add('runtime-service-row');
  const analysisRouting = node('div', undefined, undefined, 'runtime-analysis-routing');
  analysisRouting.append(analysisRoutes, analysisHelp);
  analysisCard.querySelector('.runtime-card-heading').after(analysisRouting);
  const localAnalysis = node('div'); localAnalysis.id = 'local-analysis-options';
  const analysisModels = segments([['llama', 'Qwen3'], ['gemma-text', 'Gemma 4 E2B']], value => { analysisCandidate = value; render(getSettings()); }, 'local-analysis-models');
  row(localAnalysis, '本机整理模型', 'Local analysis model', analysisModels);
  const analysisLocalStatus = node('p'); analysisLocalStatus.id = 'local-analysis-model-status';
  const analysisActions = node('div', undefined, undefined, 'runtime-inline');
  analysisActions.append(button('使用已下载模型', 'Use downloaded model', async () => { await api.selectDownloadedModel(downloads[analysisCandidate]); await reload(); await inspect(true); }, 'local-analysis-activate'), button('选择模型文件…', 'Choose model files…', () => document.querySelector(`[data-local-provider="${analysisCandidate}"]`).click()));
  const analysisManagement = node('details', undefined, undefined, 'runtime-model-management');
  analysisManagement.id = 'local-analysis-management';
  analysisManagement.append(node('summary', '管理…', 'Manage…'), analysisActions);
  const analysisFiles = node('div', undefined, undefined, 'runtime-inline runtime-model-files'); analysisFiles.append(analysisLocalStatus, downloadControls('analysis', 'analysisLocal', () => analysisCandidate), analysisManagement);
  row(localAnalysis, '模型文件', 'Model files', analysisFiles);
  analysisCard.append(localAnalysis, analysisService);

  const translation = node('section', undefined, undefined, 'model-card'); translation.id = 'translation-defaults-card';
  const translationStatus = node('span', undefined, undefined, 'pill'); translationStatus.id = 'translation-model-status';
  heading(translation, '翻译：把外语译成你要的语言', 'Translation: choose your language', 'character.bubble', translationStatus);
  function preferenceSelect(key, options, id) {
    const select = node('select'); select.id = id;
    for (const [value, zh, en = zh] of options) { const option = node('option', zh, en); option.value = value; select.append(option); }
    select.onchange = () => { void save({ [key]: select.value }).catch(error => { $('settings-status').textContent = error.message; render(getSettings()); }); };
    return select;
  }
  const translationLanguage = preferenceSelect('translationLanguage', [['简体中文', '简体中文', 'Simplified Chinese'], ['繁體中文', '繁體中文', 'Traditional Chinese'], ['English', 'English'], ['日本語', '日本語'], ['한국어', '한국어'], ['Français','Français'], ['Deutsch','Deutsch'], ['Español','Español']], 'translation-default-language');
  accessibleNames.set(translationLanguage, ['译成', 'Translation language']);
  const translationStyle = preferenceSelect('translationStyle', [['general','通用','General'], ['tech','科技','Technology'], ['fiction','小说','Fiction'], ['academic','学术','Academic'], ['news','新闻','News'], ['forum','社交论坛','Social forum'], ['spoken','口播字幕','Spoken subtitles'], ['custom','自定义','Custom']], 'translation-default-style');
  const translationPrompt = node('textarea'); translationPrompt.maxLength = 2000;
  accessibleNames.set(translationPrompt, ['自定义提示词', 'Custom translation instructions']);
  translationPrompt.onchange = () => { void save({ translationPrompt: translationPrompt.value }).catch(error => { $('settings-status').textContent = error.message; }); };
  accessibleNames.set(translationStyle, ['默认风格', 'Translation style']);
  row(translation, '译成', 'Translate into', translationLanguage); row(translation, '默认风格', 'Default style', translationStyle);
  const styleHint = node('p'); styleHint.id = 'translation-style-hint'; translation.append(styleHint);
  const customStyleRow = row(translation, '自定义提示词', 'Custom instructions', translationPrompt);
  const autoTranslate = node('input');
  autoTranslate.type = 'checkbox'; autoTranslate.style.width = 'auto'; autoTranslate.id = 'auto-translate-material';
  autoTranslate.onchange = () => { void save({autoTranslate:autoTranslate.checked}).catch(error => { $('settings-status').textContent=error.message; render(getSettings()); }); };
  row(translation, '外语素材整理完自动翻译', 'Automatically translate foreign-language materials after analysis', autoTranslate);
  translation.append(node('p', '用上面选定的整理模型逐句翻译。', 'Translates sentence by sentence with the analysis model selected above.'));
  analysisCard.after(translation);
  const manualDetails = node('details', undefined, undefined, 'runtime-extra'); manualDetails.id = 'manual-model-options'; manualDetails.append(node('summary', '手动选择推理程序和模型文件', 'Choose runtime and model files manually'), manualCard); root.append(manualDetails);
  const connectionTests = node('div', undefined, undefined, 'model-card');
  row(connectionTests, '转写服务', 'Transcription service', asrTest);
  row(connectionTests, '整理服务', 'Analysis service', analysisTest);
  manualDetails.append(qwenDetails, connectionTests);
  const downloadDetails = node('details', undefined, undefined, 'runtime-extra'); downloadDetails.id = 'model-download-options'; downloadDetails.append(node('summary', '模型下载与校验', 'Model downloads and verification'), downloadCard); root.append(downloadDetails);
  let runtime, inspectedModels, requestedInspection, inspectionRevision = 0;
  const modelSignature = () => JSON.stringify([getSettings().asrMode, getSettings().models?.asr, getSettings().models?.asrSystem, getSettings().models?.asrLocal, getSettings().models?.analysisLocal, getSettings().models?.analysis, getSettings().llamaAcceleration, getSettings().qwenASRTier, getSettings().qwenDraftEnabled]);
  function selectedConfig(settings, kind) {
    const mode = settings[`${kind}Mode`];
    if (mode === 'cloudFirst') return settings.models?.[kind+'Cloud'] || settings.models?.[kind+'Local'];
    return settings.models?.[mode === 'gateway' ? kind + 'Gateway' : mode === 'system' ? 'asrSystem' : mode === 'cloud' || mode === 'cloudFirst' ? kind + 'Cloud' : mode === 'local' ? kind + 'Local' : kind];
  }
  function localDescription(settings, slot, provider) {
    const config = settings.models?.[slot];
    const matches = provider === 'gemma-text' ? config?.family === 'gemma' : provider === 'llama' ? config?.provider === 'llama' && config.family !== 'gemma' : config?.provider === provider;
    if (!matches) return runtime?.modelStatus?.[downloadID(provider)]?.filesAvailable
      ? text('已下载，尚未启用', 'Downloaded, not activated')
      : text('还没下载', 'Not downloaded');
    const status = inspectedModels === modelSignature() ? runtime?.modelStatus?.[slot] : undefined;
    const name = providerChoices.find(option => option[0] === provider)?.[1] || config.model || provider;
    return `${name} · ${status?.filesAvailable === true ? text('已下载', 'Downloaded') : status?.filesAvailable === false ? text('模型文件缺失', 'Model files missing') : text('文件待检查', 'Files not yet checked')}`;
  }
  function render(settings) {
    if (runtime && requestedInspection !== modelSignature()) void inspect();
    for (const [element, labels] of localized) element.textContent = text(...labels);
    for (const [element, labels] of accessibleNames) element.setAttribute('aria-label', text(...labels));
    const asrConfig = selectedConfig(settings, 'asr');
    const asrMode = settings.asrMode === 'selected' ? asrConfig?.provider === 'system' ? 'system' : asrConfig?.baseURL ? 'cloud' : 'local' : settings.asrMode;
    const analysisMode = settings.analysisMode === 'selected' ? selectedConfig(settings, 'analysis')?.baseURL ? 'cloud' : 'local' : settings.analysisMode;
    selectSegment(asrEngines, asrMode); selectSegment(modelSegments, candidate); selectSegment(analysisRoutes, analysisMode); selectSegment(analysisModels, analysisCandidate);
    selectSegment(acceleration, settings.llamaAcceleration || 'auto');
    localASR.hidden = asrMode !== 'local'; systemWrap.hidden = asrMode !== 'system';
    cloudHelp.hidden = asrMode !== 'cloud';
    const asrAddress = settings.models?.asrCloud?.baseURL;
    cloudHelp.textContent = asrAddress ? text('录音会发给你设置的转写服务。', 'Audio is sent to your configured transcription service.')
        : text('还没设置转写服务，先点下面的「设置…」。', 'Configure a transcription service below first.');
    asrService.hidden = false;
    cloudRetranscribe.textContent = asrMode === 'gateway' ? text('密盒转写服务', 'Gateway transcription') : asrMode === 'cloud' ? text('云端转写服务', 'Cloud transcription') : text('云端重转', 'Cloud retranscription');
    retranscribeHint.hidden = ['cloud', 'gateway'].includes(asrMode);
    asrService.classList.toggle('divided', !['cloud', 'gateway'].includes(asrMode));
    asrHelp.textContent = candidate === 'paraformer' ? text('在这台电脑上运行，录音不会上传。Paraformer 使用自己的转写程序，不需要 llama.cpp。', 'Runs on this computer without uploading recordings. Paraformer uses its own runtime, without llama.cpp.') : candidate === 'funasr-nano' ? text('使用本机 CPU 转写。录音不会上传。', 'Transcribes on the local CPU without uploading recordings.') : text('在这台电脑上运行，录音不会上传。', 'Runs on this computer without uploading recordings.');
    analysisHelp.textContent = analysisMode === 'local' ? text('在这台电脑上生成纪要，文字不会上传。', 'Generates summaries on this computer without uploading text.') : analysisMode === 'gateway' ? text('使用密盒上配置的模型整理纪要、回答提问和翻译。', 'Uses the model configured on your gateway for summaries, questions and translation.') : text('文字发送到所选整理服务。云端优先时，失败后使用已配置的本机模型。', 'Text is sent to the selected analysis service. Cloud-first mode falls back to the configured local model if the cloud request fails.');
    localAnalysis.hidden = !['local', 'cloudFirst'].includes(analysisMode);
    const asrSlot = asrMode === 'gateway' ? 'asrGateway' : 'asrCloud';
    const analysisSlot = analysisMode === 'gateway' ? 'analysisGateway' : 'analysisCloud';
    analysisServiceLabel.textContent = analysisMode === 'gateway' ? text('密盒整理服务', 'Gateway analysis') : text('云端整理服务', 'Cloud analysis');
    asrService.querySelector('[data-model-kind]').dataset.modelKind = asrSlot;
    asrTest.dataset.testModel = asrSlot;
    analysisCard.querySelector('[data-model-kind]').dataset.modelKind = analysisSlot;
    analysisTest.dataset.testModel = analysisSlot;
    analysisService.hidden = analysisMode === 'local';
    asrService.querySelector('[data-model-kind]').textContent = settings.models?.[asrSlot] ? text('更改…', 'Change…') : text('设置…', 'Configure…');
    analysisService.querySelector('[data-model-kind]').textContent = settings.models?.[analysisSlot] ? text('更改…', 'Change…') : text('设置…', 'Configure…');
    const asrState = asrRouteStatus(settings, inspectedModels === modelSignature() ? runtime : undefined);
    $('asr-status').textContent = text(...asrState.label);
    $('asr-status').classList.toggle('ok', asrState.ok);
    $('asr-status').title = text(...asrState.detail);
    asrReadiness.textContent = text(...asrState.detail);
    asrReadiness.hidden = asrState.ok && !asrState.configuredOnly;
    for (const [element, slot] of [[$('asr-summary'), asrSlot], [$('analysis-summary'), analysisSlot]]) {
      const config = settings.models?.[slot];
      const preset = slot.endsWith('Cloud') && settings.modelPresets?.find(value => value.baseURL === config?.baseURL);
      element.textContent = config ? [preset?.name, config.model].filter(Boolean).join(' · ') : text('还没设置', 'Not configured');
    }
    currentModel.textContent = text('当前转写模型', 'Current transcription model') + ' · ' + (settings.models?.asrLocal?.model || text('还没选模型', 'No model selected'));
    currentModel.hidden = settings.models?.asrLocal?.provider === candidate && !runtime?.qwenASR?.effective?.custom;
    if (candidate === 'qwen-asr' && runtime?.qwenASR?.effective?.custom) currentModel.textContent = text('当前使用自定义模型', 'Using custom model') + ' · ' + (settings.models?.asrLocal?.model || 'Qwen3-ASR');
    localStatus.textContent = localDescription(settings, 'asrLocal', candidate);
    const qwen = inspectedModels === modelSignature() ? runtime?.qwenASR : undefined;
    const tier = qwen?.selectedTier || (settings.qwenASRTier !== 'auto' && settings.qwenASRTier) || qwen?.recommendedTier;
    const bundle = qwen?.tiers?.[tier];
    qwenPanel.hidden = !windowsDraft || candidate !== 'qwen-asr';
    qwenDetails.hidden = !windowsDraft || candidate !== 'qwen-asr';
    modelFileRow.hidden = windowsDraft && candidate === 'qwen-asr';
    if (windowsDraft && candidate === 'qwen-asr') qwenDetails.append(asrManagement);
    else modelFile.append(asrManagement);
    tierSelect.value = settings.qwenASRTier || 'auto';
    tierSelect.options[0].textContent = text('自动推荐', 'Automatic recommendation') + (qwen?.recommendedTier ? `（${qwen.recommendedTier}）` : text('（检查中）', ' (checking)'));
    const pill = (element, ready, yes, no) => { element.classList.toggle('ok', ready === true); element.textContent = ready == null ? text('待检查', 'Not yet checked') : ready ? text(...yes) : text(...no); };
    pill(qwenRuntime, qwen?.runtimeAvailable, qwen?.runtimeBundled ? ['应用内置', 'Bundled with app'] : ['已安装', 'Installed'], ['未找到，请重新安装应用', 'Not found; reinstall the app']);
    pill(qwenTarget, bundle?.targetReady, ['已下载', 'Downloaded'], ['未下载', 'Not downloaded']);
    pill(qwenDraft, bundle?.pairReady, ['已下载', 'Downloaded'], ['未下载', 'Not downloaded']);
    targetRow.firstChild.textContent = `${tier || 'Qwen3-ASR'} ` + text('主模型 + 音频编码器', 'target + audio encoder');
    matchedRow.firstChild.textContent = `${tier || 'Qwen3-ASR'} DFlash ` + text('匹配草稿', 'matching draft');
    fallbackHint.hidden = !qwen?.activeTier || qwen.activeTier === tier || settings.qwenASRTier !== 'auto' && settings.qwenASRTier != null;
    fallbackHint.textContent = text(`当前使用已安装的 ${qwen?.activeTier}；下载推荐模型后自动切换。`, `Currently using installed ${qwen?.activeTier}; downloading the recommended model switches automatically.`);
    draftHint.textContent = settings.qwenDraftEnabled !== false ? text('主模型和草稿规格必须一致；启用加速时需要整套模型就绪。', 'Target and draft sizes must match. Acceleration requires the complete model pair.') : text('草稿加速已关闭，识别只使用主模型和音频编码器。', 'Draft acceleration is off. Recognition uses only the target model and audio encoder.');
    const download = getModelDownload();
    const qwenBusy = download.busy || verifying;
    qwenDownload.hidden = bundle?.pairReady === true && !(verificationFailed && verificationTier === tier);
    qwenVerify.hidden = bundle?.pairReady !== true;
    qwenDownload.disabled = qwenBusy || !tier;
    qwenVerify.disabled = qwenBusy || !api.verifyQwenModel;
    tierSelect.disabled = qwenBusy;
    qwenRecheck.disabled = qwenBusy;
    qwenCancel.hidden = !download.busy; qwenCancel.disabled = !download.canCancel;
    qwenProgress.hidden = !qwenBusy;
    if (download.total > 0 && !verifying) qwenProgress.value = Math.min(1, (download.received || 0) / download.total); else qwenProgress.removeAttribute('value');
    qwenNote.textContent = verificationNote && verificationTier === tier ? verificationNote : download.id === `qwen3-asr-dflash-${tier}` ? download.message : download.busy ? text('另一个模型正在下载。', 'Another model is downloading.') : '';
    asrHelp.hidden = windowsDraft && candidate === 'qwen-asr';
    const wantsDraft = windowsDraft && candidate === 'qwen-asr' && settings.qwenDraftEnabled !== false;
    const profile = runtime?.draftProfile;
    const active = settings.models?.asrLocal;
    draftRow.hidden = candidate !== 'qwen-asr';
    draftToggle.checked = settings.qwenDraftEnabled !== false;
    speakerRow.hidden = candidate !== 'qwen-asr';
    speakerHint.hidden = speakerRow.hidden;
    speakerToggle.checked = settings.qwenSpeakerDiarization === true;
    draftInfo.hidden = !wantsDraft;
    if (wantsDraft) {
      const lines = [];
      if (profile) {
        lines.push(text('硬件推荐', 'Recommended') + ' · Qwen3-ASR ' + profile.tier + ' + DFlash');
        lines.push(text('可用内存', 'Free RAM') + ' ' + profile.freeGiB.toFixed(1) + ' GiB · ' +
          text('可用显存', 'Free VRAM') + ' ' + profile.gpuGiB.toFixed(1) + ' GiB');
      } else lines.push(text('正在评估本机硬件…', 'Assessing hardware…'));
      if (active?.draftTier) lines.push(text('当前配置', 'Configured') + ' · ' + active.draftTier + ' + DFlash');
      const measured = profile?.calibration;
      if (measured) {
        if (measured.highAttempt) lines.push(text('上次 1.7B 实时转写检查未通过，自动模式建议使用 0.6B', 'The last 1.7B real-time check failed; automatic mode recommends 0.6B'));
        const label = text('语音实测', 'Audio test') + ' · ' + measured.testedTier;
        lines.push(measured.elapsedMs == null ? label + text(' 未完成，自动模式建议使用 0.6B', ' could not finish; automatic mode recommends 0.6B')
          : label + ' · ' + text('处理 11 秒录音耗时 ', '11 s of audio in ') + (measured.elapsedMs / 1000).toFixed(1) + ' s');
      }
      const last = runtime?.lastAsrDraft;
      if (last && last.tier === active?.draftTier) lines.push(last.fallback
        ? text('上次转写使用了主模型回退。', 'Last transcription used the target model alone.')
        : text('最近一段音频的草稿采纳', 'Draft tokens accepted for the latest clip') + ' ' + last.accepted + '/' + last.proposed + ' · ' + last.backend);
      draftInfo.textContent = lines.join('。 ');
    }
    activate.disabled = wantsDraft && !runtime?.modelStatus?.[downloadID(candidate)]?.filesAvailable;
    analysisLocalStatus.textContent = localDescription(settings, 'analysisLocal', analysisCandidate);
    const transfer = getModelDownload();
    for (const control of directDownloads) {
      const provider = control.provider(), id = downloadID(provider);
      const config = settings.models?.[control.slot];
      const matches = provider === 'gemma-text' ? config?.family === 'gemma' : provider === 'llama' ? config?.provider === 'llama' && config.family !== 'gemma' : config?.provider === provider;
      const checked = inspectedModels === modelSignature() ? runtime?.modelStatus?.[id] : undefined;
      const pair = provider === 'qwen-asr' && wantsDraft;
      const installed = pair
        ? checked?.filesAvailable === true && config?.draftTier === profile?.tier && runtime?.modelStatus?.[control.slot]?.filesAvailable === true
        : checked?.filesAvailable === true || matches && inspectedModels === modelSignature() && runtime?.modelStatus?.[control.slot]?.filesAvailable === true;
      const manifest = settings.downloadableModels?.find(model => model.id === id);
      const listed = Boolean(manifest);
      control.start.title = manifest ? `${text('下载', 'Download')} ${manifest.name} · ${(manifest.bytes / 1e9).toFixed(2)} GB` : '';
      control.start.setAttribute('aria-label', control.start.title || text('下载', 'Download'));
      control.start.hidden = !listed || !checked || installed;
      control.start.disabled = transfer.busy;
      control.start.dataset.modelId = id || '';
      control.start.textContent = transfer.id === id && transfer.phase === 'failed' ? text('重试', 'Retry') : text('下载', 'Download');
      control.cancel.hidden = !transfer.busy;
      control.cancel.disabled = !transfer.canCancel;
      control.status.textContent = transfer.id === id || transfer.busy ? transfer.message : '';
      if (transfer.busy && transfer.id !== id) {
        const name = settings.downloadableModels?.find(model => model.id === transfer.id)?.name;
        if (name) control.status.textContent = `${name} · ${transfer.message}`;
      }
      control.group.hidden = control.start.hidden && control.cancel.hidden && !control.status.textContent;
    }
    translationLanguage.value = settings.translationLanguage || '简体中文'; translationStyle.value = settings.translationStyle || 'general';
    const styleHints = { general: ['准确、通顺，读起来像中文母语者写的。', 'Accurate, fluent, and natural in the target language.'], tech: ['术语、产品名、代码和 API 名保留原文。', 'Preserve technical terms, product names, code and API names.'], fiction: ['保留人物口吻、语气和节奏，文学性优先。', 'Preserve character voice, tone and rhythm.'], academic: ['术语规范、句式严谨，长句可拆分，不加主观发挥。', 'Use precise terminology and formal phrasing without added opinions.'], news: ['简洁客观，人名地名用通行译法。', 'Be concise and objective, with established translations of names.'], forum: ['口语化，保留梗和语气，缩写意译。', 'Use conversational language, preserving tone and idioms.'], spoken: ['短句、适合朗读，便于做字幕或配音。', 'Use short sentences suitable for speech and subtitles.'], custom: ['用你在设置里写的提示词。', 'Use your custom instructions.'] };
    styleHint.textContent = text(...(styleHints[translationStyle.value] || styleHints.general));
    customStyleRow.hidden = translationStyle.value !== 'custom';
    autoTranslate.checked = Boolean(settings.autoTranslate);
    if (document.activeElement !== translationPrompt) translationPrompt.value = settings.translationPrompt || '';
    const analysisState = analysisRouteStatus(settings, inspectedModels === modelSignature() ? runtime : undefined);
    const analysisBadge = $('analysis-status');
    analysisBadge.textContent = text(...analysisState.label);
    translationStatus.textContent = analysisState.ok ? text('使用整理模型', 'Uses analysis model') : text(...analysisState.label);
    for (const badge of [analysisBadge, translationStatus]) {
      badge.classList.toggle('ok', analysisState.ok);
      badge.title = [analysisState.warning ? text(analysisState.fallbackWarning ? '本机备用' : '云端服务', analysisState.fallbackWarning ? 'Local fallback' : 'Cloud service') + ' · ' + text(...analysisState.warning) : '', analysisState.fallbackOnly ? text('云端请求失败后使用本机模型。', 'Uses the local model after the cloud request fails.') : '', analysisState.ok ? text('配置检查通过，尚未确认实际推理。', 'Configuration checks passed; inference has not been verified.') : text(...analysisState.label)].filter(Boolean).join(' ');
    }
    if (benchmarkResult) benchmarkStatus.textContent = benchmarkText(benchmarkResult);
    if (runtime) {
      const ready = runtime.available && runtime.backendUsable !== false;
      runtimeBadge.textContent = ready ? text('已就绪', 'Ready') : text('需要配置', 'Setup required'); runtimeBadge.classList.toggle('ok', ready === true);
      install.textContent = runtime.available ? text('已安装', 'Installed') : text('未通过检查', 'Check not passed');
      devices.textContent = `${text('当前选择的后端', 'Selected backend')} · ${runtime.backend || text('未知', 'Unknown')}\n${(runtime.devices || []).map(device => device.name).join('\n') || (runtime.requested === 'cpu' ? text('已选择 CPU 模式', 'CPU mode selected') : text('没有检测到 GPU 设备', 'No GPU devices detected'))}${runtime.reason ? '\n' + (window.beanpodI18n?.t(runtime.reason) || runtime.reason) : ''}`;
      toolInfo.replaceChildren(...(runtime.tools || []).map(tool => Object.assign(node('p'), {textContent: `${tool.id} · ${tool.available ? text('可用', 'Available') : text('不可用', 'Unavailable')}${tool.version ? ' · ' + tool.version : ''}${tool.path ? '\n' + tool.path : ''}`})));
      const last = runtime.lastInference;
      observed.textContent = !last ? text('尚无实际推理记录。选择 GPU 不代表模型已在 GPU 上运行。', 'No observed inference yet. Selecting GPU does not establish GPU execution.') : last.success === false ? text('上次测试失败，不能确认推理可用。', 'Last test failed. Inference availability was not established.') : `${text('上次推理', 'Last inference')} · ${last.backend}${last.success && last.verifiedGpuOffload && Number.isFinite(last.offloadedLayers) && Number.isFinite(last.totalLayers) ? ` · ${last.offloadedLayers}/${last.totalLayers} ${text('层已在 GPU 上运行', 'layers ran on GPU')}` : last.backend !== 'cpu' ? text(' · GPU 执行未确认', ' · GPU execution not confirmed') : ''}`;
    }
  }
  async function inspect(force = false) {
    const revision = ++inspectionRevision;
    requestedInspection = modelSignature();
    runtimeBadge.textContent = text('检查中', 'Checking');
    install.textContent = text('正在检查程序…', 'Checking programs…');
    try {
      const signature = modelSignature();
      const result = await api.inspectRuntime(force);
      if (getSettings().asrMode === 'system' || getSettings().models?.asr?.provider === 'system') {
        try { result.systemRecognizers = await api.systemRecognizers(); } catch { result.systemRecognizers = { available: false, recognizers: [] }; }
      }
      if (revision !== inspectionRevision) return;
      runtime = result; inspectedModels = signature;
    } catch (error) {
      if (revision !== inspectionRevision) return;
      runtime = { available: false, reason: error.message, tools: [], devices: [] };
    }
    render(getSettings());
  }
  window.addEventListener('beanpod-language', () => render(getSettings()));
  render(getSettings()); void inspect();
  return { render, inspect };
}
