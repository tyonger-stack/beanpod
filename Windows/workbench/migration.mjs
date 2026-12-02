import path from 'node:path';
import { constants,promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { convertAudio } from './media.mjs';

export async function exportMacLibrary(library,parent) {
  const root=await library.root(),destination=await fs.realpath(parent);
  if(destination===root||destination.startsWith(root+path.sep))throw new Error('请选择资料库以外的目录。');
  const staging=await fs.mkdtemp(path.join(destination,'.beanpod-export-'));
  const target=path.join(destination,'Beanpod-'+new Date().toISOString().slice(0,10)+'-'+randomUUID().slice(0,8));
  try {
    const {records,conversions}=await library.withLock(async locked=>{
      const records=await library.read(locked), conversions=[];
      const entries=await fs.readdir(locked,{withFileTypes:true});
      const ids=new Map(records.map(r=>[r.id,r]));
      const copy=async(name,dest=name)=>{
        if(path.basename(name)!==name)throw new Error('资料文件路径无效。');
        const source=path.join(locked,name);if(!(await fs.lstat(source)).isFile())throw new Error('资料文件无效。');
        await fs.copyFile(source,path.join(staging,dest),constants.COPYFILE_EXCL);
      };
      for(const row of records){
        if(row.textOnly||!row.downloaded)continue;
        const source=await library.audioPath(row.id),name=path.basename(source);
        if(path.extname(name).toLowerCase()==='.wav')await copy(name,row.id+'.wav');
        else {const input='import-'+row.id+path.extname(name);await copy(name,input);conversions.push({input,id:row.id});}
        delete row.audioFile;
      }
      for(const entry of entries){
        const id=Number(entry.name.match(/^(\d+)(?:\.video\.|-video-|\.thumb\.)/)?.[1]);
        if(entry.isFile()&&(entry.name==='projects.json'||ids.has(id)))await copy(entry.name);
      }
      return {records,conversions};
    });
    for(const {id,input} of conversions){
      const audio=path.join(staging,id+'.wav');
      await convertAudio(path.join(staging,input),audio,'wav');
      await fs.rm(path.join(staging,input));records.find(row=>row.id===id).size=(await fs.stat(audio)).size;
    }
    await fs.writeFile(path.join(staging,'library.json'),JSON.stringify(records,null,2)+'\n',{flag:'wx'});
    await fs.rename(staging,target);return target;
  } catch(e){await fs.rm(staging,{force:true,recursive:true});throw e;}
}
