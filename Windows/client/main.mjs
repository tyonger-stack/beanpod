import { withVoxtAudio } from '../local/voxt-audio.mjs';
import { assessQwenHardware } from '../local/asr-profile.mjs';
import { probeLlamaRuntime } from '../local/llama-runtime.mjs';
import { resolveQwenConfig, qwenPaths, qwenInventory, isManagedQwen, createQwenAssessment } from '../local/qwen-tiers.mjs';
import { app, BrowserWindow, dialog as nativeDialog, ipcMain, protocol, net, session, desktopCapturer, nativeTheme, screen, safeStorage, Menu, systemPreferences } from 'electron';
import {installAppMenu} from '../workbench/app-menu.mjs';
import {installNotchPanel} from '../workbench/notch-panel.mjs';
import {installPlaybackIPC} from '../workbench/playback.mjs';
import {installXiaomiHIDChooser} from '../bridge/xiaomi-hid.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile, stat } from 'node:fs/promises';
import os from 'node:os';
import { installDeviceController } from './device-controller.mjs';
import { randomUUID } from 'node:crypto';
import { runQwenDiarization, runSpeakerRelabel, validateSpeakerCount } from '../local/speaker-diarization.mjs';
import { fillCaptionGaps, fillSpeakers, liveCaptionPlan, longRecordingSeconds, mergeResume, resumePoint, serialQueue, speakerTimeline, transcribeBySentences, withWarmupGap } from '../local/long-transcription.mjs';
import { transcribeFile, analyzeTranscript, testModel } from '../cloud/index.mjs';
import { localizeDialog, translateUI, resolveLanguage } from './i18n-core.mjs';
import { registerGetSeed } from '../getseed/main.mjs';
import { audioWaveform } from '../library/waveform.mjs';
import { RecordingLibrary } from '../library/index.mjs';
import { REWRITE_MODES, buildRewriteInstruction, buildRewriteMaterial, rewriteTranscript } from '../rewrite/index.mjs';
import { rewriteLocalMaterial } from '../rewrite/local-material.mjs';
import { RecordingTrash } from '../trash/index.mjs';
import { ProjectOrganizer } from '../organize/index.mjs';
import { registerWorkbench } from '../workbench/main.mjs';
import { registerDesktop } from '../workbench/desktop.mjs';
import { assistLiveCaption } from '../workbench/live-transcript-assist.mjs';
import { registerTranscriptCorrections } from '../library/transcript-corrections.mjs';
import { assistASR, transcriptForAnalysis, polishAfterSummary } from '../workbench/transcript-assist.mjs';
import { polishDictation } from '../workbench/dictation-prompt.mjs';
import { chatJSON, chatText } from '../workbench/knowledge.mjs';
import {registerRuntimeSettings} from '../local/runtime-settings.mjs';

import { runMultimodal } from '../local/multimodal.mjs';
import { listSystemRecognizers, runSystemSpeech } from '../local/system-speech.mjs';
import { selectModel, executeWithFallback } from '../cloud/router.mjs';
import { downloadModel, platformModels } from '../local/download.mjs';
import { prepareModelConfig, converted, validDraft, draftFile } from '../local/asr-install.mjs';
import { stopAsrServer, warmDraftServer } from '../local/asr-server.mjs';
import { calibrateAsrTier, recordAsrCalibration } from '../local/asr-calibration.mjs';
const downloadableModels = platformModels();
import { runLlama, runFunASR, stopLocalCLIs } from '../local/cli.mjs';
import { runWhisper } from '../local/whisper.mjs';
import { ModelSettings, modelPresets, publicModels, automationDefaults, validatePreferences, correctTranscript } from '../cloud/settings.mjs';

if (process.env.BEANPOD_USER_DATA_DIR) {
  const directory = path.resolve(process.env.BEANPOD_USER_DATA_DIR);
  mkdirSync(directory, { recursive: true });
  app.setPath('userData', directory);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const windowBrand = process.platform === 'win32' ? { icon: path.join(here, 'assets', 'Beanpod.ico') } : {};
if (process.platform === 'win32') app.setAppUserModelId('com.beanpod.windows');
// 关掉窗口只是藏起来。不再加锁的话，每次从开始菜单打开都会再驻留一个托盘图标。
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.exit(0);
app.on('second-instance', () => {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
});
const pageURL = 'beanpod://app/index.html';
const settingsURL = 'beanpod://app/settings.html';
const sourceLabels = {auto:'麦克风',microphone:'麦克风',system:'电脑里的声音',both:'麦克风 + 电脑声音',device:'密盒'};
let currentSource = 'auto';
function windowsCaption() {
  return {height:36, color:'#00000000', symbolColor:nativeTheme.shouldUseDarkColors ? '#f4f2ef' : '#3d3732'};
}
function desktopFrame(settings) {
  if (process.platform === 'darwin') return {titleBarStyle:'hiddenInset',trafficLightPosition:settings?{x:9,y:9}:{x:18,y:19}};
  if (process.platform === 'win32') return {titleBarStyle:'hidden', titleBarOverlay:windowsCaption()};
  return {frame:false};
}
const assets = new Map(['index.html', 'renderer.js', 'style.css', 'audio-capture.mjs', 'recording.mjs', 'live-transcript-assist.mjs', 'keep-card.mjs', 'stage.mjs', 'stage.css', 'settings.html', 'settings.mjs', 'settings.css'].map(name => [`/${name}`, path.join(here, name)]));
for (const name of ['startup.mjs', 'recording-toolbar.mjs', 'dashboard-stats.mjs', 'dashboard-stats.css']) assets.set('/' + name, path.join(here, name));
for (const name of ['transcript-pane.mjs', 'transcript-playback.mjs', 'recording-markdown.mjs']) assets.set('/' + name, path.join(here, name));
assets.set('/bridge/renderer.mjs', path.join(here, '../bridge/renderer.mjs'));
assets.set('/cloud/router.mjs', path.join(here, '../cloud/router.mjs'));
assets.set('/wifi-controls.mjs', path.join(here, 'wifi-controls.mjs'));
assets.set('/xiaomi-controls.mjs', path.join(here, 'xiaomi-controls.mjs'));
assets.set('/xiaomi/session.mjs', path.join(here, '../xiaomi/session.mjs'));
assets.set('/xiaomi/audio.mjs', path.join(here, '../xiaomi/audio.mjs'));
assets.set('/pcm-wav.mjs', path.join(here, 'pcm-wav.mjs'));
assets.set('/voxt-dsp.mjs', path.join(here, 'voxt-dsp.mjs'));
assets.set('/pcm-recorder.mjs', path.join(here, 'pcm-recorder.mjs'));
assets.set('/i18n.mjs', path.join(here, 'i18n.mjs'));
assets.set('/localizations.mjs', path.join(here, 'localizations.mjs'));
assets.set('/getseed.mjs', path.join(here, 'getseed.mjs'));
assets.set('/getseed/protocol.mjs', path.join(here, '../getseed/protocol.mjs'));
assets.set('/getseed/session.mjs', path.join(here, '../getseed/session.mjs'));
assets.set('/symbols.mjs', path.join(here, 'symbols.mjs'));
for (const name of ['library-view.mjs', 'workbench-ui.mjs', 'workbench-settings.mjs', 'workbench.css', 'integration-ui.mjs', 'dictation-ui.mjs', 'parity-dashboard.mjs', 'parity-dashboard.css','model-runtime-ui.mjs','model-runtime.css','dictation-history.mjs','dictation-prompt-default.mjs']) assets.set('/' + name, path.join(here,name));
assets.set('/assets/MiBox.png', path.join(here, 'assets/MiBox.png'));
assets.set('/app-menu.mjs',path.join(here,'app-menu.mjs'));
for (const name of ['window-chrome.mjs','window-chrome.css','native-shell.mjs','native-shell.css','dictation.css','library-native.css']) assets.set('/'+name,path.join(here,name));
for (const name of ['notch.html','notch.css','notch.mjs','notch-bridge.mjs','remote-navigation.mjs','xiaomi-back.mjs']) assets.set('/'+name,path.join(here,name));
assets.set('/device-file-identity.mjs',path.join(here,'device-file-identity.mjs'));
assets.set('/transcript-run.mjs',path.join(here,'transcript-run.mjs'));
assets.set('/link/index.mjs',path.join(here,'../link/index.mjs'));
protocol.registerSchemesAsPrivileged([{ scheme: 'beanpod', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
let window;
let workbenchState = 'loading';
const pendingWorkbenchCommands = [];
function openWorkbench(command) {
  if (quitting || !window || window.isDestroyed()) return;
  if (command) pendingWorkbenchCommands.push(command);
  if (workbenchState === 'loading') return;
  window.show();
  window.focus();
  if (workbenchState === 'ready') {
    for (const event of pendingWorkbenchCommands.splice(0)) window.webContents.send('workbench:shortcut', event);
  }
}
let notch;
let initialNotchSnapshot;
let quitting=false;
let settingsWindow;
let settingsLoading;
let preferences = { appearance: 'system', askKeep: true, llamaAcceleration:'auto', autoTranslate:true, translationLanguage:'简体中文', translationStyle:'general', ...automationDefaults, liveEnabled: false };
const dialog = Object.create(nativeDialog);
for (const method of ['showOpenDialog', 'showSaveDialog', 'showMessageBox']) {
  dialog[method] = (...args) => {
    const options = args.pop();
    return nativeDialog[method](...args, localizeDialog(options, preferences.language, app.getLocale()));
  };
}
const uiText = text => translateUI(text, preferences.language, app.getLocale());
let modelSettings;
let qwenRuntime = { recommendedTier: '0.6B' };
const qwenAssessment = createQwenAssessment(async () => {
  const executable = await availableRuntime('llama-mtmd-cli');
  const probe = await probeLlamaRuntime({executable,provider:'qwen-asr',runtimeMode:preferences.llamaAcceleration || 'auto'}, {kind:'asr',resourcesPath:path.dirname(runtimeRoot)});
  return {recommendedTier:assessQwenHardware(probe).tier,executable,serverPath:await availableRuntime('llama-server')};
});
async function resolveASRRuntime(config) {
  const directory = path.join(app.getPath('userData'), 'models');
  if (isManagedQwen(config,directory) && (preferences.qwenASRTier || 'auto') === 'auto') qwenRuntime = await qwenAssessment.get();
  return runtimePreference(resolveQwenConfig(config,preferences,directory,qwenRuntime.recommendedTier,qwenRuntime));
}
let liveRequest;
let liveAssistRequest;
let dictationCorrection;
let modelDownload;
let modelDownloadState = { id: null, phase: 'idle', received: 0, total: 0, error: '' };
function reportModelDownload(patch) {
  modelDownloadState = { ...modelDownloadState, ...patch };
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.webContents.send('models:downloadProgress', modelDownloadState);
}
function runtimePreference(config) {
  return {...config,draftEnabled:preferences.qwenDraftEnabled !== false,runtimeMode:preferences.llamaAcceleration || 'auto',runtimeResources:path.dirname(runtimeRoot),...(config.fallback?{fallback:runtimePreference(config.fallback)}:{})};
}
function getAnalysisConfig() {
  if (modelSettings?.models.analysis || ['gateway','cloud','local','cloudFirst'].includes(preferences.analysisMode)) return runtimePreference(selectModel(modelSettings.models, 'analysis', preferences.analysisMode));
  if (cloudConfig?.analysisModel) return { ...cloudConfig, model: cloudConfig.analysisModel };
  throw new Error('请先设置整理模型');
}
function transcriptAssistOptions(signal, timeoutMs = 25000) {
  return { mode: preferences.transcriptAssist, signal, timeoutMs, chat: chatJSON, vocabulary: preferences.corrections,
    config: () => preferences.transcriptAssist === 'local'
      ? runtimePreference(selectModel(modelSettings.models, 'analysis', 'local')) : getAnalysisConfig() };
}
async function transcribeWithModel(file, config, options = {}) {
  return withVoxtAudio(file, !options.asrPrepared && preferences.voxtOptimization === true, options.signal, async file => {
    const response = await executeWithFallback(config, options.signal, async (model, signal) => {
      model = await resolveASRRuntime(model);
      if (!['whisper', 'paraformer', 'funasr-nano', 'system', 'qwen-asr', 'gemma-asr'].includes(model.provider)) return transcribeFile(file, model, { ...options, signal });
      const result = ['qwen-asr', 'gemma-asr'].includes(model.provider) ? await runMultimodal(file, model, { signal }) : model.provider === 'system' ? await runSystemSpeech(file, model, { signal }) : model.provider === 'whisper' ? await runWhisper(file, model, { signal }) : await runFunASR(file, model, { signal });
      return options.detailed ? result : result.transcript;
    });
    return options.detailed ? { ...response.value, modelUsed: response.model } : response.value;
  });
}
async function getASRConfig(mode=preferences.asrMode) {
  if (modelSettings?.models.asr || ['gateway','cloud','system','local'].includes(mode)) return resolveASRRuntime(selectModel(modelSettings.models, 'asr', mode));
  if (cloudConfig?.transcriptionModel) return { ...cloudConfig, model: cloudConfig.transcriptionModel };
  throw new Error('请先设置转写模型');
}
let preferenceWrite = Promise.resolve();
function refreshAppMenu() {
  installAppMenu({Menu,app,openWorkbench,preferences:()=>preferences,notch:()=>notch});
}
function savePreferences(patch) {
  if (typeof patch !== 'function') validatePreferences(patch);
  const save=preferenceWrite.then(async()=>{
    if (typeof patch === 'function') patch = patch(preferences);
    validatePreferences(patch);
    const next={...preferences,...patch};
    if (Object.hasOwn(patch, 'qwenASRTier')) {
      if (next.qwenASRTier === 'auto') qwenRuntime = await qwenAssessment.get();
      const directory = path.join(app.getPath('userData'), 'models');
      const inventory = qwenInventory(directory);
      const ready = tier => inventory[tier][next.qwenDraftEnabled === false ? 'targetReady' : 'pairReady'];
      const tier = next.qwenASRTier === 'auto'
        ? [qwenRuntime.recommendedTier, '0.6B', '1.7B'].find(ready) || qwenRuntime.recommendedTier : next.qwenASRTier;
      const paths = qwenPaths(directory, tier);
      const suffix = process.platform === 'win32' ? '.exe' : '';
      const executable = await availableRuntime('llama-mtmd-cli') || path.join(runtimeRoot, 'llama', 'llama-mtmd-cli' + suffix);
      const serverPath = await availableRuntime('llama-server') || path.join(runtimeRoot, 'llama', 'llama-server' + suffix);
      await modelSettings.save('asr', {provider:'qwen-asr',executable,serverPath,
        modelPath:paths.modelPath,projectorPath:paths.projectorPath,draftPath:paths.draftPath,draftTier:tier});
    }
    const file=path.join(app.getPath('userData'),'preferences.json');
    await writeFile(file+'.tmp',JSON.stringify(next));
    await rename(file+'.tmp',file);
    preferences=next;
    if (Object.hasOwn(patch,'llamaAcceleration')) qwenAssessment.invalidate();
    nativeTheme.themeSource=next.appearance;
    if(Object.hasOwn(patch,'language')||Object.hasOwn(patch,'notchPanel')) refreshAppMenu();
    if(Object.hasOwn(patch,'language'))notch?.refresh();
    return next;
  });
  preferenceWrite=save.catch(()=>{});
  return save;
}
let library;
let organizer;
let trash;
let resultGeneration = 0;
let cloudConfig;
let cloudRequest;
let pendingResult;
const speakerJobs = new Map();
const speakerQueue = serialQueue();
const transcriptBusy = new Set();
let activeCloudId = null;
let cloudStop = null;
function unfinishedRun(record) {
  if (record?.transcriptRun === 'open' || record?.transcriptRun === 'paused' || record?.transcriptRun === 'failed') return record.transcriptRun;
  return record?.transcriptPartial === true ? 'open' : '';
}
async function markTranscriptRun(id, run) {
  const current = await library.get(id).catch(() => null);
  if (!current?.transcript?.trim() || !unfinishedRun(current) || current.transcriptRun === run) return;
  await library.update(id, { transcriptRun: run, transcriptPartial: false });
}
function notifyTranscript(id, phase, record) {
  if (!window || window.isDestroyed()) return;
  window.webContents.send('library:transcript', { id, phase, transcript: record?.transcript ?? '', segments: record?.segments || [], speakers: record?.speakers || [], transcribedBy: record?.transcribedBy || '', transcriptRun: record?.transcriptRun || '' });
}
function cancelSpeakerJob(id) {
  speakerJobs.get(id)?.abort();
  speakerJobs.delete(id);
}
function scheduleSpeakerLabels(id, config) {
  cancelSpeakerJob(id);
  const controller = new AbortController();
  const { signal } = controller;
  speakerJobs.set(id, controller);
  if (speakerQueue.pending()) notifyTranscript(id, 'speakers-queued');
  void (async () => {
    try {
      const timeline = await speakerQueue(async () => {
        if (signal.aborted) return null;
        notifyTranscript(id, 'diarizing');
        return speakerTimeline(await library.audioPath(id), { signal, runtimeResources: config.runtimeResources });
      });
      if (signal.aborted) return;
      if (!timeline) throw new Error('未能区分说话人');
      // A label write while a result for this recording is still pending would make that result fail its source check.
      while (!signal.aborted && (transcriptBusy.has(id) || pendingResult?.id === id)) await new Promise(resolve => setTimeout(resolve, 1000));
      if (signal.aborted) return;
      const current = await library.get(id);
      if (unfinishedRun(current)) return;
      const labeled = fillSpeakers(current.segments, timeline);
      if (!labeled) throw new Error('未能为现有分段确定说话人');
      const saved = await library.update(id, { segments: labeled.segments, speakers: labeled.speakers }, {
        checkSource: true, sourceTranscript: current.transcript, sourceSpeakerState: JSON.stringify([current.segments, current.speakers]),
        beforeCommit: () => signal.throwIfAborted(),
      });
      invalidate(id);
      notifyTranscript(id, 'speakers', saved);
    } catch {
      if (!signal.aborted) notifyTranscript(id, 'speakers-failed');
    } finally {
      if (speakerJobs.get(id) === controller) speakerJobs.delete(id);
    }
  })();
}
let captureIntent = 0;
let captureGeneration = 0;
const revisions = new Map();
function invalidate(id) { revisions.set(id, (revisions.get(id) || 0) + 1); }


function fromWindow(event, target, url) {
  return target && !target.isDestroyed() && event.sender === target.webContents && event.senderFrame === target.webContents.mainFrame && event.senderFrame.url === url;
}
function trusted(event) {
  if (!fromWindow(event, window, pageURL)) throw new Error('Untrusted sender');
}
function idValue(id) {
  if (!/^[0-9]{1,10}$/.test(String(id)) || !Number.isInteger(Number(id)) || Number(id) > 0xffffffff) throw new Error('Invalid recording ID');
  return Number(id);
}
function textValue(value, max) {
  if (typeof value !== 'string' || value.length > max) throw new Error('Invalid text');
  return value;
}
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => { trusted(event); return fn(...args); });
}
function safeName(title) { return (title || '笔记').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100) || '笔记'; }

async function registerIPC() {
  installPlaybackIPC({handle,library,preferences:()=>preferences,savePreferences});
  handle('app:menu',()=>Menu.getApplicationMenu()?.popup({window}));
  handle('workbench:notchState',snapshot=>{if(notch)return notch.update(snapshot);initialNotchSnapshot=snapshot;});
  handle('capture:source', (source,selected)=>{
    if(!Object.hasOwn(sourceLabels,source)) throw new Error('无效的录音来源');
    currentSource=source;
    if(selected!==undefined && selected!==preferences.captureSource) return savePreferences({captureSource:selected});
  });
  ipcMain.handle('window:action', (event,action)=>{
    const target = fromWindow(event,window,pageURL) ? window : fromWindow(event,settingsWindow,settingsURL) ? settingsWindow : null;
    if (!target) throw new Error('Untrusted sender');
    if (action === 'close') target.close();
    else if (action === 'minimize' && target.isMinimizable()) target.minimize();
    else if (action === 'zoom' && target.isMaximizable()) {
      if (target.isMaximized()) target.unmaximize(); else target.maximize();
    }
  });
  registerGetSeed({ handle, library });
  const settingsHandle=(channel,fn)=>ipcMain.handle(channel,(event,...args)=>{
    if(!fromWindow(event,settingsWindow,settingsURL))throw new Error('Untrusted sender');
    return fn(...args);
  });
  await registerWorkbench({handle,settingsHandle,library,app,dialog,mainWindow:()=>window,analysisConfig:()=>getAnalysisConfig(),preferences:()=>preferences});
  registerRuntimeSettings({handle:settingsHandle,models:()=>modelSettings,preferences:()=>preferences,modelDirectory:path.join(app.getPath('userData'),'models'),runtimeRoot,findRuntime:availableRuntime,fetchImpl:(url,opts)=>net.fetch(url,opts),installCatalogModel,bundledRuntime:app.isPackaged,onQwenRuntime:value=>{qwenRuntime=value;qwenAssessment.set(value);}});
  let hud,hudLoading,hudTimer,hudRevision=0;
  const hideHUD=()=>{hudRevision++;clearTimeout(hudTimer);hud?.hide();};
  app.once('before-quit',()=>{hideHUD();hud?.destroy();});
  handle('workbench:dictationHUD',async(phase,message)=>{
    const revision=++hudRevision;
    clearTimeout(hudTimer);
    if(!window || window.isDestroyed() || window.isFocused() || phase==='hide'){hideHUD();return;}
    if(!['recording','partial','processing','done','error'].includes(phase))return;
    textValue(message,4000);
    if(!hud || hud.isDestroyed()){
      const {workArea:r}=screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      hud=new BrowserWindow({width:360,height:64,transparent:true,backgroundColor:"#00000000",x:Math.round(r.x+(r.width-360)/2),y:r.y+r.height-154,show:false,frame:false,focusable:false,alwaysOnTop:true,skipTaskbar:true,resizable:false,webPreferences:{preload:path.join(here,'dictation-hud-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
      hud.setIgnoreMouseEvents(true);hud.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true});
      hud.on('closed',()=>{hud=undefined;});hudLoading=hud.loadFile(path.join(here,'dictation-hud.html'));
    }
    await hudLoading;if(revision!==hudRevision || !hud || hud.isDestroyed())return;
    hud.webContents.send('dictation:message',{phase,message:phase==='partial'?message.slice(-160):uiText(message).slice(0,200)});hud.showInactive();
    if(phase==='done'||phase==='error')hudTimer=setTimeout(hideHUD,3500);
  });
  handle('settings:open', pane => {
    if (pane !== undefined && !['models', 'general', 'dictation', 'vocabulary', 'connect'].includes(pane)) throw new Error('Invalid settings pane');
    return openSettings(pane);
  });
  ipcMain.handle('settings:read', event => {
    if (!fromWindow(event, settingsWindow, settingsURL)) throw new Error('Untrusted sender');
    const { baseURL = '', transcriptionModel = '', analysisModel = '', timeoutSeconds = 120 } = cloudConfig || {};
    const mcpCommand = app.isPackaged ? `"${path.join(path.dirname(app.getPath('exe')), 'beanpod.cmd')}" --library "${library.rootDir}" mcp` : null;
    return { ...preferences, captureSourceLabel:sourceLabels[currentSource],dictationAccessibility:process.platform==='darwin'?systemPreferences.isTrustedAccessibilityClient(false):null, models: publicModels(modelSettings.models), modelPresets, downloadableModels: downloadableModels.map(({ id, name, files }) => ({ id, name, bytes: files.reduce((sum, file) => sum + file.bytes, 0) })), modelDownloadActive: Boolean(modelDownload), modelDownloadState: { ...modelDownloadState }, mcpCommand, cloud: { baseURL, transcriptionModel, analysisModel, timeoutSeconds, configured: Boolean(cloudConfig) } };
  });
  ipcMain.handle('settings:update', (event, patch) => {
    if (!fromWindow(event, settingsWindow, settingsURL)) throw new Error('Untrusted sender');
    return savePreferences(patch);
  });
  ipcMain.on('capture:arm', (event, armed) => {
    try { trusted(event); captureGeneration++; captureIntent = armed === true ? Date.now() + 10000 : 0; event.returnValue = true; }
    catch { event.returnValue = false; }
  });
  handle('settings:automation', async () => {
    let analysisConfigured=false;try { analysisConfigured=Boolean(getAnalysisConfig()); } catch {}
    let cloudASRConfigured = false;
    try { cloudASRConfigured = Boolean(await getASRConfig('cloud')); } catch {}
    let localQwen = false;
    try { localQwen = (await getASRConfig()).provider === 'qwen-asr'; } catch {}
    return {...preferences,analysisConfigured,cloudASRConfigured,localQwen};
  });
  ipcMain.handle('models:systemList', event => {
    if (!fromWindow(event, settingsWindow, settingsURL)) throw new Error('Untrusted sender');
    return listSystemRecognizers();
  });
  ipcMain.handle('models:useSystem', async (event, id) => {
    if (!fromWindow(event, settingsWindow, settingsURL)) throw new Error('Untrusted sender');
    const result = await listSystemRecognizers(); const recognizer = result.recognizers.find(item => item.id === id);
    if (!recognizer) throw new Error(result.reason || '请重新选择系统识别器');
    await modelSettings.save('asr', { provider: 'system', recognizerId: id, language: recognizer.language }); return true;
  });
  ipcMain.handle('models:chooseLocal', async (event, provider = 'whisper') => {
    if (!fromWindow(event, settingsWindow, settingsURL)) throw new Error('Untrusted sender');
    if (!['whisper', 'llama', 'paraformer', 'funasr-nano', 'qwen-asr', 'gemma-asr', 'gemma-text'].includes(provider)) throw new Error('Invalid local provider');
    const names = { whisper: 'whisper-cli', llama: 'llama-completion', paraformer: 'llama-funasr-paraformer', 'funasr-nano': 'llama-funasr-cli', 'qwen-asr': 'llama-mtmd-cli', 'gemma-asr': 'llama-mtmd-cli', 'gemma-text': 'llama-completion' };
    const executable = await dialog.showOpenDialog(settingsWindow, { title: `选择 ${names[provider]} 程序`, properties: ['openFile'] });
    if (executable.canceled) return false;
    const model = await dialog.showOpenDialog(settingsWindow, { title: '选择模型文件', properties: ['openFile'], filters: [{ name: '模型', extensions: provider === 'whisper' ? ['bin'] : ['gguf'] }] });
    if (model.canceled) return false;
    let encoderPath, projectorPath;
    if (provider === 'funasr-nano') {
      const encoder = await dialog.showOpenDialog(settingsWindow, { title: '选择 funasr-encoder 编码器文件', properties: ['openFile'], filters: [{ name: '模型', extensions: ['gguf'] }] });
      if (encoder.canceled) return false;
      encoderPath = encoder.filePaths[0];
    }
    if (['qwen-asr', 'gemma-asr'].includes(provider)) {
      const projector = await dialog.showOpenDialog(settingsWindow, { title: '选择匹配的 mmproj GGUF 文件', properties: ['openFile'], filters: [{ name: '多模态投影模型', extensions: ['gguf'] }] });
      if (projector.canceled) return false; projectorPath = projector.filePaths[0];
    }
    await modelSettings.save(['llama', 'gemma-text'].includes(provider) ? 'analysis' : 'asr', { provider: provider === 'gemma-text' ? 'llama' : provider, ...(provider === 'gemma-text' ? { family: 'gemma' } : {}), executable: executable.filePaths[0], modelPath: model.filePaths[0], encoderPath, projectorPath });
    return true;
  });
  ipcMain.handle('models:bundled', async event => {
    if (!fromWindow(event, settingsWindow, settingsURL)) throw new Error('Untrusted sender');
    const config = await bundledWhisper();
    if (!config) throw new Error('安装包中未找到 Whisper 程序和 ggml-base.bin，请使用完整离线安装包或手动选择。');
    await modelSettings.save('asr', config); return true;
  });
  async function installCatalogModel(id) {
    const model = downloadableModels.find(model => model.id === id); if (!model) throw new Error('未知模型');
    if (modelDownload) throw new Error('已有模型正在下载');
    await preferenceWrite;
    if (modelDownload) throw new Error('已有模型正在下载');
    const activationBase = modelSettings.models.asr;
    const requestedTier = preferences.qwenASRTier || 'auto';
    const draftEnabled = preferences.qwenDraftEnabled !== false;
    const controller = new AbortController(); modelDownload = controller;
    const candidates = model.tier === '1.7B' && requestedTier === 'auto'
      ? [model, downloadableModels.find(entry => entry.id === 'qwen3-asr-dflash-0.6B')]
      : [model];
    let downgradeReason = '';
    let highAttempt = null;
    try {
      for (const candidate of candidates) {
        const total = candidate.files.reduce((sum, file) => sum + file.bytes, 0);
        reportModelDownload({ id: candidate.id, phase: 'preparing', received: 0, total, error: '', message: downgradeReason });
        let executable = await availableRuntime(candidate.runtime);
        if (!executable) {
          const selected = await dialog.showOpenDialog(settingsWindow, { title: `选择 ${candidate.runtime} 推理程序`, properties: ['openFile'] });
          if (selected.canceled) { reportModelDownload({ phase: 'cancelled' }); return false; }
          executable = selected.filePaths[0];
        }
        controller.signal.throwIfAborted();
        const paths = {}; let completed = 0;
        reportModelDownload({ phase: 'downloading' });
        const folder = path.join(app.getPath('userData'), 'models', candidate.storageID || candidate.id);
        const existingDraft = candidate.tier && await validDraft(draftFile(candidate, {modelPath:path.join(folder,candidate.files[0].filename)}), converted[candidate.tier], controller.signal);
        for (const file of candidate.files) {
          if (existingDraft && ['draftConfig','draftWeights'].includes(file.role)) { completed += file.bytes; continue; }
          paths[file.role] = await downloadModel(file, path.join(app.getPath('userData'), 'models', candidate.storageID || candidate.id), {
            signal: controller.signal, fetchImpl: (url, options) => net.fetch(url, options),
            progress: value => reportModelDownload({ received: completed + value.received, phase: controller.signal.aborted ? 'cancelling' : completed + value.received >= total ? 'verifying' : 'downloading' })
          });
          completed += file.bytes;
        }
        controller.signal.throwIfAborted();
        reportModelDownload({ phase: 'verifying', received: total });
        const config = await prepareModelConfig(candidate, paths, executable, availableRuntime, controller.signal);
        if (candidate.tier && (modelSettings.models.asr !== activationBase || (preferences.qwenASRTier || 'auto') !== requestedTier || (preferences.qwenDraftEnabled !== false) !== draftEnabled)) { reportModelDownload({phase:'complete',message:'模型已下载；当前选择已改变，未切换正在使用的模型。'}); return true; }
        const calibration = candidate.tier && requestedTier === 'auto' && draftEnabled ? await calibrateAsrTier(runtimePreference(config), {
          signal: controller.signal, onProgress: reportModelDownload,
        }) : null;
        if (candidate.tier === '1.7B' && calibration?.tier === '0.6B') {
          downgradeReason = calibration.reason;
          highAttempt = calibration;
          continue;
        }
        controller.signal.throwIfAborted();
        reportModelDownload({ phase: 'activating' });
        if (candidate.tier && (modelSettings.models.asr !== activationBase || (preferences.qwenASRTier || 'auto') !== requestedTier)) { reportModelDownload({phase:'complete',message:'模型已下载；当前选择已改变，未切换正在使用的模型。'}); return true; }
        await modelSettings.save(candidate.provider === 'llama' ? 'analysis' : 'asr', config);
        if (candidate.provider !== 'llama') recordAsrCalibration(calibration ? {
          ...calibration, highAttempt, reason: [downgradeReason, calibration.reason].filter(Boolean).join('。'),
        } : null);
        if (calibration) { qwenRuntime = {...qwenRuntime,recommendedTier:calibration.tier}; qwenAssessment.set(qwenRuntime); }
        reportModelDownload({ phase: 'complete', message: calibration ? [downgradeReason, calibration.reason].filter(Boolean).join('。') : '' });
        return true;
      }
    } catch (error) {
      reportModelDownload({ phase: controller.signal.aborted ? 'cancelled' : 'failed', error: controller.signal.aborted ? '' : error.message });
      throw error;
    } finally { modelDownload = null; }
  }
  settingsHandle('models:download', installCatalogModel);
  ipcMain.handle('models:cancelDownload', event => {
    if (!fromWindow(event, settingsWindow, settingsURL)) throw new Error('Untrusted sender');
    const { id, phase } = modelDownloadState;
    if (modelDownload && (['preparing','downloading','calibrating'].includes(phase) || (phase === 'verifying' && id?.startsWith('qwen3-asr-dflash-')))) { reportModelDownload({ phase: 'cancelling' }); modelDownload.abort(); }
    return true;
  });
  ipcMain.handle('models:save', (event, kind, config) => {
    if (!fromWindow(event, settingsWindow, settingsURL)) throw new Error('Untrusted sender');
    if (config?.provider) throw new Error('请通过文件选择器配置本机程序');
    return modelSettings.save(kind, config);
  });
  ipcMain.handle('models:test', async (event, kind) => {
    if (!fromWindow(event, settingsWindow, settingsURL)) throw new Error('Untrusted sender');
    if (!['asr','analysis','asrCloud','analysisCloud','asrGateway','analysisGateway'].includes(kind)) throw new Error('Invalid model kind');
    const config = modelSettings.models[kind];
    if (!config) throw new Error('请先保存模型设置');
    if (['whisper', 'paraformer', 'funasr-nano', 'system', 'qwen-asr', 'gemma-asr'].includes(config.provider)) return '已选择本机程序和模型。请录制一段声音验证实际转写。';
    return testModel(config, { kind:kind.startsWith('asr')?'asr':'analysis', signal: AbortSignal.timeout(config.timeoutSeconds * 1000) });
  });
  handle('cloud:liveAssist', async payload => {
    if (!preferences.liveTranscriptAssist) throw new Error('Live correction is disabled');
    if (typeof payload?.sessionId !== 'string' || payload.sessionId.length > 80) throw new Error('Invalid caption session');
    liveAssistRequest?.controller.abort();
    const request = { sessionId: payload.sessionId, controller: new AbortController() };
    liveAssistRequest = request;
    try { return await assistLiveCaption(payload, transcriptAssistOptions(request.controller.signal, 12000)); }
    finally { if (liveAssistRequest === request) liveAssistRequest = null; }
  });
  handle('cloud:cancelLiveAssist', sessionId => {
    if (liveAssistRequest?.sessionId === sessionId) liveAssistRequest.controller.abort();
  });
  handle('cloud:warmTranscribe', async () => {
    await preferenceWrite;
    try {
      const config = await getASRConfig();
      if (config.provider !== 'qwen-asr' || !config.draftPath || !config.serverPath || config.draftEnabled === false) return false;
      await warmDraftServer(config);
      return true;
    } catch { return false; }
  });
  handle('cloud:liveTranscribe', async (bytes, preview = false, asrPrepared = false) => {
    await preferenceWrite;
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 44 || bytes.byteLength > 8 * 1024 * 1024 || Buffer.from(bytes.subarray(0, 4)).toString() !== 'RIFF' || Buffer.from(bytes.subarray(8, 12)).toString() !== 'WAVE') throw new Error('Invalid WAV audio');
    if (liveRequest) throw new Error('正在转写上一段声音');
    const config = await getASRConfig();
    if (preview) {
      if (config.provider !== 'qwen-asr' || !preferences.dictationRealtime) throw new Error('本机实时听写已关闭');
      delete config.fallback;
    }
    if (liveRequest) throw new Error('正在转写上一段声音');
    liveRequest = true;
    let dir;
    try {
      dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-live-'));
      const file = path.join(dir, 'clip.wav');
      await writeFile(file, bytes);
      const result = await transcribeWithModel(file, config, { detailed: true, asrPrepared: asrPrepared === true, signal: AbortSignal.timeout((config.timeoutSeconds + (config.fallback?.timeoutSeconds || 0)) * 1000) });
      return { text: correctTranscript(result.transcript, preferences.corrections), segments: result.segments.map(segment => ({ ...segment, text: correctTranscript(segment.text, preferences.corrections) })) };
    } finally { liveRequest = false; if (dir) await rm(dir, { recursive: true, force: true }); }
  });
  ipcMain.handle('cloud:configure', (event, config) => {
    if (!fromWindow(event, settingsWindow, settingsURL)) trusted(event);
    if (!config || typeof config !== 'object') throw new Error('Invalid configuration');
    const baseURL = textValue(config.baseURL, 2048).trim();
    const url = new URL(baseURL);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('服务地址格式不正确');
    const timeoutSeconds = Number(config.timeoutSeconds);
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 300) throw new Error('超时应为 1 至 300 秒');
    cloudConfig = { baseURL, key: textValue(config.key, 8192), transcriptionModel: textValue(config.transcriptionModel, 200).trim(), analysisModel: textValue(config.analysisModel, 200).trim(), timeoutSeconds };
    return true;
  });
  handle('rewrite:remove', async (id, rewriteId) => {
    const saved = await library.removeRewrite(id, rewriteId);
    invalidate(id);
    return saved;
  });
  handle('rewrite:modes', () => REWRITE_MODES.map(({ id, name }) => ({ id, name })));
  handle('speakers:relabel', async (id, numSpeakers) => {
    id = idValue(id);
    validateSpeakerCount(numSpeakers);
    if (cloudRequest) throw new Error('已有请求正在处理中');
    const controller = new AbortController();
    cloudRequest = controller;
    pendingResult = null;
    cancelSpeakerJob(id);
    const revision = revisions.get(id) || 0;
    const generation = resultGeneration;
    try {
      const item = await library.get(id);
      const patch = await runSpeakerRelabel(await library.audioPath(id), item.segments, { numSpeakers, signal: controller.signal });
      controller.signal.throwIfAborted();
      const token = randomUUID();
      pendingResult = { token, id, revision, generation, sourceTranscript: item.transcript,
        sourceSpeakerState: JSON.stringify([item.segments, item.speakers]), patch, speakerRelabel: true };
      return token;
    } catch (error) {
      if (controller.signal.aborted) throw new Error('请求已取消');
      throw error;
    } finally { cloudRequest = null; }
  });
  handle('cloud:run', async (id, kind, options = {}) => {
    await preferenceWrite;
    id = idValue(id);
    if (!['transcribe','transcribeCloud', 'analyze', 'rewrite'].includes(kind)) throw new Error('Invalid cloud action');
    if (cloudRequest) throw new Error('已有请求正在处理中');
    const config = kind === 'transcribeCloud' ? await getASRConfig('cloud') : kind==='transcribe'?await getASRConfig():getAnalysisConfig();
    if (cloudRequest) throw new Error('已有请求正在处理中');
    const diarize = kind === 'transcribe' && config.provider === 'qwen-asr' && preferences.qwenSpeakerDiarization === true;
    if(kind==='transcribeCloud')kind='transcribe';
    if (!config.model) throw new Error('请填写对应的模型名称');
    if (kind === 'rewrite' && (!options || typeof options !== 'object' || !REWRITE_MODES.some(mode => mode.id === options.mode) || typeof options.extra !== 'string' || options.extra.length > 16384)) throw new Error('Invalid rewrite options');
    const controller = new AbortController();
    cloudRequest = controller;
    pendingResult = null;
    const timer = kind === 'rewrite' || diarize ? undefined : setTimeout(() => { cloudStop = cloudStop || 'failed'; controller.abort(new Error('请求超时')); }, (config.timeoutSeconds + (config.fallback?.timeoutSeconds || 0)) * 1000);
    const revision = revisions.get(id) || 0;
    cloudStop = null;
    activeCloudId = id;
    try {
      const item = await library.get(id);
      const resume = kind === 'transcribe' && options?.resume === true && options?.restart !== true && Boolean(unfinishedRun(item));
      const restart = kind === 'transcribe' && options?.restart === true;
      if (restart && unfinishedRun(item)) {
        const confirmation = await dialog.showMessageBox(window, { type: 'question', buttons: ['取消', '从头重新转写'], defaultId: 0, cancelId: 0, message: '从头重新转写？', detail: '已经转出的文字会清掉，从头再转一遍。' });
        if (confirmation.response !== 1) throw new Error('已取消重新转写');
      } else if (diarize && !resume && (item.transcript?.trim() || item.segments?.length || item.speakers?.length)) {
        const confirmation = await dialog.showMessageBox(window, { type: 'question', buttons: ['取消', '重新转写'], defaultId: 0, cancelId: 0, message: '重新区分说话人并转写？', detail: '这会替换已有文字稿、分段和说话人姓名。' });
        if (confirmation.response !== 1) throw new Error('已取消重新转写');
      }
      controller.signal.throwIfAborted();
      let patch;
      let material;
      let progressiveSource = null;
      if (kind === 'transcribe') cancelSpeakerJob(id);
      transcriptBusy.add(id);
      // Only an empty or unfinished transcript is overwritten while recognition is still running.
      const publishTranscript = async (partial, complete = false) => {
        const saved = await library.update(id, {
          transcript: partial.transcript, segments: partial.segments, transcribedBy: config.model,
          transcriptRun: complete ? null : 'open', transcriptPartial: false,
          ...((partial.segments || []).some(segment => segment.speaker != null) ? {} : { speakers: [] }),
        });
        progressiveSource = { transcript: saved.transcript, segments: saved.segments, speakers: saved.speakers };
        notifyTranscript(id, complete ? 'transcribed' : 'partial', saved);
      };
      if (kind === 'transcribe') {
        const longDiarized = diarize && Number(item.duration) > longRecordingSeconds;
        const progressive = longDiarized && (resume || restart || !item.transcript?.trim() || Boolean(unfinishedRun(item)));
        const point = resume ? resumePoint(item.segments) : { kept: [], from: 0 };
        const result = longDiarized
          ? await withVoxtAudio(await library.audioPath(id), preferences.voxtOptimization === true, controller.signal, async file => {
            const sliced = await transcribeBySentences(file, config, {
              signal: controller.signal, fromSeconds: point.from,
              onSegments: progressive ? async partial => {
                const current = await library.get(id).catch(() => null);
                const live = (current?.segments || []).filter(segment => segment.start < point.from);
                const segments = mergeResume(live.length ? live : point.kept, partial.segments);
                await publishTranscript({ transcript: segments.map(segment => segment.text).join('\n'), segments });
              } : undefined,
            });
            const segments = mergeResume(point.kept, sliced.segments);
            return { ...sliced, segments, transcript: segments.map(segment => segment.text).join('\n'), speakers: [] };
          })
          : diarize
          ? await withVoxtAudio(await library.audioPath(id), preferences.voxtOptimization === true, controller.signal, file => runQwenDiarization(file, config, { signal: controller.signal }))
          : await transcribeWithModel(await library.audioPath(id), config, { signal: controller.signal, detailed: true });
        clearTimeout(timer);
        const plain = { ...result, transcript: correctTranscript(result.transcript, preferences.corrections), segments: result.segments.map(segment => ({ ...segment, text: correctTranscript(segment.text, preferences.corrections) })) };
        if (progressive) await publishTranscript(plain, true);
        if (longDiarized) scheduleSpeakerLabels(id, config);
        let corrected = plain;
        if (preferences.transcriptAssist && preferences.transcriptAssist !== 'off') {
          try { corrected = await assistASR(result, transcriptAssistOptions(controller.signal)); }
          catch (error) { if (controller.signal.aborted || !progressive) throw error; corrected = plain; }
        }
        patch = { transcript: corrected.transcript, segments: corrected.segments, transcribedBy: result.modelUsed || config.model, ...(Array.isArray(result.speakers) ? { speakers: result.speakers } : {}) };
      } else if (kind === 'rewrite') {
        material = buildRewriteMaterial({ ...item, title: item.title || '未命名' });
        const { mode, extra } = options;
        const { profession, noteLanguage, language } = preferences;
        const instruction = buildRewriteInstruction(mode, extra);
        const extractionLanguage = noteLanguage === 'auto' ? resolveLanguage(language, app.getLocale()) : noteLanguage;
        // Each cloud request or local inference call owns its timeout. Cancellation covers the whole rewrite.
        const generated = await executeWithFallback(config, controller.signal, (actual, signal) => {
          if (actual.provider === 'llama') {
            return rewriteLocalMaterial(material, {
              instruction, profession, noteLanguage: extractionLanguage, signal,
              chat: (messages, request) => runLlama(actual, messages, request),
            });
          }
          return rewriteTranscript(material, actual, { mode, extra, profession, signal, timeoutMs: (actual.timeoutSeconds || 120) * 1000 });
        }, { useModelTimeout: false });
        const text = generated.value;
        patch = { rewrite: { id: randomUUID(), name: REWRITE_MODES.find(mode => mode.id === options.mode).name, text, date: (Date.now() - Date.UTC(2001, 0, 1)) / 1000 } };
      } else {
        const result = await analyzeTranscript(transcriptForAnalysis(item, preferences.transcriptAssist), config, { signal: controller.signal, noteLanguage: preferences.noteLanguage, profession: preferences.profession, scene: preferences.scene });
        patch = { summary: result.summary, sections: result.sections, todos: result.todos.map(text => ({ id: randomUUID(), text, done: false })), tags: result.tags, people: result.people, analyzedBy: result.modelUsed || config.model };
        if (!item.titleEdited) patch.title = result.title;
      }
      if (controller.signal.aborted) throw new Error('请求已取消或超时');
      const token = randomUUID();
      const sourceTranscript = progressiveSource ? progressiveSource.transcript : item.transcript;
      const sourceSpeakerState = diarize || progressiveSource ? JSON.stringify([progressiveSource ? progressiveSource.segments : item.segments, progressiveSource ? progressiveSource.speakers : item.speakers]) : undefined;
      pendingResult = { token, id, revision, sourceTranscript, ...(sourceSpeakerState !== undefined ? { sourceSpeakerState } : {}), material, patch, ...(kind === 'analyze' ? { polish: { source: item, config, mode: preferences.transcriptAssist, vocabulary: preferences.corrections } } : {}), generation: resultGeneration };
      return token;
    } catch (error) {
      if (quitting) return null;
      const cancelled = controller.signal.aborted || /操作已取消/.test(String(error?.message || ''));
      if (kind === 'transcribe' && error?.message !== '已取消重新转写' && (cloudStop === 'paused' || !cancelled)) await markTranscriptRun(id, cloudStop === 'paused' ? 'paused' : 'failed');
      if (cancelled) throw new Error('请求已取消或超时');
      throw error;
    } finally { clearTimeout(timer); cloudRequest = null; transcriptBusy.delete(id); if (activeCloudId === id) activeCloudId = null; }
  });
  handle('cloud:apply', async token => {
    const result = pendingResult;
    pendingResult = null;
    if (!result || result.token !== token) throw new Error('结果已失效');
    transcriptBusy.add(result.id);
    try { return await applyResult(result); }
    finally { transcriptBusy.delete(result.id); }
  });
  async function applyResult(result) {
    const item = await library.get(result.id);
    if ((revisions.get(result.id) || 0) !== result.revision || item.transcript !== result.sourceTranscript) throw new Error('正文已修改，结果已丢弃');
    if (result.patch.rewrite) {
      return library.mutate(records => {
        const current = records.find(record => record.id === result.id);
        if (!current || result.generation !== resultGeneration || (revisions.get(result.id) || 0) !== result.revision || buildRewriteMaterial({ ...current, title: current.title || '未命名' }) !== result.material) throw new Error('资料已修改或请求已取消，改写已丢弃');
        if (current.rewrites != null && !Array.isArray(current.rewrites)) throw new Error('Invalid existing rewrites');
        current.rewrites = [result.patch.rewrite, ...(current.rewrites || [])];
        invalidate(result.id);
        return current;
      });
    }
    if (result.speakerRelabel) {
      const beforeCommit = () => {
        if (result.generation !== resultGeneration || (revisions.get(result.id) || 0) !== result.revision) throw new Error('资料已修改或请求已取消，结果已丢弃');
      };
      const saved = await library.update(result.id, result.patch, { checkSource: true, sourceTranscript: result.sourceTranscript, sourceSpeakerState: result.sourceSpeakerState, beforeCommit });
      invalidate(result.id);
      return saved;
    }
    invalidate(result.id);
    const saved = await library.update(result.id, result.patch, { checkSource: true, sourceTranscript: result.sourceTranscript, sourceSpeakerState: result.sourceSpeakerState, preserveAnalysis: Boolean(result.patch.todos) });
    if (result.polish) {
      try {
        return await polishAfterSummary(library, saved, { ...result.polish, chat: chatJSON, timeoutMs: 8000 });
      } catch { return saved; }
    }
    return saved;
  }
  handle('cloud:cancel', (pause = false) => { if (pause === true) cloudStop = 'paused'; resultGeneration++; cloudRequest?.abort(); pendingResult = null; return true; });

  handle('trash:list', async () => { await trash.purgeExpired(); return trash.list(); });
  handle('trash:move', async id => {
    id = idValue(id);
    invalidate(id); resultGeneration++; cloudRequest?.abort(); cancelSpeakerJob(id); pendingResult = null;
    return trash.moveToTrash(id);
  });
  for (const method of ['restore', 'deleteForever']) handle(`trash:${method}`, async id => {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid trash ID');
    const entry = (await trash.list()).find(entry => entry.id === id);
    if (!entry || entry.recoveryRequired) throw new Error('此记录需要人工修复，请先备份资料库并检查恢复路径');
    if (method === 'deleteForever') {
      const answer = await dialog.showMessageBox(window, { type: 'warning', title: '彻底删除', message: `彻底删除「${entry.recording.title || '未命名'}」？`, detail: '文字、音频及关联文件都会永久删除，无法恢复。', buttons: ['取消', '彻底删除'], defaultId: 0, cancelId: 0, noLink: true });
      if (answer.response !== 1) return false;
    }
    const result = await trash[method](id);
    invalidate(entry.recording.id);
    return method === 'restore' ? result : true;
  });

  handle('organize:batch', async (ids, operation, value) => {
    if (!Array.isArray(ids) || !ids.length || ids.length > 10000) throw new Error('Invalid selection');
    ids = [...new Set(ids.map(idValue))];
    let result;
    if (operation === 'move') result = await organizer.moveRecordings(ids, value === null ? null : textValue(value, 36));
    else if (operation === 'star') result = await organizer.setStar(ids, value);
    else throw new Error('Invalid batch operation');
    for (const id of ids) invalidate(id);
    return result;
  });
  handle('organize:renameTag', (oldName, name) => organizer.renameTag(textValue(oldName, 500), textValue(name, 500)));
  handle('organize:deleteTag', name => organizer.deleteTag(textValue(name, 500)));
  handle('trash:empty', async () => {
    const entries = await trash.list();
    const eligible = entries.filter(entry => !entry.recoveryRequired);
    if (!eligible.length) return 0;
    const answer = await dialog.showMessageBox(window, { type: 'warning', title: '清空最近删除', message: `彻底删除 ${eligible.length} 条资料？`, detail: '音频和文字将永久删除，无法恢复。需要修复的记录会保留。', buttons: ['取消', '彻底删除'], defaultId: 0, cancelId: 0 });
    if (answer.response !== 1) return 0;
    for (const entry of eligible) { await trash.deleteForever(entry.id); invalidate(entry.recording.id); }
    return eligible.length;
  });
  handle('library:exportMany', async (ids, format = 'md') => {
    if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || !['md', 'txt'].includes(format)) throw new Error('Invalid export');
    ids = [...new Set(ids.map(idValue))];
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'], title: '选择导出文件夹' });
    if (result.canceled) return false;
    for (const id of ids) {
      const record = await library.get(id);
      await library.exportNote(id, path.join(result.filePaths[0], `${safeName(record.title)}-${id}-${Date.now()}.${format}`), { format });
    }
    return true;
  });
  handle('organize:list', async () => ({ projects: await organizer.listProjects(), tags: await organizer.listTags() }));
  handle('organize:createProject', name => organizer.createProject(textValue(name, 500)));
  handle('organize:renameProject', (id, name) => organizer.renameProject(textValue(id, 36), textValue(name, 500)));
  handle('organize:removeProject', id => organizer.removeProject(textValue(id, 36)));
  handle('organize:move', async (id, projectId) => {
    id = idValue(id);
    const [updated] = await organizer.moveRecordings([id], projectId === null ? null : textValue(projectId, 36));
    invalidate(id);
    return updated;
  });
  for (const method of ['addTag', 'removeTag']) handle(`organize:${method}`, async (id, tag) => {
    id = idValue(id);
    const updated = await organizer[method](id, textValue(tag, 500));
    invalidate(id);
    return updated;
  });
  handle('library:waveform', async id => audioWaveform(await library.audioPath(idValue(id))));
  handle('library:list', async () => (await library.list()).filter(item=>item.origin!=='语音输入'));
  handle('workbench:promoteDictation', id=>library.mutate(rows=>{
    const record=rows.find(item=>item.id===idValue(id));
    if(record?.origin!=='语音输入')throw new Error('这条资料已经移出语音输入。');
    record.origin=record.textOnly?'文字笔记':'语音输入转录音';return record;
  }));
  handle('workbench:polishDictation',async raw=>{
    textValue(raw,200000);
    if (!['local', 'analysis'].includes(preferences.transcriptAssist) && !preferences.dictationPolish) return raw;
    dictationCorrection?.abort();
    const controller = new AbortController();
    dictationCorrection = controller;
    try {
      return await polishDictation(raw, { ...transcriptAssistOptions(controller.signal, 12000), prompt: preferences.dictationPrompt, chat: chatText });
    } finally { if (dictationCorrection === controller) dictationCorrection = undefined; }
  });
  handle('library:toggleStar', async id => {
    id = idValue(id);
    const updated = await library.toggleStar(id);
    invalidate(id);
    return updated;
  });
  handle('library:toggleTodo', async (id, todoId) => {
    id = idValue(id);
    textValue(todoId, 36);
    const updated = await library.toggleTodo(id, todoId);
    invalidate(id);
    return updated;
  });
  handle('library:get', async id => {
    const item = await library.get(idValue(id));
    let audioAvailable = false;
    try { await library.audioPath(item.id); audioAvailable = true; } catch {}
    return { ...item, audioAvailable };
  });
  registerTranscriptCorrections({ handle, library, savePreferences, invalidate });
  handle('library:update', async (id, patch) => {
    if (!patch || typeof patch !== 'object' || Object.keys(patch).some(key => !['title', 'transcript', 'segments', 'speakers', 'marks', 'notes', 'scene', 'sceneLocked'].includes(key))) throw new Error('Invalid update');
    id = idValue(id);
    invalidate(id);
    const current = await library.get(id);
    const title = textValue(patch.title, 500);
    return library.update(idValue(id), { ...patch, title, transcript: textValue(patch.transcript, 2_000_000), ...(title !== current.title ? { titleEdited: true } : {}) });
  });
  handle('library:newNote', () => library.importNote('', { title: '未命名笔记' }));
  handle('library:importAudio', async () => {
    const result = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'aac', 'ogg', 'webm', 'flac'] }] });
    if (result.canceled) return null;
    return library.importAudio(result.filePaths[0]);
  });
  handle('library:importNote', async () => {
    const result = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: '笔记', extensions: ['md', 'txt'] }] });
    if (result.canceled) return null;
    const source = result.filePaths[0];
    return library.importNote(await readFile(source, 'utf8'), { title: path.basename(source, path.extname(source)) });
  });
  handle('library:exportNote', async id => {
    const item = await library.get(idValue(id));
    const result = await dialog.showSaveDialog(window, { defaultPath: `${safeName(item.title)}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (result.canceled) return false;
    await library.exportNote(idValue(id), result.filePath, { format: 'md' });
    return true;
  });
  handle('library:exportAudio', async id => {
    const item = await library.get(idValue(id));
    const audio = await library.audioPath(idValue(id));
    const result = await dialog.showSaveDialog(window, { defaultPath: `${safeName(item.title)}${path.extname(audio)}` });
    if (result.canceled) return false;
    await library.exportAudio(idValue(id), result.filePath);
    return true;
  });
  handle('library:saveCapture', async (bytes, duration, mode = 'microphone', marks = [], captions = null, warmupUntil = 0) => {
    if (!['microphone', 'system', 'both', 'xiaomi'].includes(mode)) throw new Error('Invalid capture source');
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 256 * 1024 * 1024 || !Number.isFinite(duration) || duration < 0) throw new Error('Invalid recording');
      const planned = (mode === 'microphone' || mode === 'xiaomi') && Array.isArray(captions) ? liveCaptionPlan(captions, duration) : { useLive: false, segments: [], gaps: [] };
      const plan = withWarmupGap(planned, warmupUntil, duration);
      const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-capture-'));
      try {
        const source = path.join(dir, 'recording.wav');
        await writeFile(source, bytes);
        const title = `${({ microphone: '麦克风', system: '系统声音', both: '麦克风与系统声音', xiaomi: '小米遥控器' })[mode]}录音 ${new Date().toLocaleString()}`;
        let item = await library.importAudio(source, { title, duration, origin: mode, marks, ...(plan.useLive ? { transcript: plan.segments.map(segment => segment.text).join('\n'), segments: plan.segments, transcribedBy: '实时字幕' } : {}) });
        if (plan.useLive && plan.gaps.length) {
        try {
          const config = await getASRConfig();
          const filled = await fillCaptionGaps(await library.audioPath(item.id), plan.segments, plan.gaps, config);
          item = await library.update(item.id, { transcript: filled.map(segment => segment.text).join('\n'), segments: filled });
        } catch { /* 空档没补上时，已经听到的字幕仍然留着。 */ }
      }
      const unlabeled = preferences.qwenSpeakerDiarization === true && Array.isArray(item.segments) && item.segments.length > 0 && !item.segments.some(segment => Number.isInteger(segment?.speaker));
      if (plan.useLive && unlabeled) {
        const config = await getASRConfig().catch(() => null);
        if (config?.provider === 'qwen-asr') scheduleSpeakerLabels(item.id, config);
      }
      return { ...item, askKeep: preferences.askKeep };
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}

async function openSettings(pane) {
  if (!settingsWindow || settingsWindow.isDestroyed()) {
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const width = Math.min(640, workArea.width);
    const height = Math.min(948,workArea.height);
    const child = new BrowserWindow({
      ...windowBrand, ...desktopFrame(true), title: uiText('设置'), width, height,
      resizable: process.platform === 'win32', minimizable: process.platform === 'win32', maximizable: process.platform === 'win32',
      minWidth: width, minHeight: Math.min(480, height), fullscreenable: false, show: false,
      x: Math.round(workArea.x + (workArea.width - width) / 2), y: Math.round(workArea.y + (workArea.height - height) / 2),
      webPreferences: { preload: path.join(here, 'settings-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false }
    });
    settingsWindow = child;
    child.removeMenu();
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (event, url) => { if (url !== settingsURL) event.preventDefault(); });
    child.on('closed', () => { settingsWindow = undefined; settingsLoading = undefined; if (window && !window.isDestroyed()) window.focus(); });
    settingsLoading = child.loadURL(settingsURL).catch(error => { if (!child.isDestroyed()) child.destroy(); throw error; });
  }
  const child = settingsWindow;
  await settingsLoading;
  if (child.isDestroyed()) return;
  if (pane) child.webContents.send('settings:pane', pane);
  if (child.isMinimized()) child.restore();
  child.show();
  child.focus();
}

function createWindow() {
  workbenchState = 'loading';
  window = new BrowserWindow({ ...windowBrand, show: false, width: 1180, height: 760, minWidth: Math.min(980,screen.getPrimaryDisplay().workAreaSize.width), minHeight: Math.min(600,screen.getPrimaryDisplay().workAreaSize.height), ...desktopFrame(false), title: uiText('密盒助手'), backgroundColor: '#f5f5f7', webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true,backgroundThrottling:false } });
  const main = window;
  main.webContents.ipc.on('window:present-workbench', (event, ready) => {
    if (!fromWindow(event, main, pageURL) || quitting || typeof ready !== 'boolean') return;
    workbenchState = ready ? 'ready' : 'error';
    openWorkbench();
  });
  const disposeDevice = installDeviceController({ ipcMain, webContents: window.webContents, library, authorize: trusted, getPreferences: () => preferences, dictationStateFile: path.join(app.getPath('userData'), 'device-dictation.json') });
  if (process.platform === 'win32') window.setAutoHideMenuBar(true);
  window.webContents.on('before-input-event', (_event, input) => {
    window.webContents.setIgnoreMenuShortcuts((input.control || input.meta) && ['r', 'l', 'd', '.', ','].includes(input.key.toLowerCase()));
  });
  window.on('closed', disposeDevice);
  window.on('close',event=>{if(!quitting){event.preventDefault();window.hide();}});
  const endSession = () => {
    dictationCorrection?.abort();
    resultGeneration++; captureGeneration++; captureIntent = 0; cloudConfig = undefined; cloudRequest?.abort(); pendingResult = null;
    for (const id of [...speakerJobs.keys()]) cancelSpeakerJob(id);
    settingsWindow?.destroy();
  };
  window.on('closed', endSession);
  window.webContents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
    if (!isMainFrame || inPlace) return;
    workbenchState = 'loading';
    endSession();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== pageURL) event.preventDefault(); });
  main.loadURL(pageURL).catch(error => {
    if (main.isDestroyed() || quitting) return;
    nativeDialog.showErrorBox(uiText('工作台加载失败'), error.message);
    app.quit();
  });
}

const runtimeRoot = app.isPackaged ? path.join(process.resourcesPath,'local-tools') : path.join(here,'../local-tools');
async function availableRuntime(name) {
  const leaf = name + (process.platform === 'win32' ? '.exe' : '');
  const subdirectory = name === 'whisper-cli' ? '' : name.startsWith('llama-funasr-') ? 'funasr' : 'llama';
  const folders = [path.join(runtimeRoot, subdirectory)];
  if (process.platform === 'darwin') folders.push('/opt/homebrew/bin','/usr/local/bin','/Applications/密盒助手.app/Contents/Helpers',...(process.env.PATH || '').split(path.delimiter).filter(path.isAbsolute));
  for (const folder of folders) {
    const file = path.join(folder,leaf);
    try { if ((await stat(file)).isFile()) return file; } catch {}
  }
  return null;
}
async function bundledWhisper() {
  const executable = await availableRuntime('whisper-cli');
  const modelPath = path.join(runtimeRoot,'ggml-base.bin');
  if (executable && (await stat(modelPath).catch(()=>null))?.isFile()) return { provider:'whisper',executable,modelPath };
  return null;
}
app.on('before-quit', () => { quitting = true; cloudRequest?.abort(); stopLocalCLIs(); });
app.on('before-quit', () => modelDownload?.abort());
app.on('before-quit', stopAsrServer);
app.whenReady().then(async () => {
if (process.platform === 'darwin') app.dock?.setIcon(path.join(here, 'assets', 'AppIcon.png'));
try {
  const saved = JSON.parse(await readFile(path.join(app.getPath('userData'), 'preferences.json'), 'utf8'));
  if (['system', 'dark', 'light'].includes(saved.appearance)) preferences.appearance = saved.appearance;
  for (const [key, value] of Object.entries(saved)) { try { validatePreferences({ [key]: value }); preferences[key] = value; } catch {} }
} catch (error) { if (error.code !== 'ENOENT') console.warn('无法读取外观或录音偏好，已使用默认设置'); }
modelSettings = new ModelSettings(path.join(app.getPath('userData'), 'models.json'), safeStorage);
try { await modelSettings.load(); } catch { console.warn('无法解密或读取模型配置，请在设置中重新保存'); }
if (process.platform === 'win32') {
  for (const config of Object.values(modelSettings.models)) {
    if (!['paraformer','funasr-nano'].includes(config.provider)) continue;
    const tool = config.provider === 'paraformer' ? 'llama-funasr-paraformer' : 'llama-funasr-cli';
    if (path.relative(path.join(runtimeRoot,'llama',tool+'.exe'),config.executable) === '') {
      config.executable = await availableRuntime(tool) || config.executable;
    }
  }
}
if (!modelSettings.models.asr) { const bundled = await bundledWhisper(); if (bundled) await modelSettings.save('asr', bundled); }
nativeTheme.themeSource = preferences.appearance;
if (process.platform === 'win32') {
  nativeTheme.on('updated', () => {
    for (const win of [window, settingsWindow]) {
      if (win && !win.isDestroyed()) win.setTitleBarOverlay(windowsCaption());
    }
  });
}
library = new RecordingLibrary(process.env.BEANPOD_LIBRARY_DIR || path.join(app.getPath('userData'), 'library'));
organizer = new ProjectOrganizer(library.rootDir);
trash = new RecordingTrash(library);
const sweepTrash=()=>trash.purgeExpired().catch(error=>console.warn('最近删除清理未完成：'+error.message));
await sweepTrash();
const trashSweep=setInterval(sweepTrash,3600000);trashSweep.unref();
app.once('before-quit',()=>clearInterval(trashSweep));
protocol.handle('beanpod', async request => {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
  try {
    let file;
    if (url.host === 'app') file = assets.get(url.pathname);
    if (url.host === 'audio') file = await library.audioPath(idValue(url.pathname.slice(1)));
    if (!file) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).href, { method: request.method, headers: request.headers });
  } catch { return new Response(null, { status: 404 }); }
});
session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
  const mainFrame = contents === window?.webContents && details.isMainFrame === true && details.requestingUrl === pageURL;
  const microphone = details.mediaTypes?.length > 0 && details.mediaTypes.every(type => type === 'audio');
  const armedDisplay = captureIntent > Date.now() && Array.isArray(details.mediaTypes) && details.mediaTypes.length === 0;
  callback(mainFrame && (permission === 'bluetooth' || permission === 'hid' || (permission === 'media' && (microphone || armedDisplay))));
});
session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) => contents === window?.webContents && origin === 'beanpod://app' && (permission === 'bluetooth' || permission === 'hid' || (permission === 'media' && details.mediaType === 'audio')));
session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
  const generation = captureGeneration;
  const allowed = captureIntent > Date.now() && request.frame === window?.webContents.mainFrame && request.frame?.url === pageURL && request.userGesture && request.audioRequested && request.videoRequested;
  captureIntent = 0;
  if (!allowed) return callback({});
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    if (generation !== captureGeneration || !sources.length || request.frame !== window?.webContents.mainFrame || request.frame?.url !== pageURL) return callback({});
    callback({ video: sources[0], audio: 'loopback' });
  } catch { callback({}); }
});
await registerIPC();
createWindow();
window.once('show',()=>{
  if(quitting)return;
  notch=installNotchPanel({BrowserWindow,screen,ipcMain,app,mainWindow:()=>window,preferences:()=>preferences,savePreferences,pageURL:'beanpod://app/notch.html',preloadPath:path.join(here,'notch-preload.cjs')});
  if(initialNotchSnapshot){notch.update(initialNotchSnapshot);initialNotchSnapshot=undefined;}
});
app.once('before-quit',()=>notch?.dispose());
app.once('before-quit',installXiaomiHIDChooser({session:session.defaultSession,mainWindow:()=>window,dialog}));
refreshAppMenu();
const desktopHandle=(channel,fn)=>{
  handle(channel,fn);
  if(channel==='workbench:dictation')ipcMain.handle('settings:dictation',async(event,action)=>{
    if(!fromWindow(event,settingsWindow,settingsURL)||!['trial','status'].includes(action))throw new Error('无效的语音输入操作。');
    if(action==='trial') openWorkbench();
    return fn(action);
  });
};
const disposeDesktop=await registerDesktop({handle:desktopHandle,library,app,preferences:()=>preferences,mainWindow:()=>window,openWorkbench,notch:()=>notch,cancelDictationCorrection:()=>dictationCorrection?.abort()});
app.once('before-quit',disposeDesktop);
app.on('activate', () => { if(!window || window.isDestroyed())createWindow();else openWorkbench(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

}).catch(error => { console.error(error); app.exit(1); });
