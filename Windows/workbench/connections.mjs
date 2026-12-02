import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createHandler, runHTTP } from "../mcp/index.mjs";
import { spawn } from 'node:child_process';
import { TeleAgentConfig } from './teleagent-config.mjs';
import { findTool, runTool } from "./tools.mjs";

const url = "http://127.0.0.1:8791/mcp";
const clients = [
  "Claude Desktop",
  "Claude Code",
  "Codex",
  "OpenClaw",
  "TeleAgent",
  "Grok Bot",
];

export async function changeClaude(file, entry) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  let raw;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const settings = raw ? JSON.parse(raw) : {};
  if (
    !settings ||
    typeof settings !== "object" ||
    Array.isArray(settings) ||
    (settings.mcpServers != null &&
      (typeof settings.mcpServers !== "object" ||
        Array.isArray(settings.mcpServers)))
  )
    throw new Error("Claude 配置格式不正确。");
  settings.mcpServers ??= {};
  if (
    JSON.stringify(settings.mcpServers.beanpod) ===
    JSON.stringify(entry ?? undefined)
  )
    return;
  if (entry) settings.mcpServers.beanpod = entry;
  else delete settings.mcpServers.beanpod;
  if (raw)
    await fs.writeFile(file + ".beanpod-" + randomUUID() + ".bak", raw, {
      flag: "wx",
      mode: 0o600,
    });
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp, JSON.stringify(settings, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    const now = await fs.readFile(file, "utf8").catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (now !== raw) throw new Error("Claude 配置已变更，请重试。");
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function resolveStdio({ app, library, platform = process.platform, electron = Boolean(process.versions.electron), execPath = process.execPath, findNode = () => findTool('node') }) {
  if (platform === 'win32' && app.isPackaged) return { command: path.join(path.dirname(app.getPath('exe')), 'beanpod-cli.exe'), args: ['--library', library.rootDir, 'mcp'] };
  const script = fileURLToPath(new URL('../mcp/index.mjs', import.meta.url));
  if (electron && app.isPackaged && platform !== 'win32') return { command: '/usr/bin/env', args: ['ELECTRON_RUN_AS_NODE=1', execPath, script, '--library', library.rootDir, 'mcp'] };
  return { command: electron ? await findNode() : execPath, args: [script, '--library', library.rootDir, 'mcp'] };
}

export function countTools(result) {
  if (result?.jsonrpc !== '2.0' || result.error || !Array.isArray(result.result?.tools) || !result.result.tools.length || !result.result.tools.every(tool => typeof tool.name === 'string' && tool.name && tool.inputSchema && typeof tool.inputSchema === 'object')) throw new Error('MCP tools/list 没有返回有效工具，连接未通过。');
  return result.result.tools.length;
}

export function testStdio(launch, { timeout = 5000, spawnProcess = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnProcess(launch.command, launch.args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', bytes = 0, settled = false, initialized = false;
    const finish = (error, value) => {
      if (settled) return; settled = true; clearTimeout(timer); child.kill(); error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('MCP tools/list 测试超时。')), timeout);
    child.once('error', error => finish(error));
    child.stderr.on('data', chunk => { bytes += chunk.length; if (bytes > 1024 * 1024) finish(new Error('MCP 输出过长。')); });
    child.stdout.on('data', chunk => {
      bytes += chunk.length; if (bytes > 1024 * 1024) { finish(new Error('MCP 输出过长。')); return; }
      output += chunk.toString('utf8');
      while (output.includes('\n')) {
        const index = output.indexOf('\n'), line = output.slice(0, index); output = output.slice(index + 1);
        if (!line.trim()) continue;
        try {
          const response = JSON.parse(line);
          if (response.id === 1) {
            if (response.error || typeof response.result?.protocolVersion !== 'string') throw new Error('MCP 初始化失败。');
            initialized = true;
            child.stdin.end(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n' + JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
          } else if (response.id === 2 && initialized) finish(null, countTools(response));
        }
        catch (error) { finish(error); }
      }
    });
    child.once('close', () => { if (!settled) finish(new Error('MCP 未返回 tools/list 结果。')); });
    child.stdin.on('error', error => finish(error));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'beanpod-connection-test', version: '1' } } }) + '\n');
  });
}

export function registerConnections({
  handle,
  app,
  library,
  options,
  saveOption,
}) {
  let server, start;
  async function startHTTP() {
    if (server) return;
    start ??= runHTTP(createHandler(library))
      .then((s) => {
        server = s;
      })
      .finally(() => {
        start = null;
      });
    await start;
  }
  async function stopHTTP() {
    await start?.catch(() => {});
    if (server) {
      const stop = server;
      server = null;
      await new Promise((resolve) => {
        stop.close(resolve);
        stop.closeAllConnections();
      });
    }
  }
  app.on("before-quit", () => {
    void stopHTTP();
  });
  if (options().http)
    startHTTP().catch((e) => console.warn("本地 MCP 服务未启动：" + e.message));
  handle("workbench:http", async (enabled) => {
    if (typeof enabled === "boolean") {
      if (enabled) await startHTTP();
      else await stopHTTP();
      await saveOption("http", enabled);
    }
    return { running: Boolean(server), url };
  });
  const cli =
    process.platform === "win32" && app.isPackaged
      ? path.join(path.dirname(app.getPath("exe")), "beanpod-cli.exe")
      : process.execPath;
  const args = [
    ...(cli === process.execPath
      ? [fileURLToPath(new URL("../mcp/index.mjs", import.meta.url))]
      : []),
    "--library",
    library.rootDir,
    "mcp",
  ];
  const config = path.join(
    app.getPath("appData"),
    "Claude",
    "claude_desktop_config.json",
  );
  const teleagent = new TeleAgentConfig();
  const stdio = () => resolveStdio({ app, library });
  let busy = false;
  handle("workbench:connect", async (client, action) => {
    if (
      !clients.includes(client) ||
      !["status", "connect", "disconnect", "test"].includes(action)
    )
      throw new Error("未知的连接操作");
    if (action === "test") {
      if (["OpenClaw", "TeleAgent"].includes(client)) return (await testStdio(await stdio())) + " 个工具可用";
      if (!server) throw new Error("请先启动本地 HTTP 服务。");
      const reply = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (!reply.ok) throw new Error("MCP HTTP 测试失败：" + reply.status);
      const result = await reply.json();
      return countTools(result) + " 个工具可用";
    }
    if (busy) throw new Error("连接设置正在保存。");
    busy = true;
    try {
      if (client === "Claude Desktop") {
        if (action === "status") {
          try {
            return JSON.parse(await fs.readFile(config, "utf8")).mcpServers
              ?.beanpod
              ? "已连接"
              : "未连接";
          } catch (e) {
            if (e.code === "ENOENT") return "未连接";
            throw e;
          }
        }
        const entry = {
          command: cli,
          args,
          ...(cli === process.execPath
            ? { env: { ELECTRON_RUN_AS_NODE: "1" } }
            : {}),
        };
        await changeClaude(config, action === "connect" ? entry : null);
        return action === "connect"
          ? "已连接，重启 Claude Desktop 后生效。"
          : "已断开。";
      }
      if (client === 'TeleAgent') {
        const launch = await stdio(), command = [launch.command, ...launch.args];
        if (action === 'status') return await teleagent.connected(command) ? '已连接' : '未连接';
        await teleagent.setConnected(action === 'connect', command);
        return action === 'connect' ? '已连接，请重新打开 TeleAgent 并新建会话。' : '已断开，下次打开 TeleAgent 生效。';
      }
      if (client === "Grok Bot")
        return "在 " + client + " 的 MCP 设置中添加 " + url;
      const tool = await findTool(
        { "Claude Code": "claude", Codex: "codex", OpenClaw: "openclaw" }[
          client
        ],
      );
      if (action === "status") {
        const result = await runTool(tool, ["mcp", "list"], { timeout: 15000 });
        return /\bbeanpod\b/i.test(result) ? "已连接" : "未连接";
      }
      if (action === "connect" && client !== "OpenClaw") {
        await startHTTP();
        await saveOption("http", true);
      }
      const launch = client === "OpenClaw" && action === "connect" ? await stdio() : null;
      const command =
        action === "disconnect"
          ? ["mcp", "remove", "beanpod"]
          : client === "Codex"
            ? ["mcp", "add", "beanpod", "--url", url]
            : client === "Claude Code"
              ? [
                  "mcp",
                  "add",
                  "--scope",
                  "user",
                  "--transport",
                  "http",
                  "beanpod",
                  url,
                ]
              : [
                  "mcp",
                  "add",
                  "beanpod",
                  "--command",
                  launch.command,
                  ...launch.args.flatMap((arg) => ["--arg", arg]),
                ];
      await runTool(tool, command, { timeout: 20000 });
      return action === "connect" ? "已连接。" : "已断开。";
    } finally {
      busy = false;
    }
  });
  return () => ({mcpEndpoint:url,mcpRunning:Boolean(server?.listening)});
}
