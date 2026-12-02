import {open,mkdtemp,rm,stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {convertAudio} from '../workbench/media.mjs';
const cache=new Map();
export async function pcmPeaks(file,bins=256) {
  const handle=await open(file,'r');
  try {
    const info=await handle.stat();const header=Buffer.alloc(12);await handle.read(header,0,12,0);
    if(header.toString('ascii',0,4)!=='RIFF'||header.toString('ascii',8)!=='WAVE')throw new Error('Not PCM WAV');
    let position=12,format,data;
    while(position+8<=info.size){const chunk=Buffer.alloc(8);await handle.read(chunk,0,8,position);const size=chunk.readUInt32LE(4);if(position+8+size>info.size)throw new Error('Truncated WAV');const name=chunk.toString('ascii',0,4);if(name==='fmt '&&size>=16){const bytes=Buffer.alloc(16);await handle.read(bytes,0,16,position+8);format={code:bytes.readUInt16LE(0),channels:bytes.readUInt16LE(2),rate:bytes.readUInt32LE(4),align:bytes.readUInt16LE(12),bits:bytes.readUInt16LE(14)};}if(name==='data')data={offset:position+8,size};position+=8+size+(size%2);}
    if(!format||!data||format.code!==1||format.bits!==16||format.channels<1||format.channels>8||format.align!==format.channels*2||!format.rate)throw new Error('Unsupported PCM WAV');
    const frames=Math.floor(data.size/format.align);if(!frames)throw new Error('Empty audio');const peaks=Array(bins).fill(0);const block=Buffer.alloc(Math.floor(65536/format.align)*format.align);let frame=0;
    while(frame<frames){const requested=Math.min(block.length,(frames-frame)*format.align);const {bytesRead}=await handle.read(block,0,requested,data.offset+frame*format.align);if(bytesRead!==requested)throw new Error('Truncated audio');for(let offset=0;offset<bytesRead;offset+=format.align,frame++){const bucket=Math.min(bins-1,Math.floor(frame*bins/frames));for(let channel=0;channel<format.channels;channel++)peaks[bucket]=Math.max(peaks[bucket],Math.abs(block.readInt16LE(offset+channel*2))/32768);}}
    return {duration:frames/format.rate,peaks};
  }finally{await handle.close();}
}
export async function audioWaveform(file){
  const info=await stat(file);const key=`${file}:${info.size}:${info.mtimeMs}`;
  if(cache.has(key))return cache.get(key);
  const result=(async()=>{try{return await pcmPeaks(file);}catch{const dir=await mkdtemp(path.join(os.tmpdir(),'beanpod-wave-'));try{const wav=path.join(dir,'audio.wav');await convertAudio(file,wav,'wav',{timeout:120000});return await pcmPeaks(wav);}finally{await rm(dir,{recursive:true,force:true});}}})();
  cache.set(key,result);if(cache.size>128)cache.delete(cache.keys().next().value);try{return await result;}catch(error){cache.delete(key);throw error;}
}
