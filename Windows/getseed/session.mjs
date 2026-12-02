import { CMD, Reassembler, Download, frame, listFrame, downloadFrame, timeFrame, parseList, number, filename } from './protocol.mjs';
export class CardSession {
  constructor({write,subscribe,timeout=20000,onProgress=()=>{}}) {this.write=write;this.unsubscribe=subscribe(bytes=>this.receive(bytes));this.timeout=timeout;this.onProgress=onProgress;this.parser=new Reassembler();this.pending=null;this.busy=false;this.freeKB=null;}
  receive(bytes) {for(const message of this.parser.feed(bytes)){if(message.cmd===CMD.storage)this.freeKB=number(message.body.subarray(4));if(this.pending)this.pending.receive(message);}}
  async run(operation) {if(this.busy)throw new Error('录音卡正在处理其他操作');this.busy=true;try{return await operation();}finally{this.busy=false;}}
  request(bytes, receive) {
    if(this.pending)throw new Error('Card request already pending');
    return new Promise((resolve, reject) => {
      let timer, finished = false;
      const finish = (error, value) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        this.pending = null;
        error ? reject(error) : resolve(value);
      };
      const reset = () => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(new Error('录音卡响应超时，原文件仍保留在卡里')), this.timeout);
      };
      this.pending = {
        reject: error => finish(error),
        receive: message => {
          try {
            const result = receive(message);
            if (result !== undefined) finish(null, result);
            else reset();
          } catch (error) { finish(error); }
        }
      };
      reset();
      Promise.resolve().then(() => { if (!finished) return this.write(bytes); }).catch(error => finish(error));
    });
  }
  async initialize() {await this.write(timeFrame());await this.write(frame(CMD.storage));return this.list();}
  async list() {return this.run(async()=>{const files=[];const names=new Set();for(let page=1;page<=200;page++){const rows=await this.request(listFrame(page),message=>message.cmd===CMD.list?parseList(new TextDecoder().decode(message.body)):undefined);const fresh=rows.filter(row=>!names.has(row.name));for(const row of fresh){files.push(row);names.add(row.name);}if(rows.length<5||!fresh.length)return files;}throw new Error('录音卡列表超过分页上限');});}
  async download(name) {return this.run(async()=>{const job=new Download(name);return this.request(downloadFrame(name),message=>{if(![CMD.fileSize,CMD.data,CMD.done,CMD.error].includes(message.cmd))return;job.add(message);this.onProgress({name,received:job.received,expected:job.expected});if(job.finished){if(!job.complete)throw new Error('录音没有传完整，请重试');if(new TextDecoder().decode(job.data.subarray(0,4))!=='OggS')throw new Error('录音格式不是 Ogg');return job.data;}});});}
  async delete(name) {return this.run(()=>this.request(frame(CMD.delete,new TextEncoder().encode(filename(name))),message=>{if(message.cmd===CMD.delete){if(message.body[0]!==1)throw new Error('录音卡拒绝删除');return true;}}));}
  disconnect() {this.pending?.reject(new Error('录音卡已断开'));this.unsubscribe?.();}
}
