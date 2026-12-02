import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveTranscriptAssist } from './live-transcript-assist.mjs';
import { assistLiveCaption } from '../workbench/live-transcript-assist.mjs';
const tick = () => new Promise(resolve => setImmediate(resolve));
test('raw immediately, previous draft revised once, confirmed history fixed', async () => {
  const calls = [], pending = [];
  const live = createLiveTranscriptAssist({ assist: payload => { calls.push(payload); return new Promise(resolve => pending.push(resolve)); } });
  const a = live.append({start:0,text:'今天天气很好'});
  assert.equal(a.text,'今天天气很好'); assert.equal(a.state,'pending');
  pending.shift()({id:a.id,clean:'今天天气很好。'}); await tick(); assert.equal(a.state,'draft');
  const b = live.append({start:4,text:'我们出发吧'});
  assert.equal(calls.length,2); assert.deepEqual(calls[1].context,[{source:b.text}]);
  pending.shift()({id:a.id,clean:'今天天气很好！'}); await tick(); assert.equal(a.state,'confirmed');
  const frozen = JSON.stringify(a);
  pending.shift()({id:b.id,clean:'我们出发吧。'}); await tick();
  live.append({start:8,text:'去公园'}); await tick(); assert.equal(JSON.stringify(a),frozen);
  assert.equal(calls.filter(call=>call.id===a.id).length,2);
  assert.throws(()=>{a.text='rewrite';}); assert.throws(()=>{a.start=99;});
  live.stop();
});
test('serial bounded backlog, late/stale/null replies never rewrite old source', async () => {
  const pending=[]; let calls=0;
  const live=createLiveTranscriptAssist({assist:()=>{calls++;return new Promise(resolve=>pending.push(resolve));}});
  const first=live.append({text:'first'});
  for(let i=0;i<12;i++)live.append({text:`source ${i}`});
  assert.equal(calls,1); assert.equal(first.state,'confirmed');
  pending.shift()({id:first.id,clean:'late'});await tick(); assert.equal(first.clean,'');assert.equal(calls,2);
  pending.shift()(null);await tick();
  live.stop();const before=JSON.stringify(live.segments);
  pending.shift()?.({id:live.segments.at(-1).id,clean:'stale'});await tick();assert.equal(JSON.stringify(live.segments),before);
});
test('local routing strips fallback, validates reply and read-only caption context', async()=>{
  let seen;
  const payload={id:'one',source:'今天天气很好',context:[{source:'去公园'}]};
  const options={mode:'local',config:{provider:'llama',fallback:{provider:'remote'}},chat:async(route,instruction,body)=>{seen={route,instruction,body};return {lines:[{id:'one',text:'今天天气很好。'}]};}};
  assert.deepEqual(await assistLiveCaption(payload,options),{id:'one',clean:'今天天气很好。'});
  assert.equal(seen.route.fallback,undefined);assert.deepEqual(seen.body.context,payload.context);assert.equal(seen.body.lines.length,1);
  for(const reply of [null,{lines:[{id:'wrong',text:'今天天气很好'}]},{lines:[{id:'one',text:'今天必须去吃饭'}]}]) await assert.rejects(assistLiveCaption(payload,{...options,chat:async()=>reply}));
  await assert.rejects(assistLiveCaption(payload,{...options,mode:'off'}));
  await assert.rejects(assistLiveCaption(payload,{...options,config:{provider:'remote'}}));
});
test('real HTTP chat receives caption text only and returns same-language correction',async()=>{
  const {createServer}=await import('node:http');const {chatJSON}=await import('../workbench/knowledge.mjs');let request;
  const server=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;request=JSON.parse(body);res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({lines:[{id:'http',text:'今天天气很好。'}]})}}]}));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{const result=await assistLiveCaption({id:'http',source:'今天天气很好',context:[]},{mode:'analysis',config:{model:'fixture',baseURL:`http://127.0.0.1:${server.address().port}/v1`},chat:chatJSON});assert.equal(result.clean,'今天天气很好。');assert.equal(request.messages.length,2);assert.ok(!JSON.stringify(request).includes('audio'));console.log('HTTP_REQUEST',JSON.stringify(request));}finally{server.close();}
});
test('stop cancels exact session and abort reaches model without waiting for it', async()=>{
  let cancelled, captured;
  const live=createLiveTranscriptAssist({assist:payload=>{captured=payload;return new Promise(()=>{});},cancel:id=>{cancelled=id;}});
  live.append({text:'今天天气很好'});live.stop();assert.equal(cancelled,captured.sessionId);
  const controller=new AbortController();let modelSignal;
  const request=assistLiveCaption({id:'cancel',source:'今天天气很好',context:[]},{mode:'analysis',config:{model:'fixture'},signal:controller.signal,chat:async(_route,_instruction,_payload,{signal})=>{modelSignal=signal;return new Promise(()=>{});}});
  controller.abort();await assert.rejects(request);assert.equal(modelSignal.aborted,true);
});
