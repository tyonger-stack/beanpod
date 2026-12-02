import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, access, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const exec = promisify(execFile);
export async function buildMacFocus(directory) {
  const source = await readFile(new URL('./mac-focus.swift', import.meta.url));
  const hash = createHash('sha256').update(source).digest('hex');
  const binary = path.join(directory, 'BeanpodFocus'), stamp = binary + '.sha256';
  try { if ((await readFile(stamp, 'utf8')) === hash) { await access(binary); return binary; } } catch {}
  await mkdir(directory, { recursive: true });
  const temporary = path.join(directory, 'focus-' + randomUUID()), swift = temporary + '.swift';
  try {
    await writeFile(swift, source, { flag: 'wx', mode: 0o600 });
    await exec('/usr/bin/xcrun', ['swiftc', swift, '-o', temporary], { timeout: 60000, maxBuffer: 1024 * 1024 });
    await rename(temporary, binary); await writeFile(stamp, hash, { mode: 0o600 }); return binary;
  } finally { await rm(swift, { force: true }); await rm(temporary, { force: true }); }
}
export class MacFocus {
  constructor({ directory = path.join(os.homedir(), 'Library/Caches/Beanpod/native'), build = buildMacFocus, spawnProcess = spawn, timeout = 5000 } = {}) {
    Object.assign(this, { directory, build, spawnProcess, timeout }); this.pending = new Map(); this.nextID = 0;
  }
  async start() {
    if (this.child) return;
    this.starting ||= (async () => {
      const binary = await this.build(this.directory);
      if (this.closed) throw new Error('语音输入已关闭');
      const child = this.spawnProcess(binary, [], { stdio: ['pipe', 'pipe', 'pipe'] }); this.child = child;
      let buffer = '';
      child.stdout.on('data', data => {
        buffer += data.toString('utf8');
        if (buffer.length > 1024 * 1024) { this.fail(new Error('macOS 辅助程序输出无效')); return; }
        while (buffer.includes('\n')) {
          const index = buffer.indexOf('\n'), line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
          try {
            const reply = JSON.parse(line), pending = this.pending.get(reply.id);
            if (!pending) continue;
            clearTimeout(pending.timer); this.pending.delete(reply.id);
            reply.error ? pending.reject(new Error(reply.error)) : pending.resolve(reply);
          } catch { this.fail(new Error('macOS 辅助程序返回无效结果')); }
        }
      });
      child.stderr.on('data', () => {}); child.stdin.on('error', error => this.fail(error)); child.on('error', error => this.fail(error));
      child.on('close', () => { if (this.child === child) this.fail(new Error('macOS 辅助程序已退出')); });
    })().finally(() => { this.starting = null; });
    await this.starting;
  }
  fail(error) {
    const child = this.child; this.child = null; child?.kill();
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
  }
  async request(action, values = {}) {
    await this.start();
    const id = ++this.nextID;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error('macOS 窗口检查超时')), this.timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, action, ...values }) + '\n');
    });
  }
  async foreground() { const result = await this.request('foreground'); return result.trusted && typeof result.target === 'string' ? result.target : null; }
  async paste(target, text) {
    if (typeof target !== 'string' || !/^[0-9a-f-]{36}$/i.test(target) || typeof text !== 'string' || !text || text.length > 200000) return false;
    return (await this.request('paste', { target, text })).pasted === true;
  }
  close() { this.closed = true; this.fail(new Error('语音输入已关闭')); }
}
