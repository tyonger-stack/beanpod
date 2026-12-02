const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('notch',Object.freeze({
 state:()=>ipcRenderer.invoke('notch:state'),
 action:(action,value)=>ipcRenderer.invoke('notch:action',action,value),
 onChange:callback=>{const listener=(_event,state)=>callback(state);ipcRenderer.on('notch:changed',listener);return()=>ipcRenderer.removeListener('notch:changed',listener);},
}));
