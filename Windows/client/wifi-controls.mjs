export function installWiFiControls({ parent, api, status, refresh = async () => {} }) {
  const section = document.createElement('section'); section.className = 'wifi-controls';
  section.innerHTML = '<h3>密盒 Wi-Fi 快传</h3><p>先连接密盒蓝牙并结束录音。Windows 会临时切换到密盒热点，下载后恢复原来的 Wi-Fi；其他系统请按照提示手动切换网络。</p><button type="button">打开密盒热点</button><button type="button" disabled>已连热点，开始快传</button><button type="button" disabled>取消快传</button><p role="status"></p>';
  parent.append(section);
  let automatic = false;
  const [prepare, download, cancel] = section.querySelectorAll('button'), label = section.querySelector('[role=status]');
  prepare.onclick = async () => {
    prepare.disabled = true;
    try { const result = await api.prepareDeviceWiFi(); automatic = result.automatic; if (automatic) { label.textContent = '已连接密盒热点，正在快传…'; download.disabled = cancel.disabled = false; download.click(); return; } label.textContent = `热点：${result.ssid}　密码：${result.password}。请在系统 Wi-Fi 设置连接此热点。`; download.disabled = cancel.disabled = false; }
    catch (error) { status(error.message); label.textContent = error.message; prepare.disabled = false; }
  };
  download.onclick = async () => {
    download.disabled = true; label.textContent = '正在快传…';
    try { const items = await api.downloadDeviceWiFi(); label.textContent = `已导入 ${items.length} 条录音。` + (automatic ? '已恢复原来的 Wi-Fi。' : '请在系统 Wi-Fi 设置恢复原来的网络。'); await refresh(); }
    catch (error) { status(error.message); label.textContent = '快传失败：' + error.message + '。请恢复原来的 Wi-Fi，可重新连接蓝牙下载。'; }
    finally { prepare.disabled = false; cancel.disabled = true; }
  };
  cancel.onclick = async () => { await api.cancelDeviceWiFi(); prepare.disabled = false; download.disabled = cancel.disabled = true; label.textContent = automatic ? '已取消，已恢复原来的 Wi-Fi。' : '已取消，请恢复原来的 Wi-Fi。'; };
}
