import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { HoldActivation, watchKeyRelease } from './key-release.mjs';
import { DictationSession } from './desktop.mjs';
import { validatePreferences, automationDefaults } from '../cloud/settings.mjs';
const tick = () => new Promise(resolve=>setImmediate(resolve));
test('release before asynchronous start completes stops exactly once and repeats are ignored',async()=>{
 let begin,release,starts=0,stops=0;const c=new HoldActivation({start:()=>{starts++;return new Promise(r=>begin=r)},stop:()=>stops++,fail:assert.fail,watch:r=>{release=r;return()=>{}}});
 c.press();c.press();await tick();release();assert.equal(stops,0);begin();await tick();assert.equal(starts,1);assert.equal(stops,1);release();assert.equal(stops,1);
});
test('cancel during start prevents stale stop and key observer is closed',async()=>{
 let begin,release,closed=0;const c=new HoldActivation({start:()=>new Promise(r=>begin=r),stop:()=>assert.fail('stale stop'),fail:assert.fail,watch:r=>{release=r;return()=>closed++}});
 c.press();await tick();c.cancel();release();begin();await tick();assert.equal(closed,1);
});
test('macOS only queries selected key and stops querying on release',async()=>{
 const requests=[];await new Promise((resolve,reject)=>watchKeyRelease('F9',{platform:'darwin',macFocus:{request:async(...args)=>{requests.push(args);return{down:false}}},released:resolve,failed:reject}));assert.deepEqual(requests,[['keyState',{shortcut:'F9'}]]);
});
test('Windows observer checks only selected key; process exits on release',async()=>{
 let killed=0; await new Promise((resolve,reject)=>watchKeyRelease('F8',{platform:'win32',released:resolve,failed:reject,spawnProcess:(exe,args)=>{
 assert.match(exe,/beanpod-key-release\.exe$/);assert.deepEqual(args,['F8']);
 const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>killed++;setImmediate(()=>child.stdout.write('released\n'));return child;
 }}));assert.equal(killed,1);
});
test('observer errors end activation without silently continuing recording',async()=>{
 let fail;let error;const c=new HoldActivation({start:async()=>{},stop:assert.fail,fail:e=>error=e,watch:(_,f)=>{fail=f;return()=>{}}});c.press();await tick();fail(new Error('unavailable'));assert.match(error.message,/unavailable/);assert.equal(c.active,null);
});
test('dry trial begins without reading clipboard or inspecting foreground',async()=>{
 const session=new DictationSession({clipboard:new Proxy({},{get:()=>assert.fail('clipboard access')}),foreground:()=>assert.fail('foreground access')});assert.ok(await session.begin({trial:true}));session.cancel();
});
test('opt-in hold defaults and constrained settings include forever retention',()=>{
 assert.equal(automationDefaults.dictationEnabled,false);assert.equal(automationDefaults.dictationMode,'hold');assert.equal(automationDefaults.dictationShortcut,'F8');
 assert.doesNotThrow(()=>validatePreferences({dictationMode:'toggle',dictationShortcut:'F10',dictationPolish:true,dictationRetentionDays:-1}));assert.throws(()=>validatePreferences({dictationShortcut:'A'}));
});
test('cancel during foreground query never resurrects a stale dictation session',async()=>{
 let finish;const session=new DictationSession({clipboard:{readText:()=>'',availableFormats:()=>[]},foreground:()=>new Promise(r=>finish=r)});const pending=session.begin();session.cancel();finish('123');await assert.rejects(pending,/取消/);assert.equal(session.active,null);
});
