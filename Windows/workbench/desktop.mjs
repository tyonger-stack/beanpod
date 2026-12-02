import { HoldActivation, watchKeyRelease } from './key-release.mjs';
import { MacFocus } from './mac-focus.mjs';
import { translateUI } from '../client/i18n-core.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
const exec = promisify(execFile);
const nativeType = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class BeanpodFocus { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra); }';`;
async function windowsScript(script) {
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(nativeType + script, 'utf16le').toString('base64')], { timeout: 10000, windowsHide: true, maxBuffer: 10000 });
  return stdout.trim();
}
export async function foregroundWindow() {
  return process.platform === 'win32' ? windowsScript('[BeanpodFocus]::GetForegroundWindow().ToInt64()') : null;
}
export async function pasteIntoWindow(target, text) {
  if (process.platform !== 'win32' || !/^\d+$/.test(String(target))) return false;
  const encodedText = Buffer.from(text, 'utf8').toString('base64');
  const result = await windowsScript(`Add-Type -AssemblyName System.Windows.Forms; $expected = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedText}')); if ([Windows.Forms.Clipboard]::GetText() -cne $expected) { Write-Output 'changed'; exit }; if ([BeanpodFocus]::GetForegroundWindow().ToInt64() -ne ${target}) { Write-Output 'changed'; exit }; [BeanpodFocus]::keybd_event(17,0,0,[UIntPtr]::Zero); [BeanpodFocus]::keybd_event(86,0,0,[UIntPtr]::Zero); [BeanpodFocus]::keybd_event(86,0,2,[UIntPtr]::Zero); [BeanpodFocus]::keybd_event(17,0,2,[UIntPtr]::Zero); Write-Output 'pasted'`);
  return result === 'pasted';
}
export class DictationSession {
  constructor({ clipboard, foreground = foregroundWindow, paste = pasteIntoWindow, delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)) }) { this.clipboard = clipboard; this.foreground = foreground; this.paste = paste; this.delay = delay; this.active = null; }
  async begin({ trial = false } = {}) {
    if (this.active) throw new Error('语音输入已开始');
    const token = randomUUID(), active = { token };
    this.active = active;
    try {
      const target = trial ? null : await this.foreground();
      if (this.active !== active) throw new Error('语音输入已取消');
      Object.assign(active, { target, text: trial ? '' : this.clipboard.readText(), formats: trial ? '' : this.clipboard.availableFormats().join('|'), created: Date.now() });
    } catch (error) { if (this.active === active) this.active = null; throw error; }
    return token;
  }
  cancel() { this.active = null; }
  async finish(token, text, autoPaste) {
    const active = this.active; this.active = null;
    if (!active || active.token !== token || Date.now() - active.created > 300000) throw new Error('语音输入已失效');
    if (typeof text !== 'string' || text.length > 200000) throw new Error('语音输入没有返回有效文字');
    if (!text.trim()) return { text: '', pasted: false, copied: false, reason: '没有需要输入的内容。' };
    if (this.clipboard.readText() !== active.text || this.clipboard.availableFormats().join('|') !== active.formats) return { text, pasted: false, copied: false, reason: '剪贴板已被你修改，识别文字保留在密盒助手中。' };
    if (!autoPaste || !active.target) { this.clipboard.writeText(text); return { text, pasted: false, copied: true, reason: '文字已复制，请在目标位置粘贴。' }; }
    if (await this.foreground() !== active.target) return { text, pasted: false, copied: false, reason: '当前窗口已改变，未粘贴。识别文字保留在密盒助手中。' };
    if (active.formats.split('|').some(format => format && !['text/plain', 'text/html', 'text/rtf'].includes(format))) return { text, pasted: false, copied: false, reason: '剪贴板包含非文字内容，未覆盖。' };
    if (this.clipboard.readText() !== active.text || this.clipboard.availableFormats().join('|') !== active.formats) return { text, pasted: false, copied: false, reason: '剪贴板已改变，未粘贴。' };
    const html = this.clipboard.readHTML?.(), rtf = this.clipboard.readRTF?.();
    this.clipboard.writeText(text);
    let pasted = false;
    try { pasted = await this.paste(active.target, text); }
    catch { pasted = false; }
    finally {
      await this.delay(350);
      if (this.clipboard.readText() === text && this.clipboard.availableFormats().every(format => format === 'text/plain')) this.clipboard.write({ text: active.text, ...(html ? { html } : {}), ...(rtf ? { rtf } : {}) });
    }
    return { text, pasted, copied: false, reason: pasted ? '文字已输入，剪贴板已恢复。' : '目标窗口已改变，未粘贴。' };
  }
}
export async function dispatchDictationGesture(contents, token, active) {
  if (!active || active.token !== token || active.gestureUsed || !/^[0-9a-f-]{36}$/i.test(token) || contents?.mainFrame?.url !== 'beanpod://app/index.html') throw new Error('语音输入手势已失效');
  active.gestureUsed = true;
  await contents.executeJavaScript(`window.dispatchEvent(new CustomEvent('beanpod-dictation-gesture', {detail:${JSON.stringify(token)}})); void 0;`, true);
  return true;
}
export async function registerDesktop({ handle, library, app, preferences, mainWindow, openWorkbench, notch=()=>undefined, cancelDictationCorrection=()=>{} }) {
  const { clipboard, globalShortcut, Tray, Menu, nativeImage, Notification } = await import('electron');
  const text = value => translateUI(value, preferences().language, app.getLocale());
  const macFocus = process.platform === 'darwin' ? new MacFocus({ directory: path.join(app.getPath('userData'), 'native') }) : null;
  const session = new DictationSession({ clipboard, ...(macFocus ? { foreground: () => macFocus.foreground(), paste: (target, value) => macFocus.paste(target, value) } : {}) });
  let stage = 'idle', token, shortcutRegistered = false, disposed = false, trial = false, trialTimer, shortcutError = '', accelerator, generation = 0;
  const emit = phase => { const target = mainWindow(); if (target && !target.isDestroyed()) target.webContents.send('workbench:shortcut', { type: 'dictation', phase, token, trial, error: shortcutError }); };
  function cancel() { generation++; clearTimeout(trialTimer); hold.cancel(); session.cancel(); cancelDictationCorrection(); stage = 'idle'; emit('cancel'); }
  function stop() { if (stage === 'recording') { if (session.active) session.active.duration = Math.max(0, (Date.now() - session.active.created) / 1000); stage = 'processing'; clearTimeout(trialTimer); emit('stop'); } }
  function fail(error) { shortcutError = error.message; cancel(); emit('error'); }
  async function start(isTrial = false) {
    if (!isTrial && !preferences().dictationEnabled) throw new Error('请先在设置中启用语音输入');
    if (stage !== 'idle') return;
    const current = ++generation; trial = isTrial; stage = 'starting';
    try { token = await session.begin({ trial: isTrial }); if (disposed || current !== generation) { session.cancel(); return; } stage = 'recording'; shortcutError = ''; emit('start'); if (trial) trialTimer = setTimeout(stop, 5000); }
    catch (error) { if (current === generation) stage = 'idle'; throw error; }
  }
  async function toggle() { if (stage === 'recording') stop(); else if (stage === 'idle') await start(); }
  const hold = new HoldActivation({ start: () => preferences().dictationMode === 'toggle' ? toggle() : start(), stop: () => { if (preferences().dictationMode !== 'toggle') stop(); }, fail,
    watch: (released, failed) => watchKeyRelease(accelerator, { macFocus, released, failed }) });
  function refreshShortcut() {
    const enabled = preferences().dictationEnabled === true;
    const configured = preferences().dictationShortcut || 'F8';
    if (menuLanguage !== preferences().language || menuEnabled !== enabled || panelVisible !== (preferences().notchPanel!==false)) refreshMenu();
    if (shortcutRegistered && (!enabled || accelerator !== configured)) { globalShortcut.unregister(accelerator); shortcutRegistered = false; if (!trial) cancel(); }
    accelerator = configured;
    if (enabled && !shortcutRegistered) {
      shortcutRegistered = globalShortcut.register(accelerator, () => {
        if (stage === 'idle' || (preferences().dictationMode === 'toggle' && stage === 'recording')) hold.press();
      });
      shortcutError = shortcutRegistered ? '' : '快捷键已被占用，请选择其他按键';
    }
  }
  const tray = new Tray(nativeImage.createFromPath(path.join(app.getAppPath(), process.platform === 'darwin' ? 'client/assets/AppIcon.png' : 'client/assets/Beanpod.ico')).resize({ width: 18, height: 18 }));
  tray.setToolTip('密盒助手');
  const show = () => openWorkbench();
  let recordingPhase = 'idle', menuLanguage, menuEnabled, panelVisible;
  const recordingCommand = action => openWorkbench({ type: 'recordingControl', action });
  const refreshMenu = () => { menuLanguage = preferences().language; menuEnabled = preferences().dictationEnabled === true; panelVisible=preferences().notchPanel!==false; tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开密盒助手', click: show },
    { label:panelVisible?'隐藏刘海快捷面板':'显示刘海快捷面板',click:async()=>{await notch()?.setVisible(!panelVisible);refreshMenu();} },
    { label: recordingPhase === 'idle' ? '开始录音' : '回到录音舞台', click: () => recordingCommand('start') },
    { label: recordingPhase === 'paused' ? '继续录音' : '暂停录音', enabled: ['recording', 'paused'].includes(recordingPhase), click: () => recordingCommand('pause') },
    { label: '标记重点', enabled: recordingPhase === 'recording', click: () => recordingCommand('mark') },
    { label: '结束录音', enabled: ['recording', 'paused'].includes(recordingPhase), click: () => recordingCommand('stop') },
    { label: '收起为快捷录音条', enabled: ['recording', 'paused'].includes(recordingPhase), click: () => recordingCommand('compact') },
    { type: 'separator' }, { label: preferences().dictationEnabled ? '开始 / 结束语音输入' : '语音输入（请在设置中启用）', click: () => toggle().catch(() => show()) },
    { type: 'separator' }, { label: '退出', click: () => app.quit() }
  ].map(item => item.label ? { ...item, label: text(item.label) } : item))); };
  refreshMenu();
  handle('workbench:recordingStatus', phase => {
    if (!['idle', 'recording', 'paused', 'saving'].includes(phase)) throw new Error('Invalid recording status');
    if (phase === recordingPhase) return true;
    const previous = recordingPhase; recordingPhase = phase; refreshMenu();
    if (preferences().recordingNotifications !== false && Notification.isSupported()) {
      const message = previous === 'idle' && phase === 'recording' ? '录音已开始' : phase === 'idle' && previous !== 'idle' ? '录音已结束' : null;
      if (message) new Notification({ title: text('密盒助手'), body: text(message) }).show();
    }
    return true;
  });
  tray.on('double-click', show);
  handle('workbench:dictation', async (action, requestToken) => {
    if (action === 'gesture') {
      if (!['recording','processing'].includes(stage) || requestToken !== token) throw new Error('语音输入手势已失效');
      return dispatchDictationGesture(mainWindow()?.webContents, requestToken, session.active);
    }
    if (action === 'cancel') { cancel(); return true; }
    if (action === 'trial') { if (stage !== 'idle') throw new Error('语音输入正在进行'); await start(true); return true; }
    if (action === 'status') { refreshShortcut(); return { enabled: preferences().dictationEnabled, shortcutRegistered, shortcut: accelerator, stage, mode: preferences().dictationMode || 'hold', error: shortcutError, trial }; }
    if (action !== 'toggle') throw new Error('Invalid dictation action');
    await toggle(); return true;
  });
  handle('workbench:dictationText', async (requestToken, text, bytes, metadata = {}) => {
    if (!trial && !preferences().dictationEnabled) throw new Error('语音输入已关闭');
    if (stage !== 'processing' || requestToken !== token) throw new Error('语音输入已失效');
    try {
      if (trial) { session.cancel(); if (typeof text !== 'string' || text.length > 200000) throw new Error('语音输入没有返回有效文字'); return { text, trial: true, pasted: false, copied: false, reason: '试说完成，未保存或输入文字。' }; }
      const target = session.active?.target;
      const duration = Math.max(0, Math.min(300, session.active?.duration || 0));
      const result = await session.finish(requestToken, text, preferences().dictationPaste === true);
      if (preferences().dictationHistory === true) {
        let record;
        const historyText = text || (typeof metadata.rawText === 'string' && metadata.rawText.length <= 200000 ? metadata.rawText : '');
        const details = { title: historyText.slice(0,30), origin: '语音输入', duration, transcript: text, rawTranscript: typeof metadata.rawText === 'string' && metadata.rawText.length <= 200000 ? metadata.rawText : text, ...(result.pasted && target ? { typedInto: String(target) } : {}) };
        if (preferences().dictationRetentionDays !== 0 && bytes instanceof Uint8Array && bytes.byteLength > 44 && bytes.byteLength < 8 * 1024 * 1024 && Buffer.from(bytes.subarray(0, 4)).toString() === 'RIFF') {
          const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-dictation-'));
          try { const file = path.join(dir, 'dictation.wav'); await writeFile(file, bytes); record = await library.importAudio(file, details); }
          finally { await rm(dir, { recursive: true, force: true }); }
        } else record = await library.importNote(text, details);
        result.recordID = record.id;
      }
      return result;
    } finally { stage = 'idle'; trial = false; }
  });
  handle('workbench:dictationHistory', async () => (await library.list()).filter(item => item.origin === '语音输入'));
  async function retain() {
    if (preferences().dictationHistory !== true) return;
    const days = preferences().dictationRetentionDays;
    if (![0, 7, 30, 90].includes(days)) return;
    const cutoff = Date.now() - days * 86400000;
    for (const record of await library.list()) {
      if (record.origin !== '语音输入' || record.textOnly || Date.UTC(2001, 0, 1) + (record.date || 0) * 1000 > cutoff) continue;
      let audio; try { audio = await library.audioPath(record.id); } catch { continue; }
      await rm(audio, { force: true });
      await library.mutate(records => { const current = records.find(item => item.id === record.id); if (current?.origin === '语音输入') { current.textOnly = true; current.size = 0; } });
    }
  }
  const timer = setInterval(refreshShortcut, 2000); timer.unref(); refreshShortcut();
  const retention = setInterval(() => retain().catch(() => {}), 86400000); retention.unref(); void retain().catch(() => {});
  return () => { disposed = true; clearInterval(timer); clearInterval(retention); if (shortcutRegistered) globalShortcut.unregister(accelerator); cancel(); macFocus?.close(); tray.destroy(); };
}
