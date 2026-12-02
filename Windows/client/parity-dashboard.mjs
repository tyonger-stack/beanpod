const ui = window.beanpodUI;
const $ = id => document.getElementById(id);
const node = (tag, text, className) => {
  const value = document.createElement(tag);
  if (text !== undefined) value.textContent = text;
  if (className) value.className = className;
  return value;
};
const stylesheet = node('link');
stylesheet.rel = 'stylesheet';
stylesheet.href = 'parity-dashboard.css';
document.head.append(stylesheet);
function button(label, action, id) {
  const control = node('button', label);
  control.type = 'button';
  if (id) control.id = id;
  control.onclick = async () => {
    control.disabled = true;
    try { await action(); }
    catch (error) { ui.status(error.message); }
    finally { control.disabled = false; }
  };
  return control;
}
const dashboard = node('section', undefined, 'parity-dashboard');
dashboard.id = 'dashboard-actions';
dashboard.setAttribute('aria-label', '接下来');
const downloads = node('section', undefined, 'dashboard-card');
const downloadBody = node('div');
downloadBody.id = 'dashboard-downloads';
downloads.append(node('h2', '设备录音'), downloadBody);
const processing = node('section', undefined, 'dashboard-card');
const queue = node('div');
queue.id = 'dashboard-processing';
queue.setAttribute('aria-live', 'polite');
processing.append(node('h2', '处理队列'), queue);
dashboard.append(downloads, processing);
$('overview').querySelector('.overview-hero').after(dashboard);
$('overview-queue').hidden = true;
$('overview-queue').previousElementSibling.hidden = true;
let device = { connected: false, busy: false, files: [], activeFileID: 0 };
let processingState = { active: null, pending: [], failed: [] };
function row(title, description, controls = [], rawTitle = false) {
  const item = node('div', undefined, 'dashboard-action-row');
  const copy = node('div');
  const heading = node('strong', title);
  if (rawTitle) heading.dataset.noI18n = '';
  copy.append(heading, node('p', description));
  const actions = node('div', undefined, 'dashboard-action-buttons');
  actions.append(...controls);
  item.append(copy, actions);
  return item;
}
function drawDownloads() {
  downloadBody.replaceChildren();
  if (!device.connected) {
    downloadBody.append(row('连接密盒，查看待下载录音', '下载完成后，录音保存在本机资料库。', [button('连接设备', () => $('show-device').click())]));
    return;
  }
  const pending = device.files.filter(file => !file.downloaded);
  const downloadable = pending.filter(file => file.id !== device.activeFileID).length;
  const sync = button('同步未下载录音', () => $('device-sync').click(), 'dashboard-sync');
  sync.disabled = device.busy;
  const refresh = button('刷新设备文件', () => $('device-list').click());
  refresh.disabled = device.busy;
  downloadBody.append(row(!device.filesLoaded ? '请刷新设备录音列表' : downloadable ? `${downloadable} 条待下载录音` : '没有待下载录音', device.busy ? '设备正在操作，请稍候。' : '已下载的本机副本会保留。', [sync, refresh]));
  for (const file of pending) {
    const active = file.id === device.activeFileID;
    const download = button('下载并导入', () => {
      const target = [...$('device-files').querySelectorAll('button')].find(control => Number(control.dataset.id) === file.id && control.dataset.action === 'download');
      if (!target || target.disabled) throw new Error('设备状态已变化，请刷新设备文件。');
      target.click();
    });
    download.disabled = device.busy || active;
    downloadBody.append(row(file.startDate ? new Date(file.startDate).toLocaleString() : `设备录音 ${file.id}`, active ? '正在录制，结束后可以下载。' : `${Math.round(file.duration || 0)} 秒`, [download]));
  }
}
const phaseNames = { transcribe: '正在转写', analyze: '正在整理', queued: '等待处理', preparing: '正在准备' };
const span = seconds => seconds < 60 ? `${Math.floor(seconds)} 秒` : `${Math.floor(seconds / 60)} 分 ${Math.floor(seconds % 60)} 秒`;
function activeDescription(active) {
  const elapsed = Number.isFinite(active.startedAt) ? ` · 已用 ${span(Math.max(0, Date.now() - active.startedAt) / 1000)}` : '';
  const eta = Number.isFinite(active.remainingSeconds) ? ` · 预计剩余 ${span(active.remainingSeconds)}` : ' · 暂无可靠剩余时间估计';
  return (phaseNames[active.phase] || '正在处理') + elapsed + eta;
}
function drawProcessing() {
  const service = window.beanpodProcessing;
  if (service?.snapshot) processingState = service.snapshot();
  const { active, pending = [], failed = [] } = processingState;
  const queuedIds = pending.map(item => typeof item === 'number' ? item : item.id);
  const busyIds = new Set([active?.id, ...queuedIds, ...failed.map(item => item.id)]);
  const title = id => ui.state.items.find(item => item.id === id)?.title || `录音 ${id}`;
  const open = id => button('打开记录', () => ui.select(id));
  queue.replaceChildren();
  if (active) {
    const current = row(title(active.id), activeDescription(active), [open(active.id)], true);
    current.querySelector('p').id = 'dashboard-processing-elapsed';
    queue.append(current);
  }
  for (const id of queuedIds) queue.append(row(title(id), '已加入队列，等待前面的任务完成。', [open(id)], true));
  for (const failure of failed) {
    const retry = button('重试处理', () => service.retry(failure.id));
    retry.disabled = !service?.retry;
    queue.append(row(title(failure.id), failure.message || '处理未完成。', [retry, open(failure.id)], true));
  }
  const available = ui.state.items.filter(item => !busyIds.has(item.id) && !item.summary && (!item.textOnly || item.transcript?.trim()));
  if (!active && !pending.length && !failed.length) queue.append(node('p', '当前没有正在执行的任务。', 'dashboard-idle'));
  if (available.length) {
    queue.append(node('h3', `待整理 ${available.length} 条`));
    const all = button('全部处理', async () => {
      for (const record of available) await service.enqueue(record.id);
    }, 'dashboard-process-all');
    all.disabled = !service?.enqueue;
    queue.append(all);
    for (const record of available) {
      const start = button('开始处理', () => service.enqueue(record.id));
      start.disabled = !service?.enqueue;
      queue.append(row(record.title || '未命名', record.transcript?.trim() ? '已有文字稿，可以整理纪要。' : '尚无文字稿，可以转写并整理。', [start, open(record.id)], true));
    }
  }
}
async function diagnostics() {
  const dialog = node('dialog', undefined, 'dashboard-diagnostics');
  dialog.id = 'dashboard-diagnostics';
  dialog.setAttribute('aria-label', '录音与使用检查');
  const result = node('p', '正在检查…');
  result.id = 'dashboard-diagnostics-result';
  result.setAttribute('role', 'status');
  dialog.append(node('h2', '录音与使用检查'), result);
  const check = async () => {
    let permission = '当前系统不提供权限查询，请点击测试麦克风。';
    try {
      const status = await navigator.permissions.query({ name: 'microphone' });
      permission = { granted: '已允许', denied: '未允许，请在系统隐私设置中启用麦克风访问。', prompt: '首次测试或录音时请求授权。' }[status.state];
    } catch {}
    const devices = await navigator.mediaDevices.enumerateDevices();
    result.textContent = `麦克风权限：${permission} 检测到 ${devices.filter(item => item.kind === 'audioinput').length} 个音频输入。`;
  };
  dialog.append(button('重新检查', check), button('测试麦克风', async () => {
    result.textContent = '正在打开麦克风…';
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      result.textContent = '麦克风已成功打开，测试结束。未保存录音。';
    } catch (error) { result.textContent = `麦克风未能打开：${error.message}。请检查系统隐私设置和输入设备。`; }
    finally { stream?.getTracks().forEach(track => track.stop()); }
  }, 'dashboard-test-microphone'));
  dialog.append(node('p', '录音时可用 Ctrl / Command + R 暂停或继续。系统声音需要选择“电脑里的声音”，并按系统提示授权。蓝牙设备请在连接页面选择。'));
  dialog.append(button('模型设置', () => ui.api.openSettings('models')), button('连接设备', () => { dialog.close(); $('show-device').click(); }), button('关闭', () => dialog.close()));
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  try { await check(); } catch (error) { result.textContent = `检查未完成：${error.message}`; }
}
const help = button('录音与使用检查', diagnostics, 'dashboard-help');
document.querySelector('.sidebar-bottom').prepend(help);
document.addEventListener('beanpod-library-changed', () => { drawProcessing(); drawDownloads(); });
document.addEventListener('beanpod-device-changed', event => { device = event.detail; drawDownloads(); });
document.addEventListener('beanpod-processing-state', event => { processingState = event.detail; drawProcessing(); });
drawDownloads();
drawProcessing();
const timer = setInterval(() => {
  const elapsed = $('dashboard-processing-elapsed');
  if (elapsed && processingState.active && !$('overview').hidden) elapsed.textContent = activeDescription(processingState.active);
}, 1000);
window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
