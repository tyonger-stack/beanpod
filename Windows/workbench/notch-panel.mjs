import { spawn } from 'node:child_process';

export const notchTiming = Object.freeze({ collapse: 320, feedback: 2700, poll: 80 });
export function notchBounds(display, state) {
  const width = state.feedback ? 320 : state.expanded ? 360 : ['recording', 'paused', 'saving'].includes(state.phase) ? 184 : 96;
  const height = state.feedback ? 126 : state.expanded ? 116 + (state.clip ? 66 : 0) + (state.job ? 40 : 0) : 24;
  return { x: Math.round(display.bounds.x + (display.bounds.width - width) / 2), y: display.bounds.y, width, height };
}
export function normalizeNotchState(input = {}) {
  const phases = ['idle', 'requesting', 'recording', 'paused', 'saving', 'retry'];
  return {
    phase: phases.includes(input.phase) ? input.phase : 'idle',
    elapsed: Number.isFinite(input.elapsed) ? Math.max(0, Math.min(input.elapsed, 864000)) : 0,
    level: Number.isFinite(input.level) ? Math.max(0, Math.min(input.level, 1)) : 0,
    source: ['auto', 'microphone', 'system', 'both', 'device', 'xiaomi'].includes(input.source) ? input.source : 'auto',
    sourceName: typeof input.sourceName === 'string' ? input.sourceName.slice(0, 100) : '',
    deviceConnected: input.deviceConnected === true,
    withSystem: input.withSystem === true,
    canPause: input.canPause !== false,
    clip: input.clip && typeof input.clip.url === 'string' && /^https?:\/\//.test(input.clip.url) ? {url:input.clip.url.slice(0,2000),platform:String(input.clip.platform || '视频').slice(0,30),title:String(input.clip.title || '').slice(0,200)} : null,
    job: typeof input.job === 'string' ? input.job.slice(0,100) : '',
    error: typeof input.error === 'string' ? input.error.slice(0, 200) : '',
  };
}
export function createNotchState({ changed = () => {}, now = Date.now, recordingFeedback = true } = {}) {
  let state = { ...normalizeNotchState(), visible: true, expanded: false, pinned: false, feedback: null };
  let collapseAt = 0, feedbackUntil = 0, inside = false;
  const emit = () => changed({ ...state });
  return {
    get: () => ({ ...state }),
    visible(value) { state.visible = Boolean(value); if (!value) {state.expanded = state.pinned = false; state.feedback = null; collapseAt = feedbackUntil = 0;} emit(); },
    hover(value) {
      if (!state.visible) return;
      if (value) { collapseAt = 0; if (!state.feedback && !state.expanded) {state.expanded = true; emit();} }
      else if (inside && !state.pinned) collapseAt = now() + notchTiming.collapse;
      inside = value;
    },
    pin() { if (!state.visible || state.feedback) return; state.pinned = state.expanded = true; collapseAt = 0; emit(); },
    outsideClick() { if (!state.pinned) return; state.pinned = state.expanded = false; collapseAt = 0; emit(); },
    update(input) {
      const next = normalizeNotchState(input), previous = state.phase;
      state = { ...state, ...next };
      const started = !['recording','paused','saving'].includes(previous) && next.phase === 'recording';
      const ended = ['recording','paused','saving'].includes(previous) && next.phase === 'idle';
      if (recordingFeedback && state.visible && (started || ended)) {
        state.feedback = { kind: started ? 'started' : 'ended', elapsed: started ? next.elapsed : Math.max(next.elapsed, this.lastElapsed || 0) };
        state.expanded = state.pinned = false; collapseAt = 0; feedbackUntil = now() + notchTiming.feedback;
      }
      if (['recording','paused','saving'].includes(next.phase)) this.lastElapsed = next.elapsed;
      emit();
    },
    preview(started) {
      if (!state.visible) return;
      state.feedback = {kind:started?'started':'ended',elapsed:48,preview:true};
      state.expanded=state.pinned=false;collapseAt=0;feedbackUntil=now()+notchTiming.feedback;emit();
    },
    tick() {
      if (feedbackUntil && now() >= feedbackUntil) {feedbackUntil = 0; state.feedback = null; emit();}
      if (collapseAt && now() >= collapseAt && !state.pinned) {collapseAt = 0; state.expanded = false; emit();}
    },
  };
}
function windowsMouseClicks(onClick) {
  if (process.platform !== 'win32') return () => {};
  const script = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class BeanpodMouse { [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key); }'; $previous=$false; while($true){ $down=([BeanpodMouse]::GetAsyncKeyState(1) -lt 0) -or ([BeanpodMouse]::GetAsyncKeyState(2) -lt 0); if($down -and -not $previous){[Console]::WriteLine('down')}; $previous=$down; Start-Sleep -Milliseconds 30 }`;
  const child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], {windowsHide:true,stdio:['ignore','pipe','ignore']});
  child.stdout.on('data', data => { if(data.toString().includes('down')) onClick(); });
  child.on('error', () => {});
  return () => child.kill();
}
export function installNotchPanel({ BrowserWindow, screen, ipcMain, app, mainWindow, preferences = () => ({}), savePreferences = async () => {}, pageURL, preloadPath, platform = process.platform }) {
  let win, disposed = false, lastBounds, stopClicks, commandBusy = false, lastExpanded = false;
  const contains = point => { const b=win?.getBounds(); return b && point.x >= b.x && point.x < b.x+b.width && point.y >= b.y && point.y < b.y+b.height; };
  const windows = platform === 'win32';
  const inHotZone = point => {
    const { x, y, width } = screen.getPrimaryDisplay().bounds;
    const center = x + width / 2;
    return point.x >= center - 16 && point.x < center + 16 && point.y >= y && point.y < y + 2;
  };
  let wasHot = windows && inHotZone(screen.getCursorScreenPoint());
  const state = createNotchState({changed: render, recordingFeedback: !windows});
  function render(snapshot) {
    if (!win || win.isDestroyed()) return;
    if (!snapshot.visible || (windows && !snapshot.expanded && !snapshot.feedback)) {
      if (windows) win.setIgnoreMouseEvents(true);
      win.hide(); stopClicks?.(); stopClicks=undefined;lastExpanded=false;return;
    }
    if (windows) win.setIgnoreMouseEvents(false);
    const bounds=notchBounds(screen.getPrimaryDisplay(),snapshot);
    if (JSON.stringify(bounds)!==JSON.stringify(lastBounds)) {win.setBounds(bounds,false);lastBounds=bounds;}
    if (!win.isVisible()) win.showInactive();
    win.webContents.send('notch:changed',{...snapshot,language:preferences().language||'system'});
    if(snapshot.expanded && !lastExpanded) {const target=mainWindow();if(target && !target.isDestroyed())target.webContents.send('workbench:shortcut',{type:'notchExpanded'});}
    lastExpanded=snapshot.expanded;
    if (snapshot.pinned && !stopClicks) stopClicks=windowsMouseClicks(()=>{if(!contains(screen.getCursorScreenPoint()))state.outsideClick();});
    if (!snapshot.pinned && stopClicks) {stopClicks();stopClicks=undefined;}
  }
  win = new BrowserWindow({width:96,height:24,show:false,type:'panel',enableLargerThanScreen:true,frame:false,transparent:true,resizable:false,movable:false,minimizable:false,maximizable:false,fullscreenable:false,focusable:false,skipTaskbar:true,hasShadow:false,alwaysOnTop:true,acceptFirstMouse:true,webPreferences:{preload:preloadPath,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
  win.setAlwaysOnTop(true,'screen-saver');
  win.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',event=>event.preventDefault());
  const trusted = event => {
    if (disposed || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== pageURL) throw new Error('Untrusted notch sender');
  };
  ipcMain.handle('notch:state',event=>{trusted(event);return {...state.get(),language:preferences().language||'system'};});
  ipcMain.handle('notch:action',async(event,action,value)=>{
    trusted(event);
    if(action==='pin'){if(windows && !win.isVisible())return false;state.pin();return true;}
    if(action==='hover'){if(typeof value !== 'boolean')throw new Error('Invalid hover');if(!windows || win.isVisible())state.hover(value);return true;}
    if(action==='hide'){await savePreferences({notchPanel:false});state.visible(false);return true;}
    if(!['start','computer','device','pause','stop','system','import'].includes(action))throw new Error('Invalid notch action');
    if(action==='system' && typeof value !== 'boolean')throw new Error('Invalid source toggle');
    if(commandBusy)return false;
    const target=mainWindow();if(!target || target.isDestroyed())return false;
    commandBusy=true;
    try {
      await target.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('beanpod-notch-command',{detail:${JSON.stringify({action,value:action==='system'?value:undefined})}})); void 0;`,true);
      return true;
    } finally {commandBusy=false;}
  });
  win.webContents.once('did-finish-load',()=>{render(state.get());const target=mainWindow();if(target && !target.isDestroyed())target.webContents.send('workbench:shortcut',{type:'notchReady'});});
  void win.loadURL(pageURL);
  state.visible(preferences().notchPanel !== false);
  const reposition=()=>{lastBounds=null;if(windows)wasHot=inHotZone(screen.getCursorScreenPoint());render(state.get());};
  screen.on('display-added',reposition);screen.on('display-removed',reposition);screen.on('display-metrics-changed',reposition);
  const outsideApp=(_event,focused)=>{if(focused!==win && state.get().pinned)state.outsideClick();};
  app.on('browser-window-focus',outsideApp);
  const timer=setInterval(()=>{
    if(disposed)return;
    const point=screen.getCursorScreenPoint(), snapshot=state.get();
    if(windows){
      const hot=inHotZone(point);
      const panelOpen = snapshot.expanded || snapshot.feedback;
      state.hover(panelOpen ? hot || contains(point) : hot && !wasHot);
      wasHot=hot;
    } else state.hover(contains(point));
    state.tick();
  },notchTiming.poll);
  timer.unref?.();
  return {
    update: input=>{state.update(input);return true;},
    setVisible: async value=>{await savePreferences({notchPanel:Boolean(value)});if(windows)wasHot=inHotZone(screen.getCursorScreenPoint());state.visible(value);},
    preview:started=>state.preview(Boolean(started)),
    refresh:()=>render(state.get()),
    getState:state.get,
    getWindow:()=>win,
    dispose(){disposed=true;clearInterval(timer);stopClicks?.();screen.removeListener('display-added',reposition);screen.removeListener('display-removed',reposition);screen.removeListener('display-metrics-changed',reposition);app.removeListener('browser-window-focus',outsideApp);ipcMain.removeHandler('notch:state');ipcMain.removeHandler('notch:action');if(!win.isDestroyed())win.destroy();},
  };
}
