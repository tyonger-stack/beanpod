import { UUID } from './getseed/protocol.mjs';
import { CardSession } from './getseed/session.mjs';
export function installGetSeed({ parent, ui }) {
  const panel=document.createElement('section');panel.className='device-recording';
  panel.innerHTML='<h3>得到 AI 录音卡 · GSC10</h3><p>先断开手机上的连接，再选择 Get- 开头的录音卡。请在卡上按键录音。</p><div class="cloud-actions"><button id="card-connect" type="button">连接录音卡</button><button id="card-disconnect" type="button">断开 / 取消</button><button id="card-refresh" type="button" disabled>刷新列表</button><button id="card-sync" type="button" disabled>下载全部未导入</button></div><p id="card-status" role="status">未连接</p><div id="card-files"></div>';
  parent.append(panel);const $=id=>panel.querySelector('#'+id);
  let device,session,files=[],busy=false,history=new Map(),generation=0;
  const say=text=>{$('card-status').textContent=text;};
  const controls=()=>{for(const id of ['card-refresh','card-sync'])$(id).disabled=!session||busy;$('card-connect').disabled=busy||Boolean(session);for(const b of $('card-files').querySelectorAll('button'))b.disabled=busy;};
  async function run(operation){if(busy)return;busy=true;controls();try{await operation();}catch(error){say(`录音卡操作失败：${error.message}`);}finally{busy=false;controls();}}
  function disconnect(){generation++;session?.disconnect();session=null;device?.gatt?.disconnect();device=null;files=[];history.clear();$('card-files').replaceChildren();say('录音卡已断开');controls();}
  async function list(){files=await session.list();history=new Map((await window.beanpod.cardHistory(device.id)).map(item=>[item.name,item]));draw();say(`${device.name} · ${files.length} 条录音${session.freeKB===null?'':` · 剩余 ${(session.freeKB/1024).toFixed(0)} MB`}`);}
  async function download(file){const token=generation;const selected=device;const bytes=await session.download(file.name);if(token!==generation)throw new Error('连接已变化');const item=await window.beanpod.importCard(bytes,{deviceID:selected.id,name:file.name,start:file.start,duration:file.duration});history.set(file.name,{id:item.id,available:true});await ui.refresh();document.dispatchEvent(new CustomEvent('beanpod-imported',{detail:item}));say(`已导入 ${file.name}，卡上原文件保留。`);draw();}
  function draw(){ $('card-files').replaceChildren();for(const file of files){const row=document.createElement('div');row.className='device-file';const name=document.createElement('span');name.textContent=`${file.name} · ${Math.round(file.duration)} 秒 · ${history.has(file.name)?'已导入':'未导入'}`;const load=document.createElement('button');load.type='button';load.textContent=history.get(file.name)?.available?'打开记录':history.has(file.name)?'重新导入':'下载并导入';load.onclick=()=>history.get(file.name)?.available?ui.action(()=>ui.select(history.get(file.name).id)):run(()=>download(file));const remove=document.createElement('button');remove.type='button';remove.textContent='删除卡上文件…';remove.onclick=()=>{if(!window.confirm(`永久删除录音卡上的「${file.name}」？本机副本会保留。`))return;run(async()=>{await session.delete(file.name);await list();});};row.append(name,load,remove);$('card-files').append(row);}if(!files.length)$('card-files').textContent='卡里没有录音';controls();}
  $('card-connect').onclick=()=>{
    if(busy||session)return;
    const selection=navigator.bluetooth.requestDevice({filters:[{namePrefix:'Get-'}],optionalServices:[UUID.service,'battery_service']});
    run(async()=>{const token=generation;try {const chosen=await selection;if(token!==generation)throw new Error('连接已取消');device=chosen;device.addEventListener('gattserverdisconnected',()=>{if(device===chosen)disconnect();},{once:true});const server=await device.gatt.connect();const service=await server.getPrimaryService(UUID.service);const write=await service.getCharacteristic(UUID.write);const notify=await service.getCharacteristic(UUID.notify);await notify.startNotifications();if(token!==generation){server.disconnect();throw new Error('连接已取消');}
      session=new CardSession({write:async bytes=>{for(let offset=0;offset<bytes.length;offset+=20){const chunk=bytes.slice(offset,offset+20);if(write.properties.writeWithoutResponse)await write.writeValueWithoutResponse(chunk);else await write.writeValueWithResponse(chunk);}},subscribe:listener=>{const handler=event=>listener(new Uint8Array(event.target.value.buffer,event.target.value.byteOffset,event.target.value.byteLength));notify.addEventListener('characteristicvaluechanged',handler);return()=>notify.removeEventListener('characteristicvaluechanged',handler);},onProgress:({received,expected})=>say(`正在下载 ${received} / ${expected} 字节`)});
      await session.initialize();await list();
      const preferences=await window.beanpod.getAutomation();if(preferences.autoDownload)for(const file of files.filter(file=>!history.has(file.name)))await download(file);
      } catch(error) { if(token===generation)disconnect(); throw error; }
    });
  };
  $('card-disconnect').onclick=()=>{window.beanpod.chooseDevice(null).catch(()=>{});disconnect();};
  $('card-refresh').onclick=()=>run(list);
  $('card-sync').onclick=()=>run(async()=>{for(const file of files.filter(file=>!history.has(file.name)))await download(file);});
  window.addEventListener('pagehide',disconnect);return {disconnect};
}
