import {installRemoteNavigation} from './remote-navigation.mjs';
import {XiaomiBackButton} from './xiaomi-back.mjs';
import { XiaomiBluetoothClient } from './xiaomi/session.mjs';
export function installXiaomiControls({ parent, recording, status }) {
  const navigation=installRemoteNavigation();
  const backButton=new XiaomiBackButton({onBack:()=>navigation.back()});
  const section = document.createElement('section'); section.className = 'xiaomi-controls';
  section.innerHTML = '<h3>小米蓝牙语音遥控器</h3><p>支持 RC001 / RC003。请先在系统蓝牙设置配对。按住语音键录音，松开暂停；按 Enter 或舞台中的结束保存。</p><button type="button">连接遥控器</button><button type="button" disabled>断开遥控器</button><button type="button" data-restore>重新连接已配对</button><button type="button" data-back>设置遥控器返回键</button><span role="status">未连接</span>';
  parent.append(section);
  const [connect, disconnect] = section.querySelectorAll('button'), label = section.querySelector('[role=status]');
  const client = new XiaomiBluetoothClient({
    onReady(name) { label.textContent = name + ' · 已连接'; connect.disabled = true; disconnect.disabled = false; },
    onStart(name) { recording.remoteStart(name, () => client.stop()); },
    onSamples(samples) { recording.remoteSamples(samples); },
    onEnd() { recording.remoteEnd(); },
    onDisconnect() { recording.remoteFinish(); void backButton.close(); label.textContent = '已断开'; connect.disabled = false; disconnect.disabled = true; },
    onError(error) { status(error.message); label.textContent = error.message; connect.disabled = false; }
  });
  connect.onclick = () => {
    connect.disabled = true; disconnect.disabled = false; label.textContent = '请选择遥控器…';
    void client.connect().catch(error => { label.textContent = error.message; status(error.message); connect.disabled = false; });
  };
  disconnect.onclick = () => { client.disconnect({forget:true});void backButton.close(); recording.remoteFinish(); connect.disabled = false; disconnect.disabled = true; label.textContent = '已断开'; };
  section.querySelector('[data-restore]').onclick=()=>{void client.restore().then(found=>{if(!found)label.textContent='未找到已授权遥控器，请点连接遥控器重新选择。';}).catch(error=>{label.textContent=error.message;});};
  section.querySelector('[data-back]').onclick=()=>{void backButton.connect().then(()=>{label.textContent='返回键已连接；仅在本窗口生效。';}).catch(error=>{label.textContent=error.message;});};
  void client.restore().catch(()=>{});
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || document.querySelector('dialog[open]') || event.key !== 'Enter' || event.repeat || event.isComposing || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || event.target.isContentEditable) return;
    if (recording.remoteFinish()) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  window.addEventListener('unload', () => { client.disconnect();void backButton.close();navigation.dispose(); });
  return client;
}
