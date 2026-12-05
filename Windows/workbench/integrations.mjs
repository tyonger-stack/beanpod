import { findTool, runTool } from './tools.mjs';
import { mkdir, mkdtemp, readFile, writeFile, rename, readdir, rm, copyFile, realpath, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';

const tokenValue = value => { if (typeof value !== 'string' || !/^[\w-]{1,200}$/.test(value)) throw new Error('Invalid token'); return value; };
const json = async file => { try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; } };
async function writeJSON(file, value) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  try { await writeFile(tmp, JSON.stringify(value,null,2),{flag:'wx'}); await rename(tmp,file); }
  finally { await rm(tmp,{force:true}); }
}
export async function runLark(args, { cwd, executable = process.env.BEANPOD_LARK_CLI, timeout = 120000, onStderr, raw = false } = {}) {
  const program = executable || await findTool('lark-cli');
  let output;
  try { output = await runTool(program, args, { cwd, timeout, onStderr }); }
  catch (error) { try { const reply = JSON.parse(error.message.slice(error.message.indexOf('{'))); if (reply?.error) return reply; } catch {} throw error; }
  if (raw) return output;
  try { return JSON.parse(output.slice(output.indexOf('{'))); }
  catch { throw new Error('飞书没有返回有效 JSON'); }
}
export function larkVerificationUrl(text) {
  const match = String(text || '').match(/https:\/\/[^\s"'<>]+/);
  if (!match) return null;
  let url;
  try { url = new URL(match[0].replace(/[),.;，。]+$/, '')); } catch { return null; }
  if (url.username || url.password || url.protocol !== 'https:') return null;
  const host = url.hostname;
  if (host !== 'feishu.cn' && host !== 'larksuite.com' && !host.endsWith('.feishu.cn') && !host.endsWith('.larksuite.com')) return null;
  return url.toString();
}
export function larkNeedsLogin(text) {
  return /not logged in|resolvable open_id|logged-in user/.test(String(text || ''));
}
const setupWait = 11 * 60 * 1000;
export async function configureLark({ run = runLark, open }) {
  let pending = '';
  let opened;
  let result;
  try {
    result = await run(['config', 'init', '--new'], {
      timeout: setupWait,
      onStderr: chunk => {
        pending = (pending + chunk).slice(-8000);
        if (opened) return;
        const url = larkVerificationUrl(pending);
        if (url) opened = Promise.resolve(open(url));
      },
    });
  } catch (error) {
    if (/未找到 lark-cli/.test(String(error?.message || ''))) throw new Error('还没有安装飞书命令行工具。');
    throw new Error('配置没有完成，可以再试一次。');
  }
  if (opened) await opened;
  if (!result?.appId) throw new Error('配置没有完成，可以再试一次。');
  return true;
}
export async function loginLark({ run = runLark, open }) {
  let started;
  try { started = await run(['auth', 'login', '--domain', 'minutes', '--no-wait', '--json'], { timeout: 60000 }); }
  catch (error) {
    if (/未找到 lark-cli/.test(String(error?.message || ''))) throw new Error('还没有安装飞书命令行工具。');
    throw new Error('授权没有完成，可以再试一次。');
  }
  const url = larkVerificationUrl(started?.verification_url || '');
  const code = started?.device_code;
  if (!url) throw new Error('没有拿到飞书授权链接。');
  if (typeof code !== 'string' || !/^[\w.-]{8,512}$/.test(code)) throw new Error('没有拿到飞书授权码。');
  await open(url);
  try { await run(['auth', 'login', '--device-code', code], { timeout: setupWait, raw: true }); }
  catch (error) {
    if (/未找到 lark-cli/.test(String(error?.message || ''))) throw new Error('还没有安装飞书命令行工具。');
    throw new Error('授权没有完成，可以再试一次。');
  }
  return true;
}
export function parseMinute(item) {
  if (!item || typeof item.token !== 'string' || !/^[\w-]{1,200}$/.test(item.token)) return null;
  const description = item.meta_data?.description || item.display_info || '';
  const durationText = description.split(/时长[:：]/)[1] || '';
  const number = unit => Number(durationText.match(new RegExp('(\\d+)\\s*' + unit))?.[1] || 0);
  return { token: item.token, title: (item.display_info || '飞书妙记').split('\n')[0].trim(), duration: number('小时') * 3600 + number('分') * 60 + number('秒'), url: item.meta_data?.app_link || '' };
}
export function cleanFeishuTranscript(raw) {
  const out = []; let speaker = '', started = false;
  for (const line of raw.split(/\r?\n/)) {
    const match = line.trim().match(/^(.+?)\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?$/);
    if (match) { speaker = match[1]; started = true; continue; }
    if (!started || !line.trim()) continue;
    out.push((speaker ? speaker + '：' : '') + line.trim()); speaker = '';
  }
  return out.length ? out.join('\n\n') : raw;
}
async function firstFile(dir, extensions) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) { const found = await firstFile(file, extensions); if (found) return found; }
    else if (entry.isFile() && extensions.includes(path.extname(entry.name).toLowerCase())) return file;
  }
  return null;
}
export function larkWindowsAsset(release, arch = process.arch) {
  const suffix = `windows-${arch === 'arm64' ? 'arm64' : 'amd64'}.zip`;
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const asset = assets.find(item => typeof item?.name === 'string' && item.name.startsWith('lark-cli-') && item.name.endsWith(suffix));
  const url = asset?.browser_download_url;
  if (typeof url !== 'string' || !url.startsWith('https://github.com/larksuite/cli/releases/download/')) throw new Error('没有找到适用于这台电脑的安装包。');
  return url;
}
function extractZip(zip, dir) {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xf', zip, '-C', dir], { windowsHide: true });
    child.on('error', () => reject(new Error('下载安装没有完成，可以再试一次。')));
    child.on('close', code => code === 0 ? resolve() : reject(new Error('下载安装没有完成，可以再试一次。')));
  });
}
export async function installLarkCli(toolsDir) {
  const release = await fetch('https://api.github.com/repos/larksuite/cli/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'beanpod' },
    signal: AbortSignal.timeout(30000),
  });
  if (!release.ok) throw new Error('下载安装没有完成，可以再试一次。');
  const url = larkWindowsAsset(await release.json());
  const zipDir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-lark-'));
  try {
    const downloaded = await fetch(url, { signal: AbortSignal.timeout(120000), redirect: 'follow' });
    if (!downloaded.ok) throw new Error('下载安装没有完成，可以再试一次。');
    const zip = path.join(zipDir, 'lark-cli.zip');
    await writeFile(zip, Buffer.from(await downloaded.arrayBuffer()));
    const unpacked = path.join(zipDir, 'unpacked');
    await mkdir(unpacked, { recursive: true });
    await extractZip(zip, unpacked);
    const exe = await firstFile(unpacked, ['.exe']);
    if (!exe || path.basename(exe).toLowerCase() !== 'lark-cli.exe') throw new Error('安装包里没有飞书命令行工具。');
    await mkdir(toolsDir, { recursive: true });
    const target = path.join(toolsDir, 'lark-cli.exe');
    await copyFile(exe, target);
    return target;
  } catch (error) {
    if (error?.message === '没有找到适用于这台电脑的安装包。' || error?.message === '安装包里没有飞书命令行工具。') throw error;
    throw new Error('下载安装没有完成，可以再试一次。');
  } finally { await rm(zipDir, { recursive: true, force: true }); }
}
export class Integrations {
  constructor(library, stateDir, { run = runLark } = {}) { this.library = library; this.stateDir = stateDir; this.run = run; this.queue = Promise.resolve(); this.listed = new Map(); }
  async minutes() {
    try { return await this.listMinutes(); }
    catch (error) {
      const text = String(error?.message || '');
      if (/未找到 lark-cli/.test(text)) throw new Error('还没有安装飞书命令行工具。');
      if (/not configured/.test(text)) throw new Error('飞书命令行工具还没配置。');
      if (larkNeedsLogin(text)) throw new Error('还没授权读取飞书妙记。');
      throw error;
    }
  }
  async listMinutes() {
    const mapping = await json(path.join(this.stateDir, 'feishu.json')) || {};
    let pageToken; const result = [];
    for (let page = 0; page < 4; page++) {
      const args = ['minutes', '+search', '--owner-ids', 'me', '--start', new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10), '--page-size', '30', '--format', 'json'];
      if (pageToken) args.push('--page-token', pageToken);
      const reply = await this.run(args);
      if (reply.error) {
        const type = String(reply.error.type || '');
        const message = String(reply.error.message || '');
        if (type === 'config' || message === 'not configured') throw new Error('飞书命令行工具还没配置。');
        if (type === 'auth' || type === 'authorization' || larkNeedsLogin(message)) throw new Error('还没授权读取飞书妙记。');
        throw new Error(message || '飞书未登录或缺少权限');
      }
      for (const item of reply.data?.items || []) { const minute = parseMinute(item); if (minute) { this.listed.set(minute.token, minute); result.push({ ...minute, imported: mapping[minute.token] || null }); } }
      pageToken = reply.data?.page_token; if (!reply.data?.has_more || !pageToken) break;
    }
    return result;
  }
  async syncMinutes() {
    await mkdir(this.stateDir, { recursive: true });
    const file = path.join(this.stateDir, 'feishu-sync.json');
    const previous = await json(file);
    const items = await this.minutes();
    const seen = new Set(previous?.seen || []);
    const imported = [];
    if (previous) {
      for (const item of items) if (!seen.has(item.token) && !item.imported) imported.push(await this.pullMinute(item.token));
    }
    for (const item of items) seen.add(item.token);
    await writeJSON(file, { seen: [...seen].slice(-10000), checked: Date.now() });
    return imported;
  }
  pullMinute(token) {
    tokenValue(token);
    const work = this.queue.then(async () => {
      await mkdir(this.stateDir, { recursive: true });
      const file = path.join(this.stateDir, 'feishu.json'); const mapping = await json(file) || {};
      if (mapping[token]) return { id: mapping[token], imported: false };
      const previous = (await this.library.list()).find(record => record.feishuToken === token);
      if (previous) { mapping[token] = previous.id; await writeJSON(file, mapping); return { id: previous.id, imported: false }; }
      const minute = this.listed.get(token); if (!minute) throw new Error('请先刷新妙记列表再导入');
      const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-feishu-'));
      try {
        let downloaded;
        try { downloaded = await this.run(['minutes', '+download', '--minute-tokens', token, '--output-dir', '.', '--overwrite', '--format', 'json'], { cwd: dir }); }
        catch (error) { downloaded = { error: { message: error.message } }; }
        let audio = downloaded.error ? null : await firstFile(dir, ['.m4a', '.mp3', '.wav', '.aac', '.ogg', '.webm', '.mp4', '.flac']);
        let record, originalTranscript;
        if (audio) record = await this.library.importAudio(audio, { title: minute.title, duration: minute.duration, origin: '飞书妙记' });
        else {
          const detail = await this.run(['minutes', '+detail', '--minute-tokens', token, '--transcript', '--output-dir', '.', '--overwrite', '--format', 'json'], { cwd: dir });
          const transcript = await firstFile(dir, ['.txt']);
          if (!transcript) throw new Error(detail.error?.message || '飞书没有提供可导入的音频或文字稿');
          originalTranscript = await readFile(transcript, 'utf8');
          if (originalTranscript.length > 2_000_000) throw new Error('飞书文字稿过大');
          const text = cleanFeishuTranscript(originalTranscript).trim();
          if (!text) throw new Error('飞书文字稿为空');
          record = await this.library.importNote(text, { title: minute.title });
        }
        await this.library.mutate(records => { const current = records.find(item => item.id === record.id); if (current) { current.origin = '飞书妙记'; current.feishuToken = token; current.feishuURL = minute.url; if (originalTranscript) current.feishuOriginalTranscript = originalTranscript; } });
        mapping[token] = record.id; await writeJSON(file, mapping);
        return { id: record.id, imported: true, textOnly: !audio };
      } finally { await rm(dir, { recursive: true, force: true }); }
    });
    this.queue = work.catch(() => {}); return work;
  }
  get jobsRoot() { return path.join(this.library.rootDir, 'video-jobs'); }
  async video(id, options = {}) {
    const record = await this.library.get(Number(id));
    const script = options.script || record.rewrites?.[0]?.text || record.transcript;
    if (typeof script !== 'string' || !script.trim() || script.length > 2_000_000) throw new Error('请先准备口播稿');
    if (!['premium', 'restrained', 'variety'].includes(options.style) || !['9:16', '16:9'].includes(options.ratio)) throw new Error('Invalid video style');
    if (typeof options.host !== 'string' || !/^[\w-]{1,200}$/.test(options.host)) throw new Error('请输入 Renoise 主播素材编号');
    const jobID = `${record.id}-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const folder = path.join(this.jobsRoot, jobID); await mkdir(folder, { recursive: true });
    const job = { recording: record.id, title: record.title || '口播视频', style: options.style, ratio: options.ratio, host: options.host, model: options.model === 'grok-video-1.5' ? options.model : 'wan3.0-video', started: Date.now() / 1000 };
    await writeFile(path.join(folder, 'source.md'), script);
    await writeJSON(path.join(folder, 'job.json'), job);
    await writeJSON(path.join(folder, 'brief.json'), { deliverable: 'finished MP4 with full packaging', edit_style: options.style, aspect_ratio: options.ratio, model: job.model, host: { name: options.host, reference: `material:${options.host}`, native_ratio: options.ratio }, language: 'zh', market: 'China', title: job.title });
    await writeFile(path.join(folder, 'TASK.md'), `Job folder (absolute): ${folder}\nEvery relative path below belongs to this folder.\n\n${videoTask}`);
    return { id: jobID, folder, prompt: `这是密盒助手发来的视频任务。工程文件夹：${folder}\n先 cd 到这里，照 TASK.md，使用 Renoise MCP 的 ai-avatar 和 talking-head-editor 制作带包装的口播视频。先规划报价，我确认了再花积分。` };
  }
  async jobs() {
    await mkdir(this.jobsRoot, { recursive: true });
    const jobs = [];
    for (const entry of await readdir(this.jobsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[\w-]+$/.test(entry.name)) continue;
      const folder = path.join(this.jobsRoot, entry.name), job = await json(path.join(folder, 'job.json')); if (!job) continue;
      const result = await json(path.join(folder, 'result.json')), progress = await json(path.join(folder, 'progress.json')), quote = await json(path.join(folder, 'quote.json'));
      let phase = result?.error ? 'failed' : progress ? 'producing' : quote?.error ? 'failed' : quote ? 'quoted' : 'waiting';
      const delivered = await json(path.join(folder, '.delivered.json'));
      if (delivered) phase = 'finished';
      else if (result?.video) {
        const candidate = path.resolve(folder, result.video);
        const inside = path.relative(folder, candidate);
        if (inside.startsWith('..') || path.isAbsolute(inside)) throw new Error('视频结果必须位于工程目录内');
        try {
          const resolved = await realpath(candidate), relative = path.relative(await realpath(folder), resolved);
          if (relative.startsWith('..') || path.isAbsolute(relative) || path.extname(resolved).toLowerCase() !== '.mp4') throw new Error('无效的视频文件路径');
          if (!(await stat(resolved)).size) throw new Error('视频文件为空');
          const filename = `${job.recording}-video-${entry.name}.mp4`;
          await this.library.mutate(async records => {
            const record = records.find(item => item.id === job.recording); if (!record) throw new Error('原录音已不在资料库');
            if ((record.videos || []).some(video => video.job === entry.name)) return;
            const temp=path.join(this.library.rootDir,'.clip-'+randomUUID()+'.tmp');
            try { await copyFile(resolved,temp); await rename(temp,path.join(this.library.rootDir,filename)); }
            finally { await rm(temp,{force:true}); }
            record.videos = [...(record.videos || []), { id: randomUUID(), job: entry.name, file: filename, host: job.host, seconds: Math.round(Number(result.seconds) || 0), credits: Math.round(Number(result.credits_spent) || 0), date: (Date.now() - Date.UTC(2001, 0, 1)) / 1000, style: job.style, ratio: job.ratio, script: result.script || '', summary: result.summary || '', checks: result.checks || '', material: String(result.material || '') }];
          });
          await writeJSON(path.join(folder, '.delivered.json'), { file: filename }); phase = 'finished';
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      jobs.push({ id: entry.name, ...job, phase, quote, progress, result });
    }
    return jobs.sort((a, b) => b.started - a.started);
  }
}

export const videoTask = `# Mi Box Assistant video job
Use Renoise MCP ai-avatar and talking-head-editor to turn source.md into a fully packaged talking-head MP4. Read brief.json for the host, style and aspect ratio. Keep facts from source.md; do not invent facts.
If Renoise needs sign-in, ask the user to connect https://renoise.ai/api/public/mcp in TeleAgent. Never ask for, print or store API keys.
First plan without spending credits. Write quote.json with {"segments":1,"seconds":30,"credits":0,"balance":0,"items":[{"name":"数字人出镜","count":1,"credits":0}],"plan":"剪辑方案","notes":[]} using the actual priced values. Show the quote in chat. Wait for the user's explicit confirmation before creating any paid task. If blocked, write {"error":"中文原因"} to quote.json.
Only after confirmation, generate and edit within the quoted budget plus 10%. Never exceed it. Include captions, keyword text, B-roll and royalty-free music where the plan calls for them. Check speech and frames and render the finished MP4.
At every stage atomically update progress.json {"index":1,"total":6,"step":"生成口播","detail":"当前进度"}. Stages are 生成口播, 检查拼接, 剪辑规划, 包装配乐, 渲染质检, 下载交付.
Download the finished MP4 to out/final.mp4 inside this job folder. Then write result.json {"video":"out/final.mp4","seconds":30,"material":"素材编号","credits_spent":0,"script":"成片口播全文","summary":"包装说明","checks":"质检结果"} with actual results. On failure write result.json {"error":"中文原因","credits_spent":0}. Do not stop silently.
`;

export function registerIntegrations({ handle, library, app, mainWindow, preferences = () => ({}) }) {
  const service = new Integrations(library, path.join(app.getPath('userData'), 'integrations'));
  handle('workbench:minutes', () => service.minutes());
  handle('workbench:installLark', async () => {
    const exe = await installLarkCli(path.join(app.getPath('userData'), 'tools'));
    process.env.BEANPOD_LARK_CLI = exe;
    return true;
  });
  const openLarkPage = async url => {
    const { shell } = await import('electron');
    await shell.openExternal(url);
  };
  handle('workbench:configureLark', () => configureLark({ open: openLarkPage }));
  handle('workbench:loginLark', () => loginLark({ open: openLarkPage }));
  handle('workbench:pullMinute', token => service.pullMinute(token));
  handle('workbench:video', (id, options) => service.video(id, options));
  handle('workbench:jobs', () => service.jobs());
  handle('workbench:openJob', async id => {
    tokenValue(id); const folder = path.join(service.jobsRoot, id);
    if (!(await json(path.join(folder, 'job.json')))) throw new Error('工程不存在');
    const { shell } = await import('electron');
    const error = await shell.openPath(folder); if (error) throw new Error(error); return true;
  });
  const poll = setInterval(() => service.jobs().catch(() => {}), 5000); poll.unref();
  let syncing = false, lastSync = 0, wasEnabled = false;
  const sync = async () => {
    const enabled = preferences().feishuAuto === true;
    const due = !wasEnabled || Date.now() - lastSync >= 30 * 60000; wasEnabled = enabled;
    if (!enabled || !due || syncing) return;
    syncing = true; lastSync = Date.now();
    try { for (const imported of await service.syncMinutes()) { const target = mainWindow(); if (target && !target.isDestroyed()) target.webContents.send('workbench:shortcut', { type: 'feishuImported', id: imported.id, ...(imported.imported !== false && imported.textOnly === false ? { process: true } : {}) }); } }
    catch (error) { const target = mainWindow(); if (target && !target.isDestroyed()) target.webContents.send('workbench:shortcut', { type: 'feishuSyncError', message: error.message }); }
    finally { syncing = false; }
  };
  const auto = setInterval(sync, 30000); auto.unref(); void sync();
  app.on('before-quit', () => { clearInterval(poll); clearInterval(auto); });
  return service;
}
