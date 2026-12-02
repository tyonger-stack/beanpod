import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { MacFocus } from './mac-focus.mjs';
import { DictationSession } from './desktop.mjs';
const first = '00000000-0000-0000-0000-000000000001', second = '00000000-0000-0000-0000-000000000002';
function fixture({ trusted = true, target = first, paste = true, reply = true, timeout = 1000 } = {}) {
  const state = { trusted, target, paste, requests: [], builds: 0, spawns: 0, kills: 0 };
  const adapter = new MacFocus({ timeout, build: async () => { state.builds++; return '/fixture/BeanpodFocus'; }, spawnProcess(binary, args, options) {
    assert.equal(binary, '/fixture/BeanpodFocus'); assert.deepEqual(args, []); assert.deepEqual(options.stdio, ['pipe', 'pipe', 'pipe']); state.spawns++;
    const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => { state.kills++; };
    child.stdin.on('data', bytes => { const request = JSON.parse(bytes); state.requests.push(request); if (reply) setImmediate(() => child.stdout.write(JSON.stringify({ id: request.id, trusted: state.trusted, target: state.target, pasted: state.paste }) + '\n')); });
    return child;
  } });
  return { adapter, state };
}
function clipboard() { let text = 'original'; return { readText: () => text, availableFormats: () => ['text/plain'], writeText(value) { text = value; }, write(value) { text = value.text; } }; }
test('macOS adapter retains one helper and opaque same-window identity without keys in process arguments', async () => {
  const f = fixture(); assert.equal(await f.adapter.foreground(), first); assert.equal(await f.adapter.foreground(), first);
  assert.equal(await f.adapter.paste(first, 'recognized'), true);
  assert.equal(f.state.builds, 1); assert.equal(f.state.spawns, 1); assert.deepEqual(f.state.requests.map(r => r.action), ['foreground', 'foreground', 'paste']);
  f.adapter.close();
});
test('permission denial uses copy fallback and never requests native paste', async () => {
  const f = fixture({ trusted: false }), board = clipboard();
  const session = new DictationSession({ clipboard: board, foreground: () => f.adapter.foreground(), paste: (target, text) => f.adapter.paste(target, text), delay: async () => {} });
  const token = await session.begin(), result = await session.finish(token, 'recognized', true);
  assert.equal(result.pasted, false); assert.equal(result.copied, true); assert.ok(f.state.requests.every(request => request.action !== 'paste')); f.adapter.close();
});
test('macOS window or clipboard changes refuse automatic paste without overwriting the clipboard', async () => {
  for (const change of ['window', 'clipboard']) {
    const f = fixture(), board = clipboard();
    const session = new DictationSession({ clipboard: board, foreground: () => f.adapter.foreground(), paste: (target, text) => f.adapter.paste(target, text), delay: async () => {} });
    const token = await session.begin(); if (change === 'window') f.state.target = second; else board.writeText('user copy');
    const result = await session.finish(token, 'recognized', true); assert.equal(result.pasted, false); assert.equal(result.copied, false);
    assert.ok(f.state.requests.every(request => request.action !== 'paste')); assert.equal(board.readText(), change === 'window' ? 'original' : 'user copy'); f.adapter.close();
  }
});
test('native final guard refusal restores original clipboard and does not claim paste', async () => {
  const f = fixture({ paste: false }), board = clipboard();
  const session = new DictationSession({ clipboard: board, foreground: () => f.adapter.foreground(), paste: (target, text) => f.adapter.paste(target, text), delay: async () => {} });
  const token = await session.begin(), result = await session.finish(token, 'recognized', true);
  assert.equal(result.pasted, false); assert.equal(board.readText(), 'original'); f.adapter.close();
});
test('timeout kills the helper so a delayed paste request cannot run later', async () => {
  const f = fixture({ reply: false, timeout: 10 });
  await assert.rejects(f.adapter.foreground(), /超时/); assert.equal(f.state.kills, 1); assert.equal(f.adapter.pending.size, 0); f.adapter.close();
});
