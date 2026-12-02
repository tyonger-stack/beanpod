import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RecordingLibrary } from '../library/index.mjs';
const entry = fileURLToPath(new URL('./index.mjs', import.meta.url));
function launch(root, args, input = '') {
  return new Promise((resolve, reject) => {
    const process = spawn(globalThis.process.execPath, [entry, '--library', root, ...args]);
    let stdout = '', stderr = '';
    process.stdout.on('data', data => stdout += data);
    process.stderr.on('data', data => stderr += data);
    process.on('error', reject);
    process.on('close', code => resolve({ code, stdout, stderr }));
    process.stdin.end(input);
  });
}
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
const call = (id, name, args = {}) => rpc(id, 'tools/call', { name, arguments: args });
const data = reply => JSON.parse(reply.result.content[0].text);

test('spawned CLI and stdio persist notes/audio and preserve private dictation', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-mcp-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'library');
  const note = await launch(root, ['add-note', 'Meeting'], '  Hello Alice\n');
  assert.equal(note.code, 0, note.stderr);
  const id = JSON.parse(note.stdout).id;
  const library = new RecordingLibrary(root);
  await library.update(id, { tags: ['budget'], people: ['Alice'], todos: [{ id: '00000000-0000-4000-8000-000000000001', text: 'send plan', done: false }, { id: '00000000-0000-4000-8000-000000000002', text: 'finished', done: true }] });
  await library.mutate(records => records.push({ id: 4, origin: '语音输入', title: 'secret', transcript: 'hidden' }));
  const audio = path.join(temp, 'source.wav'); await fs.writeFile(audio, Buffer.from('RIFF-test-audio'));
  const requests = [rpc(1, 'initialize', { protocolVersion: '2025-06-18' }), { jsonrpc: '2.0', method: 'notifications/initialized' }, rpc(2, 'tools/list'), call(3, 'get_recording', { id, transcript: true }), call(4, 'search_recordings', { query: 'hello Alice', tag: 'budget' }), call(5, 'list_todos'), call(6, 'list_topics'), call(7, 'add_note', { title: '../unsafe\nname', text: 'second' }), call(8, 'add_audio', { path: audio }), call(9, 'get_recording', { id: 4 }), call(10, 'add_audio', { path: '../source.wav' }), call(11, 'add_note', { title: 'empty', text: ' ' }), call(12, 'search_recordings', { from: '2026-02-30' }), rpc(13, 'unknown'), call(14, 'list_todos', { include_done: true }), call(15, 'search_recordings', { limit: 0 })];
  const result = await launch(root, ['mcp'], requests.map(JSON.stringify).join('\n') + '\n{invalid}\n');
  assert.equal(result.code, 0, result.stderr); assert.equal(result.stderr, '');
  const replies = result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(replies.length, 16);
  const byId = id => replies.find(reply => reply.id === id);
  assert.equal(byId(1).result.serverInfo.name, 'beanpod-windows');
  assert.equal(byId(2).result.tools.length, 6);
  assert.equal(data(byId(3)).transcript, 'Hello Alice');
  assert.equal(data(byId(4)).length, 1); assert.equal(data(byId(4))[0].transcript, undefined);
  assert.equal(data(byId(5)).length, 1); assert.equal(data(byId(14)).length, 2);
  assert.equal(data(byId(6)).recordings, 1);
  for (const id of [9, 10, 11, 12, 15]) assert.equal(byId(id).result.isError, true);
  assert.equal(byId(13).error.code, -32601); assert.equal(byId(null).error.code, -32700);
  assert.equal((await library.list()).length, 4);
  const audioRecord = await library.get(data(byId(8)).id);
  assert.deepEqual(await fs.readFile(path.join(root, audioRecord.audioFile)), await fs.readFile(audio));
  const restarted = await launch(root, ['show', String(data(byId(7)).id), '--transcript']);
  assert.equal(JSON.parse(restarted.stdout).transcript, 'second');
  assert.equal((await launch(root, ['show', 'NaN'])).code, 1);
  assert.equal((await launch(root, ['help'])).code, 0);
});

test('spawned loopback HTTP checks origins, hosts, routes and JSON-RPC', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-http-'));
  const child = spawn(process.execPath, [entry, '--library', temp, 'serve', '--port', '0']);
  t.after(async () => { const exited = once(child, 'exit'); child.kill(); await exited; await fs.rm(temp, { recursive: true, force: true }); });
  let stdout = ''; child.stdout.on('data', data => stdout += data);
  const address = await new Promise((resolve, reject) => {
    let text = ''; child.stderr.on('data', data => { text += data; const match = text.match(/http:\/\/127\.0\.0\.1:\d+/); if (match) resolve(match[0]); });
    child.once('error', reject); child.once('exit', code => reject(new Error(`Server exited ${code}`)));
  });
  const post = (body, headers = {}) => fetch(address + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.deepEqual(await (await fetch(address + '/health')).json(), { ok: true });
  for (const version of ['not-a-version', '2024-11-05', '']) {
    assert.equal((await post(rpc(20, 'ping'), { 'MCP-Protocol-Version': version })).status, 400);
  }
  for (const version of ['2025-03-26', '2025-06-18']) {
    assert.equal((await post(rpc(21, 'ping'), { 'MCP-Protocol-Version': version })).status, 200);
    const initialized = await (await post(rpc(22, 'initialize', { protocolVersion: version }))).json();
    assert.equal(initialized.result.protocolVersion, version);
  }
  assert.equal((await post(rpc(1, 'ping'), { Origin: 'https://evil.example' })).status, 403);
  const badHost = await new Promise((resolve, reject) => {
    const request = http.request(address + '/mcp', { method: 'POST', headers: { Host: 'evil.example', 'Content-Type': 'application/json' } }, response => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject); request.end(JSON.stringify(rpc(1, 'ping')));
  });
  assert.equal(badHost, 403);
  assert.equal((await fetch(address + '/missing')).status, 404);
  assert.equal((await fetch(address + '/mcp')).status, 405);
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const added = await (await post(call(2, 'add_note', { title: 'HTTP note', text: 'persisted' }))).json();
  assert.equal(data(added).status, 'saved');
  const shown = await launch(temp, ['show', String(data(added).id), '--transcript']);
  assert.equal(JSON.parse(shown.stdout).transcript, 'persisted');
  const invalid = await (await post([])).json(); assert.equal(invalid.error.code, -32600);
  const large = await post(call(3, 'add_note', { title: 'large', text: 'x'.repeat(1024 * 1024) })); assert.equal(large.status, 413);
  assert.equal(stdout, '');
});


test('stdio normalizes imported scenes and distinguishes protocol from execution failures', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-regression-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  assert.equal((await launch(root, ['add-note', 'Unclassified'], 'new note')).code, 0);
  const messages = [
    call(1, 'search_recordings', { scene: 'other' }),
    call(2, 'search_recordings', { scene: '其他' }),
    call(3, 'does_not_exist'),
    call(4, 'get_recording', { id: '123' }),
    call(5, 'get_recording', {}),
    call(6, 'list_topics', null),
    call(7, 'list_topics', []),
    rpc(8, 'tools/call', {}),
    call(9, 'list_topics', { unexpected: true }),
    call(10, 'get_recording', { id: 0 }),
    call(11, 'list_topics'),
  ];
  const result = await launch(root, ['mcp'], messages.map(JSON.stringify).join('\n'));
  assert.equal(result.code, 0, result.stderr);
  const replies = result.stdout.trim().split('\n').map(JSON.parse);
  for (const id of [1, 2]) assert.equal(data(replies.find(r => r.id === id)).length, 1);
  for (const id of [3, 4, 5, 6, 7, 8, 9]) {
    const reply = replies.find(r => r.id === id);
    assert.equal(reply.error?.code, -32602, `protocol error for request ${id}`);
    assert.equal(reply.result, undefined);
  }
  assert.equal(replies.find(r => r.id === 10).result.isError, true);
  assert.deepEqual(data(replies.find(r => r.id === 11)).scenes, { '其他': 1 });
});

test('CLI runs through a directory link and module imports stay silent', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-entry-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const linked = path.join(temp, 'linked');
  await fs.symlink(path.dirname(entry), linked, process.platform === 'win32' ? 'junction' : 'dir');
  const execute = args => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args);
    let stdout = '', stderr = '';
    child.stdout.on('data', data => stdout += data);
    child.stderr.on('data', data => stderr += data);
    child.on('error', reject);
    child.on('exit', code => resolve({ code, stdout, stderr }));
  });
  for (const file of [entry, path.join(linked, 'index.mjs')]) {
    const result = await execute([file, '--help']);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /BeanPod Windows CLI/);
    assert.equal(result.stderr, '');
  }
  const wrapper = path.join(temp, 'import.mjs');
  await fs.writeFile(wrapper, `import ${JSON.stringify(new URL('./index.mjs', import.meta.url).href)};\n`);
  const imported = await execute([wrapper]);
  assert.deepEqual(imported, { code: 0, stdout: '', stderr: '' });
});
