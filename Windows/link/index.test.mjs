import test from 'node:test';
import assert from 'node:assert/strict';
import {validateLink,sharedLinks} from './index.mjs';
test('share text uses native platform domains and handles Chinese punctuation and repeated links',()=>{
  assert.deepEqual(sharedLinks('分享：https://t.co/a。再看 https://t.co/a, https://v.chenzhongtech.com/b！'),[{url:'https://t.co/a',platform:'X'},{url:'https://v.chenzhongtech.com/b',platform:'快手'}]);
  assert.equal(sharedLinks('https://notyoutube.com/video')[0].platform,undefined);
});
test('accept HTTP media and reject local files, subprocess syntax and embedded credentials',()=>{
  assert.equal(validateLink('https://example.com/programme?episode=1'),'https://example.com/programme?episode=1');
  for (const invalid of ['file:///etc/passwd','data:text/plain,test','ssh://localhost/host','https://u:p@example.com','  https://example.com','https://example.com/\nargs']) assert.throws(()=>validateLink(invalid));
});
