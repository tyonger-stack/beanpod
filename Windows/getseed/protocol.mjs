export const UUID = { service:'00009100-0000-1000-8000-57616c6b697a', write:'00009101-0000-1000-8000-57616c6b697a', notify:'00009102-0000-1000-8000-57616c6b697a' };
export const CMD = { status:0x50,storage:0x42,list:0x43,delete:0x44,online:0x140,download:0x145,syncTime:0x146,fileSize:0x245,data:0x345,done:0x445,error:0x545 };
export function crc32(bytes) { let crc=0xffffffff; for(const byte of bytes) { crc ^= byte; for(let bit=0;bit<8;bit++) crc=crc&1 ? 0xedb88320^(crc>>>1) : crc>>>1; } return (crc^0xffffffff)>>>0; }
export function frame(command, body = new Uint8Array()) {
  if (!Object.values(CMD).includes(command)) throw new Error('Unsupported card command');
  if(body.length>65535) throw new Error('Frame body too large');
  const bytes=new Uint8Array(12+body.length); bytes.fill(0xfc,0,4);const view=new DataView(bytes.buffer); view.setUint16(4,command,true);view.setUint16(6,body.length,true); bytes.set(body,8);view.setUint32(8+body.length,crc32(bytes.subarray(0,8+body.length)),true);return bytes;
}
export function u32(value) {const bytes=new Uint8Array(4);new DataView(bytes.buffer).setUint32(0,value,true);return bytes;}
export function number(bytes) {return bytes.length>=4 ? new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(0,true) : null;}
export function filename(value) { if(typeof value!=='string'||!value||value.length>240||/[\\/\x00-\x1f]/.test(value)||!value.toLowerCase().endsWith('.ogg')) throw new Error('Invalid card filename');return value; }
export function listFrame(page=1) {if(!Number.isInteger(page)||page<1||page>200) throw new Error('Invalid page');return frame(CMD.list,new Uint8Array([...u32(page),...u32(5)]));}
export function downloadFrame(name) {return frame(CMD.download,new Uint8Array([0,0,0,0,...new TextEncoder().encode(filename(name))]));}
export function timeFrame(date=new Date()) { const values=[date.getFullYear(),date.getMonth()+1,date.getDate(),date.getHours(),date.getMinutes(),date.getSeconds()];return frame(CMD.syncTime,new TextEncoder().encode(values.map((value,index)=>String(value).padStart(index?2:4,'0')).join(''))); }
export class Reassembler {
  buffer=new Uint8Array();
  feed(bytes) {
    this.buffer=new Uint8Array([...this.buffer,...bytes]);const result=[];
    while(this.buffer.length>=8) {
      let start=0;while(start+4<=this.buffer.length&&!this.buffer.subarray(start,start+4).every(v=>v===0xfc))start++;
      if(start+4>this.buffer.length){this.buffer=this.buffer.slice(-3);break;}
      this.buffer=this.buffer.slice(start);if(this.buffer.length<8)break;
      const view=new DataView(this.buffer.buffer,this.buffer.byteOffset);const length=view.getUint16(6,true);if(this.buffer.length<length+12)break;
      const expected=view.getUint32(8+length,true); if(crc32(this.buffer.subarray(0,8+length))!==expected) {this.buffer=this.buffer.slice(1);continue;}
      result.push({cmd:view.getUint16(4,true),body:this.buffer.slice(8,8+length)});this.buffer=this.buffer.slice(length+12);
    }
    if(this.buffer.length>65547)this.buffer=new Uint8Array();return result;
  }
}
function dateFrom(text) {let values=text.match(/\d+/g);if(!values)return null;if(values.length===1&&values[0].length===14){const s=values[0];values=[s.slice(0,4),s.slice(4,6),s.slice(6,8),s.slice(8,10),s.slice(10,12),s.slice(12,14)];}if(values.length<6||+values[0]<2000||+values[0]>2100)return null;const d=new Date(+values[0],+values[1]-1,+values[2],+values[3],+values[4],+values[5]);return Number.isFinite(+d)?+d:null;}
export function parseList(text) {return text.split(';').flatMap(row=>{const fields=row.split(',').map(s=>s.trim());if(fields.length<4)return [];try{filename(fields[1]);}catch{return [];}const size=Number(fields[3]);if(!Number.isSafeInteger(size)||size<0||size>128*1024*1024)return [];const start=dateFrom(fields[1]),end=dateFrom(fields[2]);return [{index:Number(fields[0])||0,name:fields[1],size,start,end,duration:start&&end>start?(end-start)/1000:size/4500}];});}
export class Download {
  expected=0; data=new Uint8Array(); ranges=[]; finished=false; failed=false;
  constructor(name) {this.name=filename(name);}
  add({cmd,body}) {
    if(cmd===CMD.error) {this.failed=true;this.finished=true;return;}
    if(cmd===CMD.fileSize) {const size=number(body);if(!size||size>128*1024*1024)throw new Error('Invalid card file size');if(this.expected&&this.expected!==size)throw new Error('Card file size changed');this.expected=size;this.data=new Uint8Array(size);this.ranges=[];}
    if(cmd===CMD.data) {
      const end=number(body),start=end-(body.length-4);if(!this.expected||body.length<=4||start<0||end>this.expected)throw new Error('Invalid card chunk');this.data.set(body.subarray(4),start);this.ranges.push([start,end]);this.ranges.sort((a,b)=>a[0]-b[0]);const merged=[];for(const range of this.ranges){const last=merged.at(-1);if(last&&range[0]<=last[1])last[1]=Math.max(last[1],range[1]);else merged.push([...range]);}this.ranges=merged;
    }
    if(cmd===CMD.done)this.finished=true;
  }
  get received(){return this.ranges.reduce((sum,[start,end])=>sum+end-start,0);}
  get complete(){return !this.failed&&this.expected>0&&this.received===this.expected;}
}
