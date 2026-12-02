import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { privateDeviceHost } from './wifi.mjs';
const script = fileURLToPath(new URL('./windows-wifi.ps1', import.meta.url)).replace(/\.asar([\\/])/, '.asar.unpacked$1');
export function runWindowsWlan(payload, { spawnProcess = spawn, timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawnProcess(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', exceeded = false;
    const timer = setTimeout(() => { exceeded = true; child.kill(); }, timeoutMs);
    child.stdout.on('data', bytes => { output += bytes.toString('utf8'); if (output.length > 16384) { exceeded = true; child.kill(); } });
    child.stderr.on('data', () => {});
    child.once('error', () => { clearTimeout(timer); reject(new Error('无法启动 Windows WLAN 适配器')); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0 || exceeded) { reject(new Error(exceeded ? 'Windows Wi-Fi 操作超时' : 'Windows Wi-Fi 操作失败，请检查无线网卡和系统位置权限')); return; }
      try { resolve(JSON.parse(output.replace(/^\uFEFF/, '').trim())); } catch { reject(new Error('Windows Wi-Fi 返回无效结果')); }
    });
    child.stdin.on('error', () => {}); child.stdin.end(JSON.stringify(payload));
  });
}
export function createWindowsWiFiAdapter({ platform = process.platform, invoke = runWindowsWlan } = {}) {
  if (platform !== 'win32') return null;
  return {
    async snapshot() {
      const snapshot = await invoke({ action: 'snapshot' });
      if (!snapshot || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(snapshot.interfaceID) || typeof snapshot.connected !== 'boolean' || snapshot.connected && (typeof snapshot.profile !== 'string' || !snapshot.profile || typeof snapshot.ssid !== 'string')) throw new Error('无法确认原 Wi-Fi 连接，未切换网络');
      return snapshot;
    },
    async join(credentials, snapshot) {
      const result = await invoke({ action: 'join', ...credentials, snapshot });
      if (!result?.connected || result.interfaceID?.toLowerCase() !== snapshot.interfaceID.toLowerCase() || !privateDeviceHost(result.localAddress)) throw new Error('密盒热点未获得所选无线网卡的 IPv4 地址');
      return result;
    },
    restore(snapshot) { return invoke({ action: 'restore', snapshot }); }
  };
}
