import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveTranscriptAssist } from './live-transcript-assist.mjs';
import { assistLiveCaption } from '../workbench/live-transcript-assist.mjs';
const tick = () => new Promise(resolve => setImmediate(resolve));
test('rolling four-caption revisions retain immutable source and freeze older history', async () => {
  const calls = [], pending = [];
  const live = createLiveTranscriptAssist({ assist: payload => { calls.push(payload); return new Promise(resolve => pending.push(resolve)); } });
  const complete = () => { const request = calls.at(-1); pending.shift()({lines:request.lines.map(row=>({id:row.id,clean:row.text+'。',joinPrevious:false}))}); };
  const a=live.append({start:0,end:1,text:'今天天气很好'});
  assert.equal(a.state,'pending'); complete(); await tick(); assert.equal(a.state,'draft');
  live.append({start:2,text:'我们出发吧'});
  assert.equal(calls[1].lines.length,2); assert.equal(calls[1].lines[0].text,a.text);
  complete();await tick();
  for(let i=2;i<6;i++){live.append({start:i*2,text:'继续走吧'});complete();await tick();}
  assert.equal(a.state,'confirmed');assert.ok(calls.every(call=>call.lines.length<=4));
  assert.throws(()=>{a.text='rewrite';});assert.throws(()=>{a.start=99;});assert.throws(()=>{a.end=99;});
  live.stop();
});
test('serialized backlog and late replies never rewrite a stopped session', async () => {
  const pending=[], calls=[];
  const live=createLiveTranscriptAssist({assist:payload=>{calls.push(payload);return new Promise(resolve=>pending.push(resolve));}});
  for(let i=0;i<12;i++)live.append({start:i,text:`source ${i}`});
  assert.equal(calls.length,1);
  pending.shift()({lines:calls[0].lines.map(row=>({id:row.id,clean:row.text,joinPrevious:false}))});await tick();
  assert.equal(calls.length,2);assert.equal(calls[1].lines.length,4);
  live.stop();const before=JSON.stringify(live.segments);
  pending.shift()({lines:calls[1].lines.map(row=>({id:row.id,clean:'stale',joinPrevious:false}))});await tick();
  assert.equal(JSON.stringify(live.segments),before);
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

test('group correction sends text only, preserves originals and rejects unsafe joins and polarity edits',async()=>{
  const {liveCaptionRows}=await import('./live-transcript-assist.mjs');
  const sources=[{id:'a',start:1,end:2,boundary:0,text:'我今天不是。',speaker:0},{id:'b',start:3,end:4,boundary:0,text:'特别满意这次的结果。',speaker:0}];
  const payload={lines:sources,context:[]};let seen;
  const reply={lines:[{id:'a',text:'我今天不是',join_previous:false},{id:'b',text:sources[1].text,join_previous:true}]};
  const options={mode:'local',config:{provider:'llama',fallback:{provider:'remote'}},chat:async(route,instruction,body)=>{seen={route,body};return reply;}};
  const result=await assistLiveCaption(payload,options);
  assert.equal(seen.route.fallback,undefined);assert.deepEqual(Object.keys(seen.body.lines[0]),['id','text','can_join_previous']);
  const corrected=sources.map((source,i)=>({...source,...result.lines[i]}));
  const rows=liveCaptionRows(corrected);assert.equal(rows.length,1);assert.equal(rows[0].text,'我今天不是特别满意这次的结果。');
  assert.deepEqual(rows[0].sources.map(({start,end,text})=>({start,end,text})),sources.map(({start,end,text})=>({start,end,text})));
  assert.equal(liveCaptionRows(corrected,false).length,2);assert.equal(liveCaptionRows(corrected,false)[0].text,sources[0].text);
  for(const patch of [{start:12},{speaker:1},{boundary:1},{start:5}]) await assert.rejects(assistLiveCaption({...payload,lines:[sources[0],{...sources[1],...patch}]},options));
  await assert.rejects(assistLiveCaption(payload,{...options,chat:async()=>({lines:[{...reply.lines[0],text:'我今天是'},reply.lines[1]]})}));
  await assert.rejects(assistLiveCaption(payload,{...options,mode:'local',config:{provider:'remote'}}));
  await assert.rejects(assistLiveCaption(payload,{...options,mode:'off'}));
});
test('group join cannot bridge different known speakers through an unknown speaker',async()=>{
 const lines=[{id:'a',start:1,text:'我们今天想',speaker:0},{id:'b',start:2,text:'跟大家讨论'},{id:'c',start:3,text:'这个计划',speaker:1}];
 await assert.rejects(assistLiveCaption({lines,context:[]},{mode:'analysis',config:{model:'fixture'},chat:async()=>({lines:lines.map((row,i)=>({id:row.id,text:row.text,join_previous:i>0}))})}));
});
test('grouped correction crosses real HTTP chat boundary without audio or timestamps',async()=>{
 const {createServer}=await import('node:http');const {chatJSON}=await import('../workbench/knowledge.mjs');let captured;
 const server=createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;captured=JSON.parse(raw);const payload=JSON.parse(captured.messages[1].content);res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({lines:payload.lines.map((row,i)=>({id:row.id,text:row.text.replace(/。$/u,i?'。':''),join_previous:i>0}))})}}]}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
 const result=await assistLiveCaption({lines:[{id:'a',start:1,text:'我今天想。'},{id:'b',start:3,text:'跟你聊聊这个项目。'}],context:[]},{mode:'analysis',config:{model:'fixture',baseURL:`http://127.0.0.1:${server.address().port}/v1`},chat:chatJSON});
 assert.equal(result.lines[1].joinPrevious,true);assert.equal(result.lines[0].clean,'我今天想');
 const body=JSON.parse(captured.messages[1].content);assert.deepEqual(Object.keys(body),['lines','context','vocabulary']);assert.ok(body.lines.every(row=>Object.keys(row).join()==='id,text,can_join_previous'));
 console.log('GROUP_HTTP_REQUEST',JSON.stringify(captured));
 }finally{await new Promise(resolve=>server.close(resolve));}
});
test('short negative replies and questions remain separate even when model requests a join',async()=>{
 for(const text of ['不是。','我不是。','你今天满意吗？']) {
  const lines=[{id:'a',start:1,text},{id:'b',start:3,text:'特别满意的是昨天。'}];
  await assert.rejects(assistLiveCaption({lines,context:[]},{mode:'analysis',config:{model:'fixture'},chat:async()=>({lines:lines.map((row,i)=>({id:row.id,text:row.text,join_previous:i>0}))})}));
 }
});
test('native negative boundary repair survives failed, malformed and declined model replies and provisional speech', async()=>{
 const {liveCaptionRows}=await import('./live-transcript-assist.mjs');
 const sources=[{start:22,text:'还挺讨厌的，今天不是。',speaker:0},{start:24,text:'特别满意，对今天的工作。',speaker:0}];
 const expected='还挺讨厌的，今天不是特别满意，对今天的工作。';
 for(const kind of ['failed','malformed','declined']) {
  const live=createLiveTranscriptAssist({assist:payload=>assistLiveCaption(payload,{mode:'analysis',config:{model:'fixture'},chat:async()=>{
   if(kind==='failed')throw Error('offline');
   const reply={lines:payload.lines.map(row=>({id:row.id,text:row.text,join_previous:false}))};
   return kind==='malformed'?{...reply,extra:true}:reply;
  }})});
  live.append(sources[0]); await tick();
  const provisional=liveCaptionRows([...live.segments,sources[1]]);assert.equal(provisional[0].text,expected);assert.equal(provisional.length,1);
  live.append(sources[1]);await tick();
  const rows=liveCaptionRows(live.segments);assert.equal(rows.length,1);assert.equal(rows[0].text,expected);assert.equal(rows[0].locallyRepaired,true);
  assert.deepEqual(rows[0].sources.map(({start,text})=>({start,text})),sources.map(({start,text})=>({start,text})));
  assert.deepEqual(liveCaptionRows(live.segments,false).map(row=>row.text),sources.map(row=>row.text));live.stop();
 }
 const early=[{...sources[0],clean:'还挺讨厌的，今天不是的。'},sources[1]];
 assert.equal(liveCaptionRows(early)[0].text,expected);
 assert.equal(liveCaptionRows([{start:12,text:'我最近并不。'},{start:14,text:'非常认可这个做法。'}])[0].text,'我最近并不非常认可这个做法。');
});
test('native ambiguous negatives, complete answers, questions, speakers and pauses are never locally joined',async()=>{
 const {liveCaptionRows}=await import('./live-transcript-assist.mjs');
 const first={start:22,text:'还挺讨厌的，今天不是。',speaker:0}, second={start:24,text:'特别满意，对今天的工作。',speaker:0};
 const cases=[
  [{start:22,text:'不是。',speaker:0},second],
  [{start:30,text:'你满意吗？',speaker:0},{start:32,text:'我很满意。',speaker:0}],
  [first,{...second,speaker:1}], [first,{...second,start:38}],
  [{start:50,text:'特别满意。',speaker:0},{start:52,text:'对今天的工作。',speaker:0}],
  [{...first,text:'还挺讨厌的，今天不。'},second],
  [{start:70,text:'我不是。',speaker:0},{start:72,text:'很好，我们继续。',speaker:0}],
  [first,{...second,text:'特别好。'}], [first,{...second,text:'特别满意的是昨天。'}],
  [first,{...second,boundary:1}], [{...first,end:22}, {...second,start:25}],
  [{start:20,text:'今天也是你值班吗？'},{start:22,text:'今天不是。'},second]
 ];
 for(const sources of cases)assert.deepEqual(liveCaptionRows(sources).map(row=>row.text),sources.map(row=>row.text));
 const bridge=liveCaptionRows([{...first,text:'我今天不是。',speaker:0},{start:23,text:'特别满意，今天不是。'}, {...second,speaker:1}]);
 assert.equal(bridge.length,2);assert.equal(bridge[1].text,second.text);
});
test('remote group and legacy context project only source and discard extra payload fields',async()=>{
 const context=[{source:'只读上下文',audio:'PRIVATE_AUDIO',path:'/secret',other:{secret:true}}];let captured;
 const chat=async(_route,_instruction,body)=>{captured=body;return {lines:body.lines.map(row=>({id:row.id,text:row.text,...('can_join_previous' in row?{join_previous:false}:{})}))};};
 const options={mode:'analysis',config:{model:'fixture'},chat};
 await assistLiveCaption({lines:[{id:'a',start:1,text:'今天开会',audio:'PRIVATE_AUDIO'}],context},options);
 assert.deepEqual(captured.context,[{source:'只读上下文'}]);assert.ok(!JSON.stringify(captured).includes('PRIVATE_AUDIO'));
 await assistLiveCaption({id:'a',source:'今天开会',context},options);assert.deepEqual(captured.context,[{source:'只读上下文'}]);
});
test('tampered IPC correction reply leaves the source unchanged',async()=>{
 for(const reply of [payload=>({extra:true,lines:payload.lines.map(row=>({id:row.id,clean:'篡改文字',joinPrevious:false}))}),payload=>({lines:payload.lines.map(row=>({id:row.id,clean:'篡改文字',joinPrevious:false,extra:true}))})]) {
  const live=createLiveTranscriptAssist({assist:async payload=>reply(payload)});const segment=live.append({start:1,text:'今天开会'});await tick();assert.equal(segment.clean,'');assert.equal(segment.text,'今天开会');live.stop();
 }
});
