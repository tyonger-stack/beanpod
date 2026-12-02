const vendorId=0x2717,productId=0x32b8;
export class XiaomiBackPress {
 held=false;
 receive(reportId,bytes,canNavigate){
  if(reportId!==1)return false;const offset=bytes.length===6?0:bytes.length===7&&bytes[0]===1?1:-1;if(offset<0)return false;let back=false;
  for(let i=offset;i<bytes.length;i+=2){const usage=bytes[i]|bytes[i+1]<<8;if(usage!==0&&(usage<4||usage>0xfe))return false;if(usage===0xf1)back=true;}
  const pressed=back&&!this.held&&canNavigate;this.held=back;return pressed;
 }
}
export class XiaomiBackButton {
 constructor({hid=navigator.hid,onBack,canNavigate=()=>document.hasFocus()}){Object.assign(this,{hid,onBack,canNavigate});}
 async connect(){
  if(!this.hid)throw new Error('此系统没有 WebHID，遥控器返回键不可用；可用 Escape 返回。');
  await this.close();const devices=await this.hid.requestDevice({filters:[{vendorId,productId}]});
  const matches=devices.filter(d=>d.vendorId===vendorId&&d.productId===productId);if(matches.length!==1)throw new Error('请选择一只小米遥控器。');
  const device=matches[0],available=device.collections?.some(c=>!(c.usagePage===1&&[1,2,6,7].includes(c.usage))&&c.inputReports?.some(r=>r.reportId===1));
  if(!available)throw new Error('系统保留了这只遥控器的键盘报告，WebHID 无法读取返回键；可用 Escape 返回。');
  await device.open();this.device=device;const state=new XiaomiBackPress();this.listener=event=>{if(event.device!==device||device.vendorId!==vendorId||device.productId!==productId)return;const data=event.data;if(state.receive(event.reportId,new Uint8Array(data.buffer,data.byteOffset,data.byteLength),this.canNavigate()))this.onBack();};device.addEventListener('inputreport',this.listener);return true;
 }
 async close(){const device=this.device;this.device=null;if(device){device.removeEventListener('inputreport',this.listener);if(device.opened)await device.close();}}
}
