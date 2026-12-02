import test from 'node:test';
import assert from 'node:assert/strict';
import { DictationSession } from './desktop.mjs';
function setup({ target = '123', formats = ['text/plain'], delay } = {}) {
  let text = 'original', currentTarget = target, currentFormats = formats, pasted = 0;
  const clipboard = { readText: () => text, availableFormats: () => currentFormats, writeText: value => { text = value; currentFormats = ['text/plain']; }, write: value => { text = value.text; currentFormats = ['text/plain']; } };
  const session = new DictationSession({ clipboard, foreground: async () => currentTarget, paste: async expected => { assert.equal(expected, currentTarget); pasted++; return true; }, delay: delay || (async () => {}) });
  return { session, clipboard, target: value => { currentTarget = value; }, pasted: () => pasted };
}
test('dictation pastes only to original target and restores unchanged clipboard', async () => {
  const harness = setup(); const token = await harness.session.begin();
  const result = await harness.session.finish(token, 'recognized text', true);
  assert.equal(result.pasted, true); assert.equal(harness.pasted(), 1); assert.equal(harness.clipboard.readText(), 'original');
});
test('focus change or clipboard change refuses automatic paste without overwriting clipboard', async () => {
  const moved = setup(); const first = await moved.session.begin(); moved.target('456');
  assert.equal((await moved.session.finish(first, 'recognized', true)).pasted, false); assert.equal(moved.pasted(), 0); assert.equal(moved.clipboard.readText(), 'original');
  const changed = setup(); const second = await changed.session.begin(); changed.clipboard.writeText('user copied this');
  assert.equal((await changed.session.finish(second, 'recognized', true)).copied, false); assert.equal(changed.clipboard.readText(), 'user copied this');
});
test('clipboard changed after paste is never restored over new content', async () => {
  let harness; harness = setup({ delay: async () => harness.clipboard.writeText('new user copy') });
  const token = await harness.session.begin(); await harness.session.finish(token, 'recognized', true);
  assert.equal(harness.clipboard.readText(), 'new user copy');
});
test('copy mode avoids native paste; cancellation invalidates token', async () => {
  const harness = setup({ target: null }); const token = await harness.session.begin();
  assert.equal((await harness.session.finish(token, 'recognized', true)).copied, true); assert.equal(harness.pasted(), 0);
  const next = await harness.session.begin(); harness.session.cancel(); await assert.rejects(harness.session.finish(next, 'no', true), /失效/);
});
test('rich clipboard outside text formats is preserved', async () => {
  const harness = setup({ formats: ['image/png'] }); const token = await harness.session.begin();
  assert.equal((await harness.session.finish(token, 'recognized', true)).pasted, false); assert.equal(harness.clipboard.readText(), 'original');
});
test('native paste failure retains text result and restores untouched clipboard',async()=>{
 let value='before';const session=new DictationSession({clipboard:{readText:()=>value,availableFormats:()=>['text/plain'],writeText:t=>value=t,write:o=>value=o.text},foreground:async()=> 'native',paste:async()=>{throw new Error('permission revoked')},delay:async()=>{}});
 const token=await session.begin();const result=await session.finish(token,'recognized',true);assert.equal(result.text,'recognized');assert.equal(result.pasted,false);assert.equal(value,'before');
});
test('desktop capture gesture is scoped to a live main-frame token and is one-use',async()=>{
 const {dispatchDictationGesture}=await import('./desktop.mjs');const token='00000000-0000-0000-0000-000000000001',calls=[],active={token};const contents={mainFrame:{url:'beanpod://app/index.html'},executeJavaScript:async(...args)=>calls.push(args)};
 await assert.rejects(dispatchDictationGesture(contents,'forged',active),/失效/);await dispatchDictationGesture(contents,token,active);assert.equal(calls.length,1);assert.equal(calls[0][1],true);assert.match(calls[0][0],/beanpod-dictation-gesture/);await assert.rejects(dispatchDictationGesture(contents,token,active),/失效/);await assert.rejects(dispatchDictationGesture({...contents,mainFrame:{url:'https://example.com'}},token,{token}),/失效/);
});
test('empty cleaned dictation neither copies nor pastes',async()=>{
 for(const autoPaste of [true,false]){const h=setup();const token=await h.session.begin();const result=await h.session.finish(token,'',autoPaste);assert.equal(result.pasted,false);assert.equal(result.copied,false);assert.equal(h.clipboard.readText(),'original');assert.equal(h.pasted(),0);}
});
