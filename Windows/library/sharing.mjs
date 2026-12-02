import path from 'node:path';
import { promises as fs } from 'node:fs';
import {randomUUID} from 'node:crypto';

export async function sharesDictation(library){
  try{return JSON.parse(await fs.readFile(path.join(await library.root(),'.assistant-sharing.json'),'utf8')).dictation===true;}
  catch{return false;}
}
export async function setDictationSharing(library,enabled){
  if(typeof enabled!=='boolean')throw new Error('无效的共享设置。');
  return library.withLock(async root=>{
    const target=path.join(root,'.assistant-sharing.json'),tmp=target+'.'+randomUUID()+'.tmp';
    try{await fs.writeFile(tmp,JSON.stringify({dictation:enabled}),{flag:'wx',mode:0o600});await fs.rename(tmp,target);}
    finally{await fs.rm(tmp,{force:true});}
    return enabled;
  });
}
