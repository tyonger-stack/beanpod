import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveLanguage,translateUI,localizeDialog} from './i18n-core.mjs';
test('native dialog localization preserves item titles, paths and cancellation defaults',()=>{
 const options={title:'彻底删除',message:'彻底删除「我的会议」？',detail:'文字、音频及关联文件都会永久删除，无法恢复。',buttons:['取消','彻底删除'],defaultId:0,cancelId:0,defaultPath:'C:\\会议\\原文.txt'};
 const result=localizeDialog(options,'en','zh-CN');assert.equal(result.title,'Delete permanently');assert.equal(result.message,'Permanently delete "我的会议"?');assert.equal(result.buttons[0],'Cancel');assert.equal(result.defaultPath,options.defaultPath);assert.equal(result.cancelId,0);assert.equal(options.title,'彻底删除');
 assert.equal(resolveLanguage('system','en-US'),'en');assert.equal(resolveLanguage('system','zh-TW'),'zh-Hans');assert.equal(translateUI('设置','zh-Hans','en-US'),'设置');
});
