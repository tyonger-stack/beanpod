const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('beanpod', {
  platform: process.platform,
  windowAction: action=>ipcRenderer.invoke('window:action',action),
  workbenchSettings: (...args)=>ipcRenderer.invoke('workbench:settings',...args),
  dictation: action => ipcRenderer.invoke('settings:dictation',action),
  verifyQwenModel: tier => ipcRenderer.invoke('models:verifyQwen', tier),
  inspectRuntime: force => ipcRenderer.invoke('models:runtime',force===true),
  benchmarkRuntime: () => ipcRenderer.invoke('models:benchmark'),
  selectDownloadedModel: id=>ipcRenderer.invoke('models:selectDownloaded',id),
  chooseLocalModel: provider => ipcRenderer.invoke('models:chooseLocal', provider),
  useBundledModel: () => ipcRenderer.invoke('models:bundled'),
  downloadModel: id => ipcRenderer.invoke('models:download', id),
  cancelModelDownload: () => ipcRenderer.invoke('models:cancelDownload'),
  onModelDownload: callback => { const listener = (_event, value) => callback(value); ipcRenderer.on('models:downloadProgress', listener); return () => ipcRenderer.removeListener('models:downloadProgress', listener); },
  systemRecognizers: () => ipcRenderer.invoke('models:systemList'),
  useSystemRecognizer: id => ipcRenderer.invoke('models:useSystem', id),
  saveModel: (kind, config) => ipcRenderer.invoke('models:save', kind, config),
  testModel: kind => ipcRenderer.invoke('models:test', kind),
  getSettings: () => ipcRenderer.invoke('settings:read'),
  updateSettings: patch => ipcRenderer.invoke('settings:update', patch),
  configureCloud: config => ipcRenderer.invoke('cloud:configure', config),
  onSettingsPane: callback => {
    const listener = (_event, pane) => { if (['models','dictation','general','vocabulary','connect'].includes(pane)) callback(pane); };
    ipcRenderer.on('settings:pane', listener);
    return () => ipcRenderer.removeListener('settings:pane', listener);
  }
});
