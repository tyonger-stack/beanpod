export function installXiaomiHIDChooser({session,mainWindow,dialog}){
 const listener=async(event,details,callback)=>{
  event.preventDefault();const win=mainWindow();if(!win||win.isDestroyed()||details.frame!==win.webContents.mainFrame||details.frame?.url!=='beanpod://app/index.html'){callback('');return;}
  const devices=details.deviceList.filter(d=>d.vendorId===0x2717&&d.productId===0x32b8);
  if(!devices.length){callback('');return;}
  try{const answer=await dialog.showMessageBox(win,{type:'question',title:'小米遥控器返回键',message:'允许哪只小米遥控器控制返回？',detail:'仅处理所选遥控器的返回键。系统保留的键盘报告可能无法访问。',buttons:['取消',...devices.map(d=>d.name||d.productName||'小米遥控器')],defaultId:0,cancelId:0});callback(devices[answer.response-1]?.deviceId||'');}catch{callback('');}
 };
 session.on('select-hid-device',listener);return()=>session.removeListener('select-hid-device',listener);
}
