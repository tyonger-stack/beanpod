import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
export async function teleAgentRunning({ platform = process.platform, run = execute } = {}) {
  if (platform === 'win32') {
    const executable = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe');
    const { stdout } = await run(executable, ['/FI', 'IMAGENAME eq TeleAgent.exe', '/FO', 'CSV', '/NH'], { timeout: 5000, windowsHide: true });
    return /^"TeleAgent\.exe",/im.test(stdout);
  }
  const { stdout } = await run('/bin/ps', ['-axo', 'comm='], { timeout: 5000 });
  return stdout.split('\n').some(line => /(?:^|\/)TeleAgent(?: Helper(?: \([^)]*\))?)?$/.test(line.trim()) || /\/TeleAgent\.app\//.test(line));
}
export class TeleAgentConfig {
  constructor({ home = os.homedir(), isRunning = teleAgentRunning } = {}) { this.home = home; this.isRunning = isRunning; }
  async owner() {
    const file = path.join(this.home, '.local/share/TeleAgent/current-owner.json');
    let raw, owner;
    try { const info = await fs.lstat(file); if (!info.isFile() || info.isSymbolicLink()) throw new Error(); raw = await fs.readFile(file, 'utf8'); owner = JSON.parse(raw); }
    catch { throw new Error('找不到 TeleAgent 当前账号，请先登录并完全退出后重试。'); }
    if (owner?.pendingOwner != null) throw new Error('TeleAgent 正在切换账号，请完成切换并退出后重试。');
    if (typeof owner?.ownerDir !== 'string' || !/^v1_[A-Za-z0-9._-]{0,128}$/.test(owner.ownerDir)) throw new Error('TeleAgent 当前账号目录无效。');
    return { raw, ownerFile: file, file: path.join(this.home, '.config/TeleAgent/users', owner.ownerDir, 'TeleAgent.jsonc') };
  }
  async read() {
    const owner = await this.owner(); let raw, root;
    try { const info = await fs.lstat(owner.file); if (!info.isFile() || info.isSymbolicLink()) throw new Error(); raw = await fs.readFile(owner.file, 'utf8'); root = JSON.parse(raw); }
    catch { throw new Error('TeleAgent 配置含注释或格式不兼容，未改动文件。请在 TeleAgent 的 MCP 设置手动配置。'); }
    if (!object(root) || root.mcp !== undefined && !object(root.mcp)) throw new Error('TeleAgent MCP 配置格式不兼容，未改动文件。');
    return { ...owner, ownerRaw: owner.raw, raw, root };
  }
  async connected(command) {
    const { root } = await this.read(); const entry = root.mcp?.beanpod;
    return entry?.type === 'local' && entry.enabled !== false && JSON.stringify(entry.command) === JSON.stringify(command);
  }
  async setConnected(enabled, command) {
    if (!Array.isArray(command) || !command.length || command.some(arg => typeof arg !== 'string' || !arg || arg.includes('\0'))) throw new Error('Invalid MCP command');
    if (await this.isRunning()) throw new Error('请先完全退出 TeleAgent，再连接或断开，避免它覆盖设置。');
    const current = await this.read(), root = current.root;
    const entry = enabled ? { type: 'local', command: [...command], enabled: true } : undefined;
    if (JSON.stringify(root.mcp?.beanpod) === JSON.stringify(entry)) return false;
    root.mcp ||= {};
    if (enabled) root.mcp.beanpod = entry; else delete root.mcp.beanpod;
    const temporary = current.file + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temporary, JSON.stringify(root, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      if (await this.isRunning()) throw new Error('TeleAgent 已启动，请完全退出后重试。');
      const owner = await this.owner();
      if (owner.file !== current.file || await fs.readFile(current.ownerFile, 'utf8') !== current.ownerRaw || await fs.readFile(current.file, 'utf8') !== current.raw) throw new Error('TeleAgent 账号或配置已变化，请重试。');
      const backup = path.join(path.dirname(current.file), 'TeleAgent.backup-by-beanpod-' + randomUUID() + '.jsonc');
      await fs.writeFile(backup, current.raw, { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, current.file); return true;
    } finally { await fs.rm(temporary, { force: true }); }
  }
}
