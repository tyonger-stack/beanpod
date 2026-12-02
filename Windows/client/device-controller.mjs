import { DeviceDictation } from './device-dictation.mjs';
import { bindBluetoothIPC, installDeviceChooser } from '../bridge/main.mjs';
import { createWindowsWiFiAdapter } from '../transport/windows-wifi.mjs';
import { DeviceWiFiTransport, authenticatedWiFiSession, privateDeviceHost } from '../transport/wifi.mjs';
import { D3200Session } from '../transport/session.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export function installDeviceController({ ipcMain, webContents, library, authorize, getPreferences = () => ({}), dictationStateFile, wifiAdapter = createWindowsWiFiAdapter() }) {
  let transport, deviceSession, stopChooser, choose, connected = false, busy = false, generation = 0, serial = '', syncTimer, reconnectTimer, retries = 0, wifiPrepared = null, restoringWiFi = 0;
  const pendingMarks = new Map();
  const dictation = new DeviceDictation({ stateFile: dictationStateFile });
  const channels = ['device:dictation-start', 'device:dictation-finish', 'device:dictation-cancel', 'device:mark', 'device:wifi-prepare', 'device:wifi-download', 'device:wifi-cancel', 'device:delete', 'device:sync', 'device:choose', 'device:connect', 'device:disconnect', 'device:list', 'device:download', 'device:record-start', 'device:record-pause', 'device:record-stop'];
  const emit = message => { if (!webContents.isDestroyed()) webContents.send('device:event', message); };
  function reset() {
    generation++;
    const prepared = wifiPrepared; wifiPrepared = null;
    void prepared?.transport?.disconnect();
    void restoreWiFi(prepared).catch(error => emit({ type: 'state', connected: false, message: error.message }));
    clearTimeout(syncTimer); clearTimeout(reconnectTimer); serial = ''; retries = 0;
    connected = false; busy = false; choose = undefined;
    stopChooser?.(); transport?.dispose();
    transport = bindBluetoothIPC({ ipcMain, webContents });
    const revision = generation;
    deviceSession = new D3200Session(transport, {
      maxAudioBytes: 128 * 1024 * 1024,
      onLiveChunk: chunk => { if (generation === revision && !dictation.active && (getPreferences().liveEnabled || (getPreferences().liveTranscriptAssist && ['local', 'analysis'].includes(getPreferences().transcriptAssist)))) emit({ type: 'live-audio', bytes: new Uint8Array(chunk.ogg), start: chunk.start }); },
      onLiveError: error => emit({ type: 'live-error', message: error.message }),
      onRecordingState: recordingState => {
        if (generation === revision && connected && !dictation.active) {
          emit({ type: 'recording', recordingState });
          if (recordingState === 'idle') scheduleSync();
          if (recordingState === 'recording' && (getPreferences().liveEnabled || (getPreferences().liveTranscriptAssist && ['local', 'analysis'].includes(getPreferences().transcriptAssist)))) void deviceSession.startLive(deviceSession.activeFileID);
          else void deviceSession.stopLive();
        }
      },
    });
    transport.onDisconnect(() => {
      if (generation !== revision) return;
      connected = false; emit({ type: 'state', connected: false, message: '设备已断开' });
      scheduleReconnect();
    });
    stopChooser = installDeviceChooser(webContents, (devices, callback) => {
      if (webContents.mainFrame.url !== 'beanpod://app/index.html') { callback(null); return; }
      choose = callback;
      emit({ type: 'choices', devices });
    });
  }
  function handle(channel, fn) { ipcMain.handle(channel, async (event, ...args) => { authorize(event); return fn(...args); }); }
  async function run(fn, allowDictation = false) {
    await dictation.ensureReady();
    if (dictation.active && !allowDictation) throw new Error('密盒正在用于语音输入');
    if (busy) throw new Error('设备正在处理其他操作');
    const revision = generation; const current = deviceSession;
    busy = true;
    try { return await fn(current, () => { if (generation !== revision) throw new Error('设备操作已取消'); }); }
    catch (error) { if (generation === revision) { connected = current.state === 'ready'; emit({ type: 'state', connected, message: error.message }); } throw error; }
    finally { if (generation === revision) busy = false; }
  }
  for (const [channel, method] of [['device:dictation-start','begin'],['device:dictation-finish','finish'],['device:dictation-cancel','cancel']]) {
    handle(channel, token => run((current, check) => dictation[method](token, current, serial, check), true));
  }
  handle('device:choose', id => {
    if (id !== null && (typeof id !== 'string' || id.length > 512)) throw new Error('Invalid Bluetooth selection');
    if (!choose) throw new Error('设备选择已结束');
    choose(id);
    return true;
  });
  handle('device:connect', () => run(async (current, check) => {
    const info = await current.connect(); check(); connected = true; serial = info.serial; retries = 0;
    scheduleSync();
    emit({ type: 'state', connected: true, message: `已连接 · 电量 ${info.micBattery}% · 固件 ${info.firmware}` });
    emit({ type: 'recording', recordingState: current.recordingState });
    return info;
  }, true));
  handle('device:disconnect', async () => { reset(); emit({ type: 'state', connected: false, message: '设备已断开' }); return true; });
  async function withDownloadState(listing, check) {
    const known = new Set((await library.list()).map(item => item.origin));
    check();
    return { ...listing, serial, files: listing.files.map(file => ({ ...file, downloaded: known.has(origin(file.id)) })) };
  }
  handle('device:list', () => run(async (current, check) => {
    const result = await current.listFiles(); check();
    if ((getPreferences().liveEnabled || (getPreferences().liveTranscriptAssist && ['local', 'analysis'].includes(getPreferences().transcriptAssist))) && current.recordingState === 'recording') void current.startLive(result.activeFileID);
    return withDownloadState(result, check);
  }));
  for (const [channel, method] of [
    ['device:record-start', 'startRecording'],
    ['device:record-pause', 'pauseRecording'],
    ['device:record-stop', 'stopRecording'],
  ]) {
    handle(channel, (...args) => {
      if (args.length) throw new Error('Invalid recording control arguments');
      if (!connected) throw new Error('请先连接设备');
      return run(async (current, check) => {
        await current[method](); check();
        if (current.state !== 'ready') throw new Error('设备已断开');
        return { recordingState: current.recordingState };
      });
    });
  }
  const fileID = id => { if (!Number.isInteger(id) || id < 0 || id > 0xffffffff) throw new Error('Invalid device file ID'); return id; };
  const origin = id => `D3200 ${serial || 'unknown'} · 设备文件 ${id}`;
  async function download(current, check, id, listing) {
    if (dictation.owns(serial, id)) throw new Error('这条设备文件属于语音输入会话，不导入录音库');
    const file = listing.files.find(file => file.id === id);
    if (!file || !listing.complete) throw new Error('文件不在完整设备列表中，请刷新');
    if (listing.activeFileID === id) throw new Error('这条录音仍在录制，停止录制后再下载');
    const existing = (await library.list()).find(item => item.origin === origin(id));
    if (existing) return { ...existing, alreadyImported: true };
    const result = await current.downloadFile(id, { audioBytes: file.audioBytes, onProgress: ({ received, expected }) => emit({ type: 'progress', received, expected }) });
    check();
    const directory = await mkdtemp(path.join(os.tmpdir(), 'beanpod-device-'));
    try {
      const source = path.join(directory, `${id}.ogg`);
      await writeFile(source, result.ogg, { flag: 'wx' }); check();
      const recordedAt = file.startDate ? new Date(file.startDate).getTime() : undefined;
      const item = await library.importAudio(source, { title: `D3200 ${file.startDate ? new Date(file.startDate).toLocaleString() : id}`, duration: result.raw.length / 160 * 0.02, origin: origin(id), ...(recordedAt !== undefined ? { recordedAt } : {}), marks: [...result.marks, ...(pendingMarks.get(origin(id)) || [])].filter(value => value <= result.raw.length / 160 * .02 + 1).sort((a, b) => a - b).reduce((marks, value) => { if (!marks.length || value - marks.at(-1) >= 2) marks.push(value); return marks; }, []) });
      pendingMarks.delete(origin(id));
      return { ...item, askKeep: getPreferences().askKeep !== false };
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
  async function sync() {
    if (dictation.active || !connected || deviceSession.recordingState !== 'idle') return [];
    return run(async (current, check) => {
      const listing = await current.listFiles(); check();
      if (!listing.complete) throw new Error('设备列表不完整');
      const imported = [];
      for (const file of listing.files) {
        if (file.id === listing.activeFileID || dictation.owns(serial, file.id) || !file.audioBytes) continue;
        const item = await download(current, check, file.id, listing); check();
        if (!item.alreadyImported) { imported.push(item); emit({ type: 'imported', item }); }
      }
      emit({ type: 'listing', result: await withDownloadState(listing, check) });
      return imported;
    });
  }
  function scheduleReconnect(force = false) {
    clearTimeout(reconnectTimer);
    if (wifiPrepared || restoringWiFi || !serial || (getPreferences().autoReconnect === false && !force) || retries >= 5) return;
    reconnectTimer = setTimeout(async () => {
      if (busy) { scheduleReconnect(force); return; }
      retries++;
      try {
        await run(async (current, check) => {
          const info = await current.connect(); check(); connected = true; serial = info.serial; retries = 0;
          emit({ type: 'state', connected: true, message: '设备已重新连接' });
          emit({ type: 'recording', recordingState: current.recordingState });
          scheduleSync();
        }, true);
      } catch { scheduleReconnect(force); }
    }, Math.min(30000, 2000 * 2 ** retries));
  }
  function scheduleSync() {
    clearTimeout(syncTimer);
    if (dictation.active || !getPreferences().autoDownload) return;
    syncTimer = setTimeout(() => {
      if (busy) { scheduleSync(); return; }
      void sync().catch(error => emit({ type: 'state', connected, message: '自动下载失败：' + error.message }));
    }, 1500);
  }
  handle('device:mark', seconds => run(async (current, check) => {
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 86400 || current.recordingState !== 'recording') throw new Error('当前不能标记重点');
    let id = current.activeFileID;
    if (!id) { const listing = await current.listFiles(); check(); id = listing.activeFileID; }
    if (!id) throw new Error('还没有收到当前录音编号，请稍后再标记');
    const key = origin(id), marks = pendingMarks.get(key) || [];
    if (!marks.some(value => Math.abs(value - seconds) < 2)) marks.push(seconds);
    pendingMarks.set(key, marks); return marks;
  }));
  handle('device:sync', sync);
  handle('device:download', id => run(async (current, check) => {
    fileID(id);
    const listing = await current.listFiles(); check();
    return download(current, check, id, listing);
  }));
  handle('device:delete', request => run(async (current, check) => {
    const id = fileID(typeof request === 'object' && request !== null ? request.id : request);
    const expectedSerial = typeof request === 'object' && request !== null ? request.serial : serial;
    if (!connected || !serial || expectedSerial !== serial) throw new Error('设备来源不符，请重新核对密盒文件');
    const listing = await current.listFiles(); check();
    if (!connected || expectedSerial !== serial) throw new Error('设备来源不符，请重新核对密盒文件');
    if (!listing.complete || !listing.files.some(file => file.id === id)) throw new Error('请刷新完整文件列表');
    if (listing.activeFileID === id || current.recordingState !== 'idle') throw new Error('录音结束后才能删除设备文件');
    await current.deleteFile(id); check();
    return true;
  }));
  function restoreWiFi(prepared) {
    if (!prepared?.snapshot || !wifiAdapter) return Promise.resolve();
    if (!prepared.restoration) {
      restoringWiFi++;
      prepared.restoration = Promise.resolve(prepared.joining).catch(() => {}).then(() => wifiAdapter.restore(prepared.snapshot)).catch(() => { throw new Error('未能恢复原来的 Wi-Fi，请在系统设置手动连接'); }).finally(() => { restoringWiFi--; });
    }
    return prepared.restoration;
  }
  handle('device:wifi-prepare', () => run(async (current, check) => {
    if (restoringWiFi) throw new Error('正在恢复原来的 Wi-Fi，请稍后重试');
    if (current.recordingState !== 'idle') throw new Error('请先结束密盒录音');
    const listing = await current.listFiles(); check();
    if (!listing.complete) throw new Error('设备文件列表不完整');
    const snapshot = wifiAdapter ? await wifiAdapter.snapshot() : null; check();
    const stamp = String(Date.now()), credentials = { ssid: 'WiFi-' + stamp, password: stamp };
    const endpoint = await current.configureWiFi(credentials); check();
    if (!privateDeviceHost(endpoint.host) || !endpoint.port) throw new Error('设备返回了无效热点地址');
    wifiPrepared = { credentials, endpoint, listing, crypto: current.crypto, snapshot };
    const prepared = wifiPrepared;
    clearTimeout(reconnectTimer);
    try {
      await current.disconnect(); check();
      if (wifiPrepared !== prepared) throw new Error('Wi-Fi 快传已取消');
      if (wifiAdapter) { prepared.joining = wifiAdapter.join(credentials, snapshot); const joined = await prepared.joining; if (joined?.localAddress) prepared.endpoint.localAddress = joined.localAddress; }
      check(); if (wifiPrepared !== prepared) throw new Error('Wi-Fi 快传已取消');
      return { ...credentials, ...endpoint, files: listing.files.length, automatic: Boolean(wifiAdapter) };
    } catch (error) {
      try { await restoreWiFi(prepared); } finally { if (wifiPrepared === prepared) wifiPrepared = null; scheduleReconnect(true); }
      throw error;
    }
  }));
  handle('device:wifi-download', () => run(async (_current, check) => {
    if (!wifiPrepared) throw new Error('请先打开密盒热点并连接');
    const prepared = wifiPrepared;
    const checkWiFi = () => { check(); if (wifiPrepared !== prepared) throw new Error('Wi-Fi 快传已取消'); };
    const transport = new DeviceWiFiTransport(prepared.endpoint); prepared.transport = transport;
    const current = authenticatedWiFiSession(transport, prepared.crypto, { maxAudioBytes: 128 * 1024 * 1024 });
    const imported = [];
    try {
      await transport.connect(); checkWiFi();
      for (const file of prepared.listing.files) {
        if (file.id === prepared.listing.activeFileID || dictation.owns(serial, file.id) || !file.audioBytes) continue;
        const item = await download(current, checkWiFi, file.id, prepared.listing); checkWiFi();
        if (!item.alreadyImported) { transport.finishFile(); imported.push(item); emit({ type: 'imported', item }); }
      }
      transport.finish();
      return imported;
    } finally {
      await current.disconnect();
      try { await restoreWiFi(prepared); } finally { if (wifiPrepared === prepared) wifiPrepared = null; scheduleReconnect(true); }
    }
  }));
  handle('device:wifi-cancel', async () => {
    const prepared = wifiPrepared; wifiPrepared = null;
    prepared?.transport?.finish(); await prepared?.transport?.disconnect();
    try { await restoreWiFi(prepared); } finally { scheduleReconnect(true); } return true;
  });
  const navigating = (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) reset(); };
  webContents.on('did-start-navigation', navigating);
  reset();
  const dispose = () => {
    generation++; const prepared = wifiPrepared; wifiPrepared = null; void prepared?.transport?.disconnect(); void restoreWiFi(prepared).catch(() => {}); clearTimeout(syncTimer); clearTimeout(reconnectTimer); stopChooser?.(); transport?.dispose();
    webContents.removeListener('did-start-navigation', navigating);
    for (const channel of channels) ipcMain.removeHandler(channel);
  };
  dispose.reset = reset;
  return dispose;
}
