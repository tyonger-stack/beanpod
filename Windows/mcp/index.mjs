import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { RecordingLibrary, swiftDateToISO } from '../library/index.mjs';
import {sharesDictation} from '../library/sharing.mjs';

const MAX_BODY = 1024 * 1024;
const protocolVersions = ['2025-06-18', '2025-03-26'];
const scenes = { meeting: '会议', interview: '访谈', sales: '销售', talk: '沟通', call: '电话', media: '自媒体', conference: '大会', lesson: '课程', memo: '灵感', other: '其他' };
const properties = (strings = [], booleans = [], integers = []) => Object.fromEntries([
  ...strings.map(key => [key, { type: 'string' }]), ...booleans.map(key => [key, { type: 'boolean' }]), ...integers.map(key => [key, { type: 'integer' }]),
]);
const definitions = [
  ['search_recordings', '按关键词、日期、场景、人物和话题搜索，默认返回最近 10 条。', properties(['query', 'from', 'to', 'scene', 'person', 'tag'], [], ['limit']), []],
  ['get_recording', '读取完整纪要，可选逐字稿。', properties([], ['transcript'], ['id']), ['id']],
  ['list_todos', '列出未完成待办，可包含已完成项。', properties([], ['include_done']), []],
  ['list_topics', '统计录音、场景、话题和人物。', {}, []],
  ['add_note', '保存文字笔记。应用可按设置自动整理。', properties(['title', 'text']), ['title', 'text']],
  ['add_audio', '复制本机音频到资料库，保留源文件。应用可按设置自动转写整理。', properties(['path']), ['path']],
];
export const tools = definitions.map(([name, description, props, required]) => ({ name, description, inputSchema: { type: 'object', properties: props, required, additionalProperties: false } }));

function validateArguments(tool, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments must be an object');
  for (const key of tool.inputSchema.required) if (!(key in args)) throw new Error(`Missing argument: ${key}`);
  for (const [key, value] of Object.entries(args)) {
    const type = tool.inputSchema.properties[key]?.type;
    if (!type || (type === 'integer' ? !Number.isInteger(value) : typeof value !== type)) throw new Error(`Invalid argument: ${key}`);
  }
}
function day(value, end = false) {
  if (value === undefined) return null;
  let date = new Date();
  date.setHours(0, 0, 0, 0);
  if (['yesterday', '昨天'].includes(value.toLowerCase())) date.setDate(date.getDate() - 1);
  else if (/^\d{1,6}d$/.test(value)) date.setDate(date.getDate() - Number(value.slice(0, -1)));
  else if (!['today', '今天'].includes(value.toLowerCase())) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Invalid date');
    const [year, month, dateOfMonth] = value.split('-').map(Number);
    date = new Date(year, month - 1, dateOfMonth);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== dateOfMonth) throw new Error('Invalid date');
  }
  if (end) date.setDate(date.getDate() + 1);
  return date.getTime();
}
function display(record, transcript = false) {
  const { transcript: text, segments, ...metadata } = record;
  return { ...metadata, date: swiftDateToISO(record.date), ...(transcript ? { transcript: text ?? '', segments: segments ?? [] } : {}) };
}
export function createHandler(library) {
  async function call(name, args) {
    const tool = tools.find(item => item.name === name);
    if (!tool) throw new Error('Unknown tool');
    validateArguments(tool, args);
    if (name === 'add_note') {
      if (!args.text.trim()) throw new Error('Note text cannot be empty');
      const record = await library.importNote(args.text.trim(), { inboxPending:true, title: args.title.replace(/[\r\n]/g, ' ') || '未命名' });
      return { id: record.id, status: 'saved', message: '已保存，应用将按自动处理设置整理。' };
    }
    if (name === 'add_audio') {
      if (!path.isAbsolute(args.path)) throw new Error('Audio path must be absolute');
      const record = await library.importAudio(args.path,{inboxPending:true});
      return { id: record.id, status: 'saved', message: '已复制音频，源文件保留，应用将按自动处理设置转写整理。' };
    }
    const allowed = await sharesDictation(library);
    const records = (await library.list()).filter(record => allowed || record.origin !== '语音输入').sort((a, b) => (b.date ?? 0) - (a.date ?? 0));
    if (name === 'get_recording') {
      const record = records.find(item => item.id === args.id);
      if (!record) throw new Error('Recording not found');
      return display(record, args.transcript);
    }
    if (name === 'list_todos') return records.flatMap(record => (record.todos ?? []).filter(todo => args.include_done || !todo.done).map(todo => ({ ...todo, recording_id: record.id, title: record.title })));
    if (name === 'list_topics') {
      const count = values => Object.fromEntries([...values.reduce((map, item) => map.set(item, (map.get(item) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]).slice(0, 30));
      return { recordings: records.length, duration: records.reduce((sum, r) => sum + (r.duration ?? 0), 0), scenes: count(records.map(r => scenes[r.scene] ?? '其他')), tags: count(records.flatMap(r => r.tags ?? [])), people: count(records.flatMap(r => r.people ?? [])) };
    }
    const from = day(args.from), to = day(args.to, true);
    if (from !== null && to !== null && from >= to) throw new Error('Invalid date range');
    if (args.limit !== undefined && (args.limit < 1 || args.limit > 50)) throw new Error('Limit must be between 1 and 50');
    const words = (args.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    return records.filter(r => {
      const date = r.date == null ? null : Date.parse(swiftDateToISO(r.date));
      const text = [r.title, r.summary, r.transcript, ...(r.tags ?? []), ...(r.people ?? []), ...(r.sections ?? []).flatMap(s => s.items ?? []), ...(r.todos ?? []).map(t => t.text)].join('\n').toLowerCase();
      return words.every(word => text.includes(word)) && (!args.scene || (r.scene ?? 'other') === args.scene.toLowerCase() || (scenes[r.scene] ?? '其他') === args.scene) && (!args.person || [...(r.people ?? []), r.transcript ?? '', r.summary ?? ''].some(text => text.includes(args.person))) && (!args.tag || (r.tags ?? []).some(tag => tag.includes(args.tag))) && (from === null || date !== null && date >= from) && (to === null || date !== null && date < to);
    }).slice(0, args.limit ?? 10).map(r => display(r));
  }
  async function handle(message) {
    const error = (code, text) => ({ jsonrpc: '2.0', id: message?.id ?? null, error: { code, message: text } });
    if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || ('id' in message && message.id !== null && typeof message.id !== 'string' && !Number.isFinite(message.id))) return error(-32600, 'Invalid Request');
    if (!Object.hasOwn(message, 'id')) return null;
    if (message.params !== undefined && (!message.params || typeof message.params !== 'object' || Array.isArray(message.params))) return error(-32602, 'Invalid params');
    const params = message.params ?? {};
    let result;
    switch (message.method) {
      case 'initialize': result = { protocolVersion: protocolVersions.includes(params.protocolVersion) ? params.protocolVersion : protocolVersions[0], capabilities: { tools: {} }, serverInfo: { name: 'beanpod-windows', version: '0.2.3' } }; break;
      case 'ping': result = {}; break;
      case 'tools/list': result = { tools }; break;
      case 'tools/call':
        try {
          const tool = tools.find(item => item.name === params.name);
          if (!tool) throw new Error('Unknown tool');
          validateArguments(tool, params.arguments === undefined ? {} : params.arguments);
        } catch (failure) { return error(-32602, failure.message); }
        try { result = { content: [{ type: 'text', text: JSON.stringify(await call(params.name, params.arguments ?? {}), null, 2) }] }; }
        catch (failure) { result = { isError: true, content: [{ type: 'text', text: failure.message }] }; }
        break;
      default: return error(-32601, 'Method not found');
    }
    return { jsonrpc: '2.0', id: message.id, result };
  }
  return { call, handle };
}
async function decode(text, handle) {
  let message;
  try { message = JSON.parse(text); } catch { return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
  return handle(message);
}
export async function runStdio(handler, input = process.stdin, output = process.stdout) {
  let buffer = '';
  input.setEncoding('utf8');
  for await (const chunk of input) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      if (Buffer.byteLength(line) > MAX_BODY) throw new Error('Request exceeds 1 MiB');
      if (!line.trim()) continue;
      const reply = await decode(line, handler.handle);
      if (reply) output.write(JSON.stringify(reply) + '\n');
    }
    if (Buffer.byteLength(buffer) > MAX_BODY) throw new Error('Request exceeds 1 MiB');
  }
  if (buffer.trim()) {
    const reply = await decode(buffer, handler.handle);
    if (reply) output.write(JSON.stringify(reply) + '\n');
  }
}
export async function runHTTP(handler, port = 8791) {
  const server = http.createServer(async (request, response) => {
    const send = (status, body) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(body == null ? undefined : JSON.stringify(body)); };
    const expectedHost = `127.0.0.1:${server.address().port}`;
    if (request.headers.host !== expectedHost || request.headers.origin) { send(403, { error: 'Local non-browser clients only' }); return; }
    if (request.method === 'GET' && request.url === '/health') { send(200, { ok: true }); return; }
    if (request.url !== '/mcp') { send(404, { error: 'Not found' }); return; }
    const version = request.headers['mcp-protocol-version'] ?? '2025-03-26';
    if (!protocolVersions.includes(version)) { send(400, { error: 'Unsupported MCP protocol version' }); return; }
    if (request.method !== 'POST') { send(405, { error: 'Use POST' }); return; }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) { send(415, { error: 'Use application/json' }); return; }
    try {
      let bytes = 0; const chunks = [];
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > MAX_BODY) { send(413, { error: 'Request exceeds 1 MiB' }); return; }
        chunks.push(chunk);
      }
      const reply = await decode(Buffer.concat(chunks).toString('utf8'), handler.handle);
      send(reply ? 200 : 202, reply);
    } catch { if (!response.headersSent) send(400, { error: 'Invalid request' }); }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return server;
}
const help = `BeanPod Windows CLI (Node.js 22+)\n  node Windows/mcp/index.mjs --library <absolute-directory> <command>\n  mcp | serve [--port 8791] | search [keywords] [--from date] [--to date]\n  search [--scene scene] [--person person] [--tag tag] [--limit 10]\n  show <id> [--transcript] | todos [--all] | topics\n  add-note <title> < note.txt | add-audio <absolute-file>\nBEANPOD_LIBRARY_DIR can replace --library. No server starts without mcp or serve.\n`;
export async function main(argv = process.argv.slice(2)) {
  const args = [...argv];
  const option = name => { const index = args.indexOf(name); if (index === -1) return undefined; if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing ${name} value`); return args.splice(index, 2)[1]; };
  const flag = name => { const index = args.indexOf(name); if (index === -1) return false; args.splice(index, 1); return true; };
  const root = option('--library') ?? process.env.BEANPOD_LIBRARY_DIR;
  const command = args.shift() ?? 'help';
  if (['help', '--help', '-h'].includes(command)) { process.stdout.write(help); return; }
  if (!root) throw new Error('Set --library or BEANPOD_LIBRARY_DIR to the application library directory');
  const handler = createHandler(new RecordingLibrary(root));
  let name, values = {};
  if (command === 'serve') {
    const port = Number(option('--port') ?? 8791);
    if (args.length || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid serve arguments');
    const server = await runHTTP(handler, port);
    process.stderr.write(`MCP listening at http://127.0.0.1:${server.address().port}/mcp\n`);
    return;
  }
  if (command === 'mcp') { if (args.length) throw new Error('Unexpected mcp arguments'); return runStdio(handler); }
  if (command === 'search') {
    name = 'search_recordings';
    for (const key of ['from', 'to', 'scene', 'person', 'tag', 'limit']) { const value = option(`--${key}`); if (value !== undefined) values[key] = key === 'limit' ? Number(value) : value; }
    if (args.some(value => value.startsWith('--'))) throw new Error('Unknown search option');
    values.query = args.splice(0).join(' ');
  } else if (command === 'show') { name = 'get_recording'; values = { transcript: flag('--transcript'), id: Number(args.shift() ?? NaN) }; }
  else if (command === 'todos') { name = 'list_todos'; values.include_done = flag('--all'); }
  else if (command === 'topics') name = 'list_topics';
  else if (command === 'add-audio') { name = 'add_audio'; values.path = args.shift(); }
  else if (command === 'add-note') {
    name = 'add_note'; values.title = args.splice(0).join(' ') || '未命名';
    const chunks = []; let bytes = 0;
    for await (const chunk of process.stdin) { bytes += chunk.length; if (bytes > MAX_BODY) throw new Error('Note exceeds 1 MiB'); chunks.push(chunk); }
    values.text = Buffer.concat(chunks).toString('utf8');
  } else throw new Error('Unknown command');
  if (args.length) throw new Error('Unexpected arguments');
  process.stdout.write(JSON.stringify(await handler.call(name, values), null, 2) + '\n');
}
let isEntryPoint = false;
if (process.argv[1]) {
  try { isEntryPoint = realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { isEntryPoint = false; }
}
if (isEntryPoint) {
  main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
