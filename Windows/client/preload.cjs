const { contextBridge, ipcRenderer } = require('electron');
const workbenchActions = new Set(['notchState','find','ask','read','files','link','login','loginClear','exportAudio','source','clipboard','minutes','pullMinute','installLark','configureLark','loginLark','video','jobs','openJob','connect','http','dictation','dictationText','dictationHUD','dictationHistory','polishDictation','promoteDictation','recordingStatus','prefs','migrate','inbox']);
contextBridge.exposeInMainWorld('workbench', Object.freeze({
  invoke: (action,...args) => {
    if (!workbenchActions.has(action)) throw new Error('未知操作');
    return ipcRenderer.invoke('workbench:' + action,...args);
  },
  importDropped: files => ipcRenderer.invoke('workbench:drop',files.map(file=>require('electron').webUtils.getPathForFile(file)).filter(Boolean)),
  onShortcut: callback => { const listener=(_event,action)=>callback(action); ipcRenderer.on('workbench:shortcut',listener); return ()=>ipcRenderer.removeListener('workbench:shortcut',listener); }
}));
contextBridge.exposeInMainWorld('beanpod', Object.freeze({
  platform: process.platform,
  presentWorkbench: ready => ipcRenderer.send('window:present-workbench', ready),
  showAppMenu:()=>ipcRenderer.invoke('app:menu'),
  windowAction: action=>ipcRenderer.invoke('window:action',action),
  reportCaptureSource: (source,selected)=>ipcRenderer.invoke('capture:source',source,selected),
  cardHistory: deviceID => ipcRenderer.invoke('getseed:history', deviceID),
  importCard: (bytes, meta) => ipcRenderer.invoke('getseed:import', bytes, meta),
  capturePreferences: () => ipcRenderer.invoke('settings:automation'),
  getAutomation: () => ipcRenderer.invoke('settings:automation'),
  playbackMark:(id,operation,time)=>ipcRenderer.invoke('library:playbackMark',id,operation,time),
  setPlaybackRate:rate=>ipcRenderer.invoke('settings:playbackRate',rate),
  cancelLiveAssist: sessionId => ipcRenderer.invoke('cloud:cancelLiveAssist', sessionId),
  liveAssist: payload => ipcRenderer.invoke('cloud:liveAssist', payload),
  liveTranscribe: (bytes, preview = false, asrPrepared = false) => ipcRenderer.invoke('cloud:liveTranscribe', bytes, preview, asrPrepared),
  warmTranscribe: () => ipcRenderer.invoke('cloud:warmTranscribe'),
  openSettings: pane => ipcRenderer.invoke('settings:open', pane),
  connectDevice: () => ipcRenderer.invoke('device:connect'),
  disconnectDevice: () => ipcRenderer.invoke('device:disconnect'),
  listDeviceFiles: () => ipcRenderer.invoke('device:list'),
  beginDeviceDictation: token => ipcRenderer.invoke('device:dictation-start', token),
  finishDeviceDictation: token => ipcRenderer.invoke('device:dictation-finish', token),
  cancelDeviceDictation: token => ipcRenderer.invoke('device:dictation-cancel', token),
  startDeviceRecording: () => ipcRenderer.invoke('device:record-start'),
  pauseDeviceRecording: () => ipcRenderer.invoke('device:record-pause'),
  stopDeviceRecording: () => ipcRenderer.invoke('device:record-stop'),
  markDeviceRecording: seconds => ipcRenderer.invoke('device:mark', seconds),
  prepareDeviceWiFi: () => ipcRenderer.invoke('device:wifi-prepare'),
  downloadDeviceWiFi: () => ipcRenderer.invoke('device:wifi-download'),
  cancelDeviceWiFi: () => ipcRenderer.invoke('device:wifi-cancel'),
  deleteDeviceFile: id => ipcRenderer.invoke('device:delete', id),
  syncDeviceFiles: () => ipcRenderer.invoke('device:sync'),
  downloadDeviceFile: id => ipcRenderer.invoke('device:download', id),
  chooseDevice: id => ipcRenderer.invoke('device:choose', id),
  onDeviceEvent: callback => {
    const listener = (_event, message) => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'choices' && Array.isArray(message.devices)) callback({ type: 'choices', devices: message.devices.map(device => ({ deviceId: String(device.deviceId), deviceName: String(device.deviceName || '') })) });
      else if (message.type === 'state' && typeof message.connected === 'boolean') callback({ type: 'state', connected: message.connected, message: String(message.message || '') });
      else if (message.type === 'recording' && ['recording', 'paused', 'idle'].includes(message.recordingState)) callback({ type: 'recording', recordingState: message.recordingState });
      else if (message.type === 'live-audio' && message.bytes instanceof Uint8Array && message.bytes.length <= 65536 && Number.isFinite(message.start)) callback({ type: 'live-audio', bytes: message.bytes, start: message.start });
      else if (message.type === 'live-error') callback({ type: 'live-error', message: String(message.message || '') });
      else if (message.type === 'imported' && message.item && Number.isInteger(message.item.id)) callback({ type: 'imported', item: message.item });
      else if (message.type === 'listing' && message.result?.complete === true && Array.isArray(message.result.files)) callback({type:'listing',result:{complete:true,activeFileID:message.result.activeFileID,files:message.result.files.filter(file => Number.isInteger(file.id) && typeof file.downloaded === 'boolean')}});
      else if (message.type === 'progress' && Number.isFinite(message.received) && Number.isFinite(message.expected)) callback({ type: 'progress', received: message.received, expected: message.expected });
    };
    ipcRenderer.on('device:event', listener);
    return () => ipcRenderer.removeListener('device:event', listener);
  },
  configureCloud: config => ipcRenderer.invoke('cloud:configure', config),
  runSpeakerRelabel: (id, numSpeakers) => ipcRenderer.invoke('speakers:relabel', id, numSpeakers),
  runCloud: (id, kind, options) => ipcRenderer.invoke('cloud:run', id, kind, options),
  onTranscriptProgress: callback => {
    const listener = (_event, update) => {
      if (!update || !Number.isInteger(update.id) || typeof update.transcript !== 'string' || !Array.isArray(update.segments)) return;
      callback({ id: update.id, phase: typeof update.phase === 'string' ? update.phase : '', transcript: update.transcript, segments: update.segments, speakers: Array.isArray(update.speakers) ? update.speakers : [], transcribedBy: typeof update.transcribedBy === 'string' ? update.transcribedBy : '', transcriptRun: typeof update.transcriptRun === 'string' ? update.transcriptRun : '' });
    };
    ipcRenderer.on('library:transcript', listener);
    return () => ipcRenderer.removeListener('library:transcript', listener);
  },
  rewriteModes: () => ipcRenderer.invoke('rewrite:modes'),
  batchOrganize: (ids, operation, value) => ipcRenderer.invoke('organize:batch', ids, operation, value),
  renameTag: (oldName, name) => ipcRenderer.invoke('organize:renameTag', oldName, name),
  deleteTag: name => ipcRenderer.invoke('organize:deleteTag', name),
  emptyTrash: () => ipcRenderer.invoke('trash:empty'),
  exportMany: (ids, format) => ipcRenderer.invoke('library:exportMany', ids, format),
  listTrash: () => ipcRenderer.invoke('trash:list'),
  moveToTrash: id => ipcRenderer.invoke('trash:move', id),
  restoreTrash: id => ipcRenderer.invoke('trash:restore', id),
  deleteTrash: id => ipcRenderer.invoke('trash:deleteForever', id),
  applyCloud: token => ipcRenderer.invoke('cloud:apply', token),
  cancelCloud: pause => ipcRenderer.invoke('cloud:cancel', pause === true),
  toggleStar: id => ipcRenderer.invoke('library:toggleStar', id),
  organization: () => ipcRenderer.invoke('organize:list'),
  createProject: name => ipcRenderer.invoke('organize:createProject', name),
  renameProject: (id, name) => ipcRenderer.invoke('organize:renameProject', id, name),
  removeProject: id => ipcRenderer.invoke('organize:removeProject', id),
  moveRecording: (id, projectId) => ipcRenderer.invoke('organize:move', id, projectId),
  addTag: (id, tag) => ipcRenderer.invoke('organize:addTag', id, tag),
  removeTag: (id, tag) => ipcRenderer.invoke('organize:removeTag', id, tag),
  waveform: id => ipcRenderer.invoke('library:waveform', id),
  list: () => ipcRenderer.invoke('library:list'),
  get: id => ipcRenderer.invoke('library:get', id),
  removeRewrite: (id, rewriteId) => ipcRenderer.invoke('rewrite:remove', id, rewriteId),
  replaceTranscriptWords: (id, options) => ipcRenderer.invoke('library:replaceTranscriptWords', id, options),
  update: (id, patch) => ipcRenderer.invoke('library:update', id, patch),
  toggleTodo: (recordId, todoId) => ipcRenderer.invoke('library:toggleTodo', recordId, todoId),
  importAudio: () => ipcRenderer.invoke('library:importAudio'),
  importNote: () => ipcRenderer.invoke('library:importNote'),
  newNote: () => ipcRenderer.invoke('library:newNote'),
  exportNote: id => ipcRenderer.invoke('library:exportNote', id),
  exportAudio: id => ipcRenderer.invoke('library:exportAudio', id),
  armSystemCapture: armed => ipcRenderer.sendSync('capture:arm', armed),
  saveCapture: (bytes, duration, mode, marks, captions, warmupUntil) => ipcRenderer.invoke('library:saveCapture', bytes, duration, mode, marks, captions, warmupUntil)
}));

const CHANNEL = 'beanpod:bluetooth';
const bytes = value => Array.isArray(value) && value.length > 0 && value.length <= 65536 && value.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
function createBluetoothAPI(ipcRenderer) {
  return Object.freeze({
    send(message) {
      if (!message || typeof message !== 'object') throw new Error('Invalid Bluetooth event');
      let safe;
      if (message.type === 'cancel-selection') safe = { type: 'cancel-selection' };
      else if (message.type === 'data' && bytes(message.bytes)) safe = { type: 'data', bytes: [...message.bytes] };
      else if (message.type === 'disconnect') safe = { type: 'disconnect', error: String(message.error || 'Bluetooth disconnected').slice(0, 512) };
      else if (message.type === 'reply' && Number.isSafeInteger(message.id) && message.id > 0 && typeof message.ok === 'boolean') {
        safe = { type: 'reply', id: message.id, ok: message.ok, error: String(message.error || '').slice(0, 512) };
      } else throw new Error('Invalid Bluetooth event');
      ipcRenderer.send(CHANNEL, safe);
    },
    subscribe(callback) {
      const listener = (_event, message) => {
        if (!message || message.type !== 'request' || !Number.isSafeInteger(message.id) || message.id < 1) return;
        if (!['connect', 'write', 'disconnect'].includes(message.method)) return;
        if (message.method === 'write' && !bytes(message.bytes)) return;
        callback({ type: 'request', id: message.id, method: message.method, ...(message.method === 'write' ? { bytes: [...message.bytes] } : {}) });
      };
      ipcRenderer.on(CHANNEL, listener);
      return () => ipcRenderer.removeListener(CHANNEL, listener);
    },
  });
}
contextBridge.exposeInMainWorld('bluetooth', createBluetoothAPI(ipcRenderer));
