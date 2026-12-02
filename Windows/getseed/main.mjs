import { mkdtemp, writeFile, rm, readFile, rename, lstat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { filename } from './protocol.mjs';
export function registerGetSeed({ handle, library }) {
  let pending=Promise.resolve();
  async function history(root) {
    const file=path.join(root,'card-imports.json');
    try {
      const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink())throw new Error('Invalid card import history');
      const entries=JSON.parse(await readFile(file,'utf8'));
      if(!Array.isArray(entries)||!entries.every(item=>item&&typeof item.deviceID==='string'&&typeof item.name==='string'&&Number.isInteger(item.id)))throw new Error('Invalid card import history');
      return entries;
    } catch(error) {if(error.code==='ENOENT')return [];throw error;}
  }
  async function remember(record) {
    await library.withLock(async root=>{
      const entries=await history(root);const remaining=entries.filter(item=>item.deviceID!==record.cardDevice||item.name!==record.cardFile);
      remaining.push({deviceID:record.cardDevice,name:record.cardFile,id:record.id});
      const temporary=path.join(root,`.card-imports-${randomUUID()}.tmp`);
      try {await writeFile(temporary,JSON.stringify(remaining),{flag:'wx',mode:0o600});await rename(temporary,path.join(root,'card-imports.json'));}finally{await rm(temporary,{force:true});}
    });
    return record;
  }
  handle('getseed:history',async deviceID=>library.withLock(async root=>{
    if(typeof deviceID!=='string'||deviceID.length>512)throw new Error('Invalid card identity');
    const records=await library.read(root);const saved=(await history(root)).filter(item=>item.deviceID===deviceID);
    const entries=new Map(saved.map(item=>[item.name,{name:item.name,id:item.id,available:records.some(record=>record.id===item.id)}]));
    for(const record of records.filter(item=>item.cardDevice===deviceID))entries.set(record.cardFile,{name:record.cardFile,id:record.id,available:true});
    return [...entries.values()];
  }));
  handle('getseed:import',(bytes,meta)=>{
    const work=pending.catch(()=>{}).then(async()=>{
      if(!meta||typeof meta.deviceID!=='string'||!meta.deviceID||meta.deviceID.length>512)throw new Error('Invalid card identity');
      const name=filename(meta.name);
      if(!(bytes instanceof Uint8Array)||bytes.byteLength<27||bytes.byteLength>128*1024*1024||Buffer.from(bytes.subarray(0,4)).toString()!=='OggS')throw new Error('Invalid card audio');
      if(!Number.isFinite(meta.duration)||meta.duration<0||meta.duration>86400)throw new Error('Invalid card duration');
      const existing=(await library.list()).find(item=>item.cardDevice===meta.deviceID&&item.cardFile===name);if(existing)return remember(existing);
      const directory=await mkdtemp(path.join(os.tmpdir(),'beanpod-card-'));
      try {
        const source=path.join(directory,'recording.ogg');await writeFile(source,bytes,{flag:'wx'});
        return await remember(await library.importAudio(source,{cardDevice:meta.deviceID,cardFile:name,title:name.replace(/\.ogg$/i,''),origin:'得到录音卡',duration:meta.duration,...(Number.isFinite(meta.start)?{recordedAt:meta.start}:{})}));
      } finally {await rm(directory,{recursive:true,force:true});}
    });
    pending=work;return work;
  });
}
