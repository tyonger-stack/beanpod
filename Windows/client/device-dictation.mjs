import { mkdtemp, writeFile, readFile, rm, stat, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { findTool, runTool } from '../workbench/tools.mjs';
export async function decodeDictationOgg(ogg) {
  if (!(ogg instanceof Uint8Array) || ogg.byteLength > 16 * 1024 * 1024) throw new Error('设备语音超过五分钟限制');
  const dir = await mkdtemp(path.join(os.tmpdir(),'beanpod-device-dictation-'));
  try {
    const input=path.join(dir,'input.ogg'),output=path.join(dir,'output.wav');await writeFile(input,ogg);
    await runTool(await findTool('ffmpeg'),['-nostdin','-y','-i',input,'-t','300','-ar','16000','-ac','1','-c:a','pcm_s16le',output],{timeout:60000});
    if((await stat(output)).size>10*1024*1024)throw new Error('设备音频过大');
    return new Uint8Array(await readFile(output));
  } finally { await rm(dir,{recursive:true,force:true}); }
}
export class DeviceDictation {
  constructor({ decode = decodeDictationOgg, stateFile } = {}) {
    this.decode=decode;this.stateFile=stateFile;this.active=null;this.excluded=new Set();
    this.ready=this.load().catch(error=>{this.loadError=error;});
  }
  async load(){
    if(!this.stateFile)return;
    try{const keys=JSON.parse(await readFile(this.stateFile,'utf8'));if(!Array.isArray(keys)||keys.some(key=>typeof key!=='string'||key.length>1024))throw new Error('设备语音排除记录损坏，已暂停下载');this.excluded=new Set(keys);}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  async ensureReady(){await this.ready;if(this.loadError)throw this.loadError;}
  async persist(){
    if(!this.stateFile)return;
    await mkdir(path.dirname(this.stateFile),{recursive:true});
    const temporary=this.stateFile+'.tmp';await writeFile(temporary,JSON.stringify([...this.excluded]),{mode:0o600});await rename(temporary,this.stateFile);
  }
  key(device,id) { return `${device}:${id}`; }
  owns(device,id) { return this.excluded.has(this.key(device,id)); }
  validate(token) { if(typeof token!=='string'||!/^[a-zA-Z0-9-]{16,128}$/.test(token))throw new Error('无效语音会话'); }
  async begin(token,current,device,check=()=>{}) {
    await this.ensureReady();
    this.validate(token);if(this.active)throw new Error('设备语音输入尚未结束');
    if(!device||current.state!=='ready'||current.recordingState!=='idle')throw new Error('请连接空闲密盒，已有录音不会被接管');
    const before=await current.listFiles();check();if(!before.complete||before.activeFileID)throw new Error('设备已有录音或列表不完整');
    const owner={token,device,id:null,before:new Set(before.files.map(x=>x.id))};this.active=owner;
    await current.stopLive();await current.startRecording();check();
    const after=await current.listFiles();check();
    if(!after.complete||!after.activeFileID||owner.before.has(after.activeFileID))throw new Error('无法确认新录音编号，设备数据已保留');
    owner.id=after.activeFileID;this.excluded.add(this.key(device,owner.id));await this.persist();check();
    return {token,device,fileID:owner.id};
  }
  owner(token,current,device) {
    this.validate(token);const owner=this.active;
    if(!owner||owner.token!==token||owner.device!==device||current.state!=='ready')throw new Error('设备或语音会话已改变，请重新连接原设备后重试');
    return owner;
  }
  async stopOwned(owner,current,check) {
    let listing=await current.listFiles();check();
    if(!listing.complete)throw new Error('设备列表不完整，录音已保留');
    if(!owner.id)throw new Error('未能确认录音归属，请在设备上手动结束；不会删除任何录音');
    if(listing.activeFileID && listing.activeFileID!==owner.id)throw new Error('设备正在录制另一条内容，未操作');
    if(listing.activeFileID===owner.id){await current.stopRecording();check();listing=await current.listFiles();check();}
    if(listing.activeFileID)throw new Error('设备尚未结束录音，请重试');
    return listing;
  }
  async finish(token,current,device,check=()=>{}) {
    const owner=this.owner(token,current,device),listing=await this.stopOwned(owner,current,check),file=listing.files.find(x=>x.id===owner.id);
    if(!file)throw new Error('这条临时录音已不在原设备上');
    if(file.duration>300||file.audioBytes>2400000)throw new Error('设备语音超过五分钟限制，录音已保留');
    const audio=await current.downloadFile(owner.id,{audioBytes:file.audioBytes});check();const bytes=await this.decode(audio.ogg);check();
    let preserved=false;try{await current.deleteFile(owner.id);check();}catch{preserved=true;}
    this.active=null;return {token,bytes,duration:file.duration,source:'d3200',preserved};
  }
  async cancel(token,current,device,check=()=>{}) {
    const owner=this.owner(token,current,device);
    if(!owner.id){this.active=null;return {cancelled:true,preserved:true};}
    const listing=await this.stopOwned(owner,current,check);
    if(listing.files.some(x=>x.id===owner.id)){await current.deleteFile(owner.id);check();}
    this.active=null;return {cancelled:true,preserved:false};
  }
}
