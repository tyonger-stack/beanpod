import test from 'node:test';
import assert from 'node:assert/strict';
import {assistBatches,validateAssistReply,assistTranscript,assistASR,transcriptForAnalysis} from './transcript-assist.mjs';
import {automationDefaults,validatePreferences} from '../cloud/settings.mjs';
const config={provider:'llama',model:'local',fallback:{baseURL:'https://invalid',model:'cloud'}};
const reply=(rows,change=text=>text+'。')=>({lines:rows.map(row=>({...row,text:change(row.text)}))});
test('off default, preference enum and settings persistence validator',()=>{
 assert.equal(automationDefaults.transcriptAssist,'off');
 for(const transcriptAssist of ['off','local','analysis'])assert.doesNotThrow(()=>validatePreferences({transcriptAssist}));
 assert.throws(()=>validatePreferences({transcriptAssist:'cloud'}));
});
test('batches preserve global IDs and enforce serialized UTF8/line caps, skip oversized line',()=>{
 const lines=Array.from({length:40},()=> '汉字'.repeat(70));lines.splice(3,0,'字'.repeat(4000));
 const batches=assistBatches(lines);
 assert.ok(batches.length>1);
 for(const rows of batches){assert.ok(rows.length<=12);assert.ok(Buffer.byteLength(JSON.stringify(rows))<=3200);}
 assert.equal(batches.flat().length,40);assert.ok(!batches.flat().some(row=>row.id===3));assert.equal(batches.flat().at(-1).id,40);
});
test('strict schema and unsafe correction reject the whole batch',()=>{
 const rows=[{id:0,text:'明天支付120元，不改合同。'},{id:1,text:'我们一起再看看。'}];
 assert.deepEqual(validateAssistReply(rows,reply(rows,x=>x)),rows.map(x=>x.text));
 for(const invalid of [null,{lines:[],extra:true},{lines:[{id:0,text:rows[0].text}]},reply(rows,x=>x.replace('120','130')),reply(rows,x=>x.replace('不','')),reply(rows,x=>'以下是修正后的文本'),reply(rows,x=>''),reply(rows,x=>'完全不同的内容已经总结好了。'),{lines:reply(rows).lines.reverse()},{lines:reply(rows).lines.map(x=>({...x,other:1}))}])assert.equal(validateAssistReply(rows,invalid),null);
});
test('local route strips fallback, only relevant vocabulary and lines leave helper; raw and metadata survive',async()=>{
 let calls=0;
 const source={transcript:'今天开会',segments:[{start:1.2,end:3.4,text:'今天开会',speaker:1}],speakers:['甲','乙']};
 const result=await assistASR(source,{mode:'local',config,vocabulary:[{from:'今天',to:'今日'},{from:'无关',to:'私密'}],chat:async(route,instruction,payload)=>{calls++;assert.equal(route.fallback,undefined);assert.deepEqual(Object.keys(payload),['lines','vocabulary']);assert.deepEqual(payload.vocabulary,[{from:'今天',to:'今日'}]);assert.match(instruction,/禁止增加事实/);return reply(payload.lines);}});
 assert.equal(calls,1);assert.equal(result.transcript,source.transcript);assert.deepEqual(result.segments,[{...source.segments[0],clean:'今日开会。'}]);assert.deepEqual(result.speakers,source.speakers);assert.equal(source.segments[0].clean,undefined);
});
test('no-segment ASR keeps real transcript as raw with clean in fallback segment',async()=>{
 const result=await assistASR({transcript:'今天开会',segments:[]},{mode:'analysis',config,chat:async(_,__,p)=>reply(p.lines)});
 assert.deepEqual(result,{transcript:'今天开会',segments:[{start:0,text:'今天开会',clean:'今天开会。'}]});
});
test('off, missing config, nonlocal local route, malformed or failed service keep original',async()=>{
 const lines=['今天开会'];
 for(const options of [{mode:'off'},{mode:'analysis',config:()=>{throw Error('missing');}},{mode:'local',config:{baseURL:'https://invalid',model:'cloud'}},{mode:'analysis',config,chat:async()=>{throw Error('offline');}},{mode:'analysis',config,chat:async()=>({text:'今天开会。'})}])assert.deepEqual(await assistTranscript(lines,{chat:()=>{throw Error('must not call');},...options}),lines);
});
test('hard deadline stops even a service ignoring abort and explicit cancellation propagates',async()=>{
 const hold=setInterval(()=>{},1000);
 try{
 assert.deepEqual(await assistTranscript(['今天开会'],{mode:'local',config,chat:()=>new Promise(()=>{}),timeoutMs:10}),['今天开会']);
 const controller=new AbortController();const error=new Error('user cancelled');
 const running=assistTranscript(['今天开会'],{mode:'local',config,signal:controller.signal,chat:()=>new Promise(()=>{}),timeoutMs:100});
 controller.abort(error);await assert.rejects(running,e=>e===error);
 }finally{clearInterval(hold);}
});
test('real chatJSON HTTP route sends indexed text only and preserves raw ASR',async()=>{
 const {createServer}=await import('node:http');const {chatJSON}=await import('./knowledge.mjs');
 let captured;
 const server=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;captured=JSON.parse(body);const payload=JSON.parse(captured.messages[1].content);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply(payload.lines))}}]}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
 const source={transcript:'今天开会',segments:[{start:2,text:'今天开会',speaker:0}]};
 const result=await assistASR(source,{mode:'analysis',config:{model:'test',baseURL:`http://127.0.0.1:${server.address().port}/v1`},chat:chatJSON});
 assert.equal(result.transcript,source.transcript);assert.equal(result.segments[0].clean,'今天开会。');assert.deepEqual(JSON.parse(captured.messages[1].content),{lines:[{id:0,text:'今天开会'}],vocabulary:[]});
 }finally{await new Promise(resolve=>server.close(resolve));}
});

test('explicit vocabulary applies to accepted and failed assistance without changing raw, and summaries use clean only when enabled',async()=>{
 const source={transcript:'豆苍开会',segments:[{start:7,end:9,text:'豆苍开会',speaker:1}]};
 for(const chat of [async()=>{throw Error('offline');},async(_,__,p)=>reply(p.lines,x=>x),async(_,__,p)=>reply(p.lines)]) {
  const result=await assistASR(source,{mode:'analysis',config,chat,vocabulary:[{from:'豆苍',to:'密盒'}]});
  assert.equal(result.transcript,'豆苍开会');assert.equal(result.segments[0].text,'豆苍开会');assert.match(result.segments[0].clean,/^密盒开会/);
  assert.equal(result.segments[0].start,7);assert.equal(result.segments[0].end,9);assert.equal(result.segments[0].speaker,1);
  assert.equal(transcriptForAnalysis(result,'analysis'),result.segments[0].clean);
  assert.equal(transcriptForAnalysis(result,'off'),'豆苍开会');
 }
 const absent=await assistASR({transcript:'豆苍开会',segments:[]},{mode:'local',config:()=>{throw Error('missing');},vocabulary:[{from:'豆苍',to:'密盒'}]});
 assert.deepEqual(absent,{transcript:'豆苍开会',segments:[{start:0,text:'豆苍开会',clean:'密盒开会'}]});
});
