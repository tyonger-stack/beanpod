import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { TeleAgentConfig, teleAgentRunning } from './teleagent-config.mjs';
import { resolveStdio, testStdio, countTools } from './connections.mjs';
async function fixture(t, raw = JSON.stringify({ theme: 'dark', mcp: { existing: { type: 'remote', url: 'http://localhost' } } })) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-teleagent-')); t.after(() => fs.rm(home, { recursive: true, force: true }));
  const owner = path.join(home, '.local/share/TeleAgent/current-owner.json'), file = path.join(home, '.config/TeleAgent/users/v1_example/TeleAgent.jsonc');
  await fs.mkdir(path.dirname(owner), { recursive: true }); await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(owner, JSON.stringify({ ownerDir: 'v1_example', pendingOwner: null })); await fs.writeFile(file, raw);
  return { home, owner, file, raw, config: new TeleAgentConfig({ home, isRunning: async () => false }) };
}
test('TeleAgent connect/status/disconnect preserve unrelated settings and byte-exact backups', async t => {
  const f = await fixture(t), command = [process.execPath, 'mcp.mjs', '--library', 'a path', 'mcp'];
  assert.equal(await f.config.connected(command), false);
  assert.equal(await f.config.setConnected(true, command), true); assert.equal(await f.config.connected(command), true);
  const connected = JSON.parse(await fs.readFile(f.file, 'utf8')); assert.equal(connected.theme, 'dark'); assert.equal(connected.mcp.existing.type, 'remote');
  const files = await fs.readdir(path.dirname(f.file)); const backup = files.find(file => file.startsWith('TeleAgent.backup-'));
  assert.equal(await fs.readFile(path.join(path.dirname(f.file), backup), 'utf8'), f.raw);
  assert.equal(await f.config.setConnected(true, command), false); assert.equal((await fs.readdir(path.dirname(f.file))).length, files.length);
  await f.config.setConnected(false, command); assert.equal(await f.config.connected(command), false); assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), JSON.parse(f.raw));
});
test('TeleAgent running process, account switch, traversal and JSONC comments do not modify config', async t => {
  const f = await fixture(t); const command = ['node', 'mcp'];
  await assert.rejects(new TeleAgentConfig({ home: f.home, isRunning: async () => true }).setConnected(true, command), /完全退出/);
  await fs.writeFile(f.owner, JSON.stringify({ ownerDir: 'v1_example', pendingOwner: 'other' })); await assert.rejects(f.config.setConnected(true, command), /切换/);
  await fs.writeFile(f.owner, JSON.stringify({ ownerDir: 'v1_../../other' })); await assert.rejects(f.config.setConnected(true, command), /无效/);
  assert.equal(await fs.readFile(f.file, 'utf8'), f.raw);
  const commented = await fixture(t, '{\n // preserve this comment\n "mcp": {}\n}');
  await assert.rejects(commented.config.setConnected(true, command), /含注释/);
  assert.equal(await fs.readFile(commented.file, 'utf8'), commented.raw); assert.deepEqual(await fs.readdir(path.dirname(commented.file)), ['TeleAgent.jsonc']);
});
test('TeleAgent config and account changes during exit guard are refused', async t => {
  for (const target of ['file', 'owner']) {
    const f = await fixture(t); let calls = 0;
    const config = new TeleAgentConfig({ home: f.home, isRunning: async () => { if (++calls === 2) await fs.writeFile(f[target], target === 'file' ? '{"changed":true}' : '{"ownerDir":"v1_other"}'); return false; } });
    await assert.rejects(config.setConnected(true, ['node', 'mcp']), /已变化/);
    assert.ok(!(await fs.readdir(path.dirname(f.file))).some(file => file.endsWith('.tmp') || file.includes('backup')));
  }
});
test('TeleAgent process guard recognizes Windows CSV and macOS app executables', async () => {
  assert.equal(await teleAgentRunning({ platform: 'win32', run: async () => ({ stdout: '"TeleAgent.exe","123","Console"\r\n' }) }), true);
  assert.equal(await teleAgentRunning({ platform: 'darwin', run: async () => ({ stdout: '/Applications/TeleAgent.app/Contents/MacOS/TeleAgent\n' }) }), true);
  assert.equal(await teleAgentRunning({ platform: 'darwin', run: async () => ({ stdout: '/usr/bin/node\n' }) }), false);
});
test('Electron dev OpenClaw launch uses actual Node and performs a real MCP handshake/tools list', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-stdio-')); t.after(() => fs.rm(home, { recursive: true, force: true }));
  const launch = await resolveStdio({ app: { isPackaged: false }, library: { rootDir: home }, platform: 'darwin', electron: true, execPath: '/Applications/Electron.app/Contents/MacOS/Electron', findNode: async () => process.execPath });
  assert.equal(launch.command, process.execPath); assert.equal(launch.args.at(-1), 'mcp'); assert.ok(!launch.args.includes('/Applications/Electron.app/Contents/MacOS/Electron'));
  const count = await testStdio(launch); assert.ok(count >= 6); console.log('REAL_STDIO_TOOLS_COUNT=' + count);
});
test('tools/list rejects RPC errors, malformed payloads and undefined counts', () => {
  for (const result of [{}, {jsonrpc:'2.0',error:{message:'bad'}}, {jsonrpc:'2.0',result:{tools:[]}}, {jsonrpc:'2.0',result:{tools:[{}]}}]) assert.throws(() => countTools(result), /没有返回有效工具/);
  assert.equal(countTools({jsonrpc:'2.0',result:{tools:[{name:'list',inputSchema:{type:'object'}}]}}),1);
});
