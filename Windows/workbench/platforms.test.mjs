import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mediaURL, platformURL, normalizeMedia, createPlatformResolver } from './platforms.mjs';

test('platform and media URLs reject credentials, local destinations and other services', () => {
  for (const url of ['', undefined, 'file:///etc/passwd', 'blob:https://www.douyin.com/foo', 'https://user:pass@cdn.example/a.mp4', 'https://127.0.0.1/a', 'https://[::1]/a', 'https://localhost/a']) assert.equal(mediaURL(url), null);
  assert.equal(platformURL('douyin', 'https://evil-douyin.com/a'), null);
  assert.equal(platformURL('channels', 'https://yuanbao.tencent.com/'), 'https://yuanbao.tencent.com/');
  assert.equal(platformURL('channels', 'https://yuanbao.tencent.com.evil.test/'), null);
  assert.equal(platformURL('red', 'https://xhslink.com/a'), 'https://xhslink.com/a');
});

test('media candidates preserve title, deduplicate and do not propagate preview tokens or cookies', () => {
  const found = normalizeMedia({ page: 'https://channels.weixin.qq.com/preview?token=secret', title: 'Fixture', candidates: [{url:'//cdn.example/a.mp4'}, {url:'https://cdn.example/a.mp4'}, {url:'https://cdn.example/live.m3u8'}, {url:'blob:foo'}, {url:'https://cdn.example/audio',type:'AudioObject',title:'Episode'}] });
  assert.deepEqual(found, [{url:'https://cdn.example/a.mp4',title:'Fixture',headers:{Referer:'https://channels.weixin.qq.com/'},ext:'mp4'}, {url:'https://cdn.example/audio',title:'Episode',headers:{Referer:'https://channels.weixin.qq.com/'},ext:'m4a'}]);
});

function fixture({snapshot, response = 1, loadError = false} = {}) {
  let win, menu, inspected = 0;
  class Window extends EventEmitter {
    constructor(options) { super(); this.options=options; win=this; this.webContents=new EventEmitter();this.webContents.setWindowOpenHandler=fn=>this.popup=fn;this.webContents.getURL=()=>this.url;this.webContents.executeJavaScript=async()=>{inspected++;return snapshot;}; }
    async loadURL(url) {this.url=url;if(loadError)throw Error('fixture navigation failure');}
    isDestroyed(){return !!this.closed;}
    close(){this.closed=true;this.emit('closed');}
  }
  const electron={BrowserWindow:Window,Menu:{buildFromTemplate(items){menu=items;return{popup(){}};}},dialog:{showMessageBox:async()=>({response})}};
  return {electron,partition:{setPermissionRequestHandler(){}},get win(){return win;},get menu(){return menu;},get inspected(){return inspected;}};
}

test('opt-in gate runs before browser creation', async () => {
  const f=fixture();await assert.rejects(createPlatformResolver('douyin',f.partition,{electron:f.electron})('https://www.douyin.com/video/1'),/同意/);assert.equal(f.win,undefined);
});
test('visible session resolver imports only explicitly selected DOM media and closes window', async()=>{
  const f=fixture({snapshot:{page:'https://www.douyin.com/video/1',title:'Clip',candidates:[{url:'https://cdn.example/1.mp4'},{url:'https://cdn.example/2.mp4'}]},response:2});
  const pending=createPlatformResolver('douyin',f.partition,{consent:true,electron:f.electron})('https://www.douyin.com/video/1');
  assert.equal(f.win.options.webPreferences.session,f.partition);assert.equal(f.inspected,0);f.win.webContents.emit('context-menu');f.menu[0].click();
  assert.equal((await pending).url,'https://cdn.example/2.mp4');assert.equal(f.win.closed,true);
});
test('Channels never submits input link to Yuanbao automatically', async()=>{
  const f=fixture();const pending=createPlatformResolver('channels',f.partition,{consent:true,electron:f.electron})('https://weixin.qq.com/sph/abc');
  assert.equal(f.win.url,'https://weixin.qq.com/sph/abc');f.win.webContents.emit('context-menu');f.menu[1].click();assert.equal(f.win.url,'https://yuanbao.tencent.com/');f.win.close();assert.equal(await pending,null);
});
test('load failure, close and bounded timeout resolve cancellation and destroy window',async()=>{
  for(const loadError of [true,false]){const f=fixture({loadError});const pending=createPlatformResolver('red',f.partition,{consent:true,electron:f.electron,timeoutMs:5})('https://xhslink.com/a');assert.equal(await pending,null);assert.equal(f.win.closed,true);}
});

test('Bilibili and YouTube presets recognize short links while Google login is navigation-only', () => {
  assert.equal(platformURL('bilibili','https://b23.tv/fixture'),'https://b23.tv/fixture');
  assert.equal(platformURL('youtube','https://youtu.be/fixture'),'https://youtu.be/fixture');
  assert.equal(platformURL('youtube','https://accounts.google.com/'),null);
  assert.equal(platformURL('youtube','https://accounts.google.com/',true),'https://accounts.google.com/');
  assert.equal(platformURL('youtube','https://accounts.google.com.evil.test/',true),null);
});
