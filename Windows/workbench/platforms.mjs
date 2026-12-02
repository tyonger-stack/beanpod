export const platformPages = {
  bilibili: { name: '哔哩哔哩', home: 'https://www.bilibili.com/', hosts: ['bilibili.com', 'b23.tv'] },
  youtube: { name: 'YouTube', home: 'https://www.youtube.com/', hosts: ['youtube.com', 'youtu.be'], loginHosts: ['accounts.google.com'] },
  douyin: { name: '抖音', home: 'https://www.douyin.com/', hosts: ['douyin.com'] },
  red: { name: '小红书', home: 'https://www.xiaohongshu.com/', hosts: ['xiaohongshu.com', 'xhslink.com'] },
  channels: { name: '视频号', home: 'https://channels.weixin.qq.com/', hosts: ['weixin.qq.com', 'yuanbao.tencent.com'] },
  podcast: { name: '播客', home: null, hosts: null },
};

export function mediaURL(value, base) {
  try {
    if (typeof value !== 'string' || !value.trim()) return null;
    const url = new URL(value, base);
    if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 8192) return null;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.includes(':') || /^\d+(?:\.\d+){3}$/.test(host)) return null;
    return url.href;
  } catch { return null; }
}

export function platformURL(key, value, navigation = false) {
  const href = mediaURL(value);
  if (!href || !platformPages[key]) return null;
  const hosts = platformPages[key].hosts && [...platformPages[key].hosts, ...(navigation ? platformPages[key].loginHosts || [] : [])];
  const host = new URL(href).hostname;
  return !hosts || hosts.some(h => host === h || host.endsWith('.' + h)) ? href : null;
}

// This function is serialized into the sandboxed page and reads only ordinary DOM metadata.
export function pageMediaSnapshot() {
  const title = document.querySelector('meta[property="og:title"]')?.content || document.title || '';
  const candidates = [];
  const add = (url, name, type) => {
    if (typeof url === 'string' && candidates.length < 64) candidates.push({ url, title: String(name || title).slice(0, 500), type: String(type || '') });
  };
  for (const el of document.querySelectorAll('video,audio')) {
    add(el.currentSrc || el.getAttribute('src'), el.getAttribute('title') || el.getAttribute('aria-label'), el.tagName.toLowerCase());
    for (const source of el.querySelectorAll('source[src]')) add(source.getAttribute('src'), '', source.type);
  }
  for (const el of document.querySelectorAll('meta[property="og:video"],meta[property="og:video:url"],meta[property="og:video:secure_url"],meta[property="og:audio"],meta[property="og:audio:url"]')) add(el.content, '', el.getAttribute('property'));
  for (const el of document.querySelectorAll('enclosure[url],link[rel="enclosure"][href]')) add(el.getAttribute('url') || el.getAttribute('href'), el.closest('item,entry')?.querySelector('title')?.textContent, el.getAttribute('type'));
  let budget = 500;
  const visit = (value, inheritedTitle) => {
    if (!value || typeof value !== 'object' || --budget < 0) return;
    if (!Array.isArray(value) && /AudioObject|VideoObject|PodcastEpisode/.test(String(value['@type']))) add(value.contentUrl, value.name || inheritedTitle, value.encodingFormat || value['@type']);
    for (const child of Object.values(value)) if (child && typeof child === 'object') visit(child, value.name || inheritedTitle);
  };
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    if (script.textContent.length > 1024 * 1024) continue;
    try { visit(JSON.parse(script.textContent)); } catch {}
  }
  return { page: location.href, title, candidates };
}

export function normalizeMedia(snapshot) {
  if (!snapshot || !mediaURL(snapshot.page)) return [];
  const seen = new Set();
  return (Array.isArray(snapshot.candidates) ? snapshot.candidates : []).slice(0, 64).flatMap(candidate => {
    const url = mediaURL(candidate.url, snapshot.page);
    if (!url || seen.has(url) || /\.(m3u8|mpd)$/i.test(new URL(url).pathname)) return [];
    seen.add(url);
    const ext = new URL(url).pathname.match(/\.(mp4|m4a|mp3|aac|ogg|opus|wav|webm|flac|mov)$/i)?.[1]?.toLowerCase() || (/audio|AudioObject|PodcastEpisode/.test(candidate.type) ? 'm4a' : 'mp4');
    return [{ url, title: String(candidate.title || snapshot.title || '').slice(0, 500), headers: { Referer: new URL(snapshot.page).origin + '/' }, ext }];
  });
}

export function createPlatformResolver(key, partition, options = {}) {
  if (!platformPages[key]) throw new Error('未知媒体平台。');
  return async function resolve(value) {
    if (options.consent !== true) throw new Error('请先同意使用此平台的登录窗口。');
    const href = platformURL(key, value);
    if (!href) throw new Error('链接不属于所选平台。');
    const { BrowserWindow, Menu, dialog: electronDialog, session } = options.electron || await import('electron');
    const dialog = options.dialog || electronDialog;
    const t = options.translate || (text => text);
    const ses = typeof partition === 'string' ? session.fromPartition(partition) : partition;
    if (!ses) throw new Error('需要独立的平台会话。');
    const win = new BrowserWindow({ parent: options.parent, width: 1000, height: 760, title: t(platformPages[key].name) + ' · ' + t('右键选择「导入当前网页中的媒体」'), webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    let finish, busy = false, settled = false, timer;
    const result = new Promise(resolve => { finish = data => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(data);
      if (!win.isDestroyed()) win.close();
    }; });
    const inspect = async () => {
      if (busy || settled) return;
      busy = true;
      try {
        if (!platformURL(key, win.webContents.getURL())) return;
        const snapshot = await win.webContents.executeJavaScript('(' + pageMediaSnapshot.toString() + ')()');
        const choices = normalizeMedia(snapshot);
        if (!choices.length) {
          await dialog.showMessageBox(win, { type: 'info', message: '当前网页没有可直接导入的媒体。', detail: '请打开并播放具体作品，再右键选择导入。网页仅提供流媒体或加密播放时，请使用服务提供的下载文件。', buttons: ['继续浏览'] });
          return;
        }
        const choice = await dialog.showMessageBox(win, { type: 'question', message: '选择要导入的媒体', detail: '只导入你选择的这一项。登录信息保留在当前平台会话内。', buttons: ['取消', ...choices.slice(0, 12).map((item, i) => (i + 1) + '. ' + (item.title || '媒体') + ' (' + item.ext + ')')], defaultId: 0, cancelId: 0 });
        if (!settled && choice.response > 0 && choice.response <= Math.min(12, choices.length)) finish(choices[choice.response - 1]);
      } catch (error) {
        if (!settled && !win.isDestroyed()) await dialog.showMessageBox(win, { type: 'error', message: '无法读取当前媒体。', detail: String(error.message || error), buttons: ['继续浏览'] }).catch(() => {});
      } finally { busy = false; }
    };
    win.webContents.on('page-title-updated', event => event.preventDefault());
    win.webContents.on('context-menu', () => {
      const template = [{ label: t('导入当前网页中的媒体'), click: () => void inspect() }];
      if (key === 'channels') template.push({ label: t('打开腾讯元宝（需自行粘贴分享链接）'), click: () => void win.loadURL('https://yuanbao.tencent.com/').catch(() => {}) });
      template.push({ label: t('取消导入'), click: () => finish(null) });
      Menu.buildFromTemplate(template).popup({ window: win });
    });
    win.webContents.on('will-navigate', (event, url) => { if (!platformURL(key, url, true)) event.preventDefault(); });
    win.webContents.on('will-redirect', (event, url) => { if (!platformURL(key, url, true)) event.preventDefault(); });
    win.webContents.setWindowOpenHandler(({ url }) => { if (platformURL(key, url, true)) void win.loadURL(url).catch(() => {}); return { action: 'deny' }; });
    win.on('closed', () => finish(null));
    timer = setTimeout(() => finish(null), options.timeoutMs ?? 10 * 60 * 1000);
    try { await win.loadURL(href); } catch { finish(null); }
    return result;
  };
}
