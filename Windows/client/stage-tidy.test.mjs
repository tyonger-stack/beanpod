import test from 'node:test';
import assert from 'node:assert/strict';
import { tidyText } from './stage.mjs';

test('a sentence that is only 嗯。 loses the filler and the punctuation', () => {
  assert.equal(tidyText('嗯。'), '');
  assert.equal(tidyText('嗯，'), '');
  assert.equal(tidyText('呃。'), '');
  assert.equal(tidyText('额。'), '');
  assert.equal(tidyText('嗯。嗯。'), '');
});

test('filler removal keeps punctuation that belongs to the remaining sentence', () => {
  assert.equal(tidyText('嗯，测试字幕内容。'), '测试字幕内容。');
  assert.equal(tidyText('好的嗯。'), '好的。');
  assert.equal(tidyText('我会去。嗯。'), '我会去。');
  assert.equal(tidyText('啊！'), '啊！');
});
