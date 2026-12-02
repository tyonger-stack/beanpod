import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
export const dictationShortcuts = ['F8', 'F9', 'F10', 'CommandOrControl+Shift+Space'];
export function watchKeyRelease(shortcut, { macFocus, platform = process.platform, spawnProcess = spawn, released, failed }) {
  if (!dictationShortcuts.includes(shortcut)) throw new Error('不支持的语音快捷键');
  let closed = false, timer, child;
  const close = () => { closed = true; clearTimeout(timer); child?.kill(); };
  const done = () => { if (!closed) { close(); released(); } };
  const fail = error => { if (!closed) { close(); failed(error); } };
  if (platform === 'darwin') {
    const poll = async () => {
      try { const result = await macFocus.request('keyState', { shortcut }); if (closed) return; if (!result.down) done(); else timer = setTimeout(poll, 25); }
      catch (error) { fail(error); }
    }; void poll();
  } else if (platform === 'win32') {
    const moduleFile = fileURLToPath(import.meta.url);
    const root = moduleFile.split(path.sep).includes('app.asar') && process.resourcesPath ? process.resourcesPath : path.resolve(path.dirname(moduleFile), '..');
    child = spawnProcess(path.join(root, 'media-tools', 'beanpod-key-release.exe'), [shortcut], { windowsHide:true, stdio:['ignore','pipe','pipe'] });
    let output = ''; child.stdout.on('data', bytes => { output += bytes; if (output.includes('released')) done(); }); child.stderr.on('data',()=>{});
    child.on('error',fail); child.on('close',()=>{ if (!closed) fail(new Error('按键松开检测不可用')); });
  } else queueMicrotask(() => fail(new Error('此系统不支持按住说话')));
  return close;
}
// One activation owns its release even when foreground-window lookup is still pending.
export class HoldActivation {
  constructor({ start, stop, fail, watch }) { Object.assign(this,{start,stop,fail,watch}); }
  press() {
    if (this.active) return;
    const activation = { released:false, started:false }; this.active=activation;
    const release = () => { activation.released=true; if (activation.started && this.active===activation) { this.active=null; this.stop(); } };
    activation.close=this.watch(release,error=>{ if(this.active===activation){this.cancel();this.fail(error);} });
    Promise.resolve().then(()=>this.start()).then(()=>{ if(this.active!==activation)return; activation.started=true; if(activation.released)release(); }).catch(error=>{if(this.active===activation){this.cancel();this.fail(error);}});
  }
  cancel() { this.active?.close?.(); this.active=null; }
}
