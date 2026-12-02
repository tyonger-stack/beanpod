import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createNotchState, notchBounds, normalizeNotchState, installNotchPanel } from './notch-panel.mjs';
test('native non-notched bounds stay centered at display top including negative origin',()=>{
 const display={bounds:{x:-1920,y:-900,width:1920,height:1080}};
 assert.deepEqual(notchBounds(display,{phase:'idle'}),{x:-1008,y:-900,width:96,height:24});
 assert.deepEqual(notchBounds(display,{phase:'recording'}),{x:-1052,y:-900,width:184,height:24});
 assert.deepEqual(notchBounds(display,{expanded:true}),{x:-1140,y:-900,width:360,height:116});
 assert.deepEqual(notchBounds(display,{feedback:{}}),{x:-1120,y:-900,width:320,height:126});
});
test('hover immediately expands, waits exactly 320ms before collapse, and pin cancels collapse',()=>{
 let now=0;const s=createNotchState({now:()=>now});s.hover(true);assert.equal(s.get().expanded,true);s.hover(false);now=319;s.tick();assert.equal(s.get().expanded,true);now=320;s.tick();assert.equal(s.get().expanded,false);
 s.hover(true);s.hover(false);s.pin();now=1000;s.tick();assert.equal(s.get().expanded,true);assert.equal(s.get().pinned,true);s.outsideClick();assert.equal(s.get().expanded,false);
});
test('start and stop feedback lasts 2700ms and keeps the last elapsed time',()=>{
 let now=0;const s=createNotchState({now:()=>now});s.update({phase:'recording',elapsed:0});assert.equal(s.get().feedback.kind,'started');s.hover(true);assert.equal(s.get().expanded,false);now=2699;s.tick();assert.ok(s.get().feedback);now=2700;s.tick();assert.equal(s.get().feedback,null);
 s.update({phase:'paused',elapsed:48});assert.equal(s.get().feedback,null);s.update({phase:'saving',elapsed:48});s.update({phase:'idle',elapsed:0});assert.deepEqual(s.get().feedback,{kind:'ended',elapsed:48});
 s.visible(false);assert.equal(s.get().feedback,null);s.hover(true);assert.equal(s.get().expanded,false);s.visible(true);assert.equal(s.get().expanded,false);
});
test('external recording snapshot is bounded and malformed phases do not become active',()=>{
 assert.deepEqual(normalizeNotchState({phase:'untrusted',elapsed:-2,level:9,source:'injected',sourceName:'x'.repeat(200),deviceConnected:1,canPause:false}),{phase:'idle',elapsed:0,level:1,source:'auto',sourceName:'x'.repeat(100),deviceConnected:false,withSystem:false,canPause:false,clip:null,job:'',error:''});
});
test('panel remains nonactivating, authenticates its own frame, dispatches enum gestures and persists hide',async()=>{
 const handlers=new Map(),saved=[],commands=[],display={bounds:{x:0,y:0,width:1920,height:1080}};
 class FakeWindow extends EventEmitter{
  constructor(options){super();this.options=options;this.visible=false;this.bounds={x:0,y:0,width:96,height:24};this.webContents=new EventEmitter();this.webContents.mainFrame={url:'beanpod://app/notch.html'};this.webContents.send=()=>{};this.webContents.setWindowOpenHandler=fn=>this.openHandler=fn;}
  setAlwaysOnTop(...v){this.top=v;}setVisibleOnAllWorkspaces(){}setBounds(v){this.bounds=v;}getBounds(){return this.bounds;}isDestroyed(){return Boolean(this.destroyed);}isVisible(){return this.visible;}showInactive(){this.visible=true;}hide(){this.visible=false;}loadURL(url){this.url=url;return Promise.resolve();}destroy(){this.destroyed=true;}
 }
 const screen=new EventEmitter();screen.getPrimaryDisplay=()=>display;screen.getCursorScreenPoint=()=>({x:0,y:800});
 const app=new EventEmitter();const panel=installNotchPanel({BrowserWindow:FakeWindow,screen,app,ipcMain:{handle:(k,v)=>handlers.set(k,v),removeHandler:k=>handlers.delete(k)},mainWindow:()=>({isDestroyed:()=>false,webContents:{send:()=>{},executeJavaScript:async(...args)=>commands.push(args)}}),savePreferences:async patch=>saved.push(patch),pageURL:'beanpod://app/notch.html',preloadPath:'/test/preload.cjs'});
 try{
 const win=panel.getWindow(),event={sender:win.webContents,senderFrame:win.webContents.mainFrame};
 assert.equal(win.options.focusable,false);assert.equal(win.options.webPreferences.sandbox,true);assert.equal(win.visible,true);assert.deepEqual(win.top,[true,'screen-saver']);
 assert.throws(()=>handlers.get('notch:state')({sender:{},senderFrame:{url:win.url}}),/Untrusted/);
 await assert.rejects(handlers.get('notch:action')(event,'arbitrary'),/Invalid/);
 await handlers.get('notch:action')(event,'start');assert.equal(commands.length,1);assert.equal(commands[0][1],true);assert.match(commands[0][0],/beanpod-notch-command/);
 await handlers.get('notch:action')(event,'hide');assert.deepEqual(saved,[{notchPanel:false}]);assert.equal(win.visible,false);
 await panel.setVisible(true);assert.equal(win.visible,true);await handlers.get('notch:action')(event,'pin');app.emit('browser-window-focus',{},{});assert.equal(panel.getState().pinned,false);
 }finally{panel.dispose();}
 assert.equal(handlers.size,0);assert.equal(screen.listenerCount('display-metrics-changed'),0);
});
test('preview changes feedback only and clipboard/job rows extend native height',()=>{
 let now=0;const s=createNotchState({now:()=>now});s.preview(true);assert.equal(s.get().phase,'idle');assert.deepEqual(s.get().feedback,{kind:'started',elapsed:48,preview:true});now=2700;s.tick();assert.equal(s.get().feedback,null);s.preview(false);assert.equal(s.get().feedback.kind,'ended');
 const model=normalizeNotchState({clip:{url:'https://youtu.be/test',platform:'YouTube',title:'测试'},job:'正在导入…'});
 assert.equal(notchBounds({bounds:{x:0,y:0,width:1000}}, {...model,expanded:true}).height,222);
 assert.equal(normalizeNotchState({clip:{url:'javascript:bad'}}).clip,null);
});
