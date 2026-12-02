import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const chrome = await readFile(new URL('./window-chrome.mjs', import.meta.url), 'utf8');

function renderChrome(platform, pathname) {
  const controls = [];
  const actions = [];
  const document = {
    documentElement: { dataset: {} },
    querySelector: () => ({ append: control => controls.push(control) }),
    createElement: () => ({
      dataset: {}, attributes: {}, handlers: {},
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, handler) { this.handlers[name] = handler; },
    }),
  };
  vm.runInNewContext(chrome, {
    document, location: { pathname },
    window: { beanpod: { platform, windowAction: action => actions.push(action) } },
  });
  return { document, controls, actions };
}

for (const platform of ['win32', 'darwin']) {
  for (const page of ['index.html', 'settings.html']) {
    test(`${platform} ${page} relies on native caption controls`, () => {
      const result = renderChrome(platform, '/' + page);
      assert.equal(result.document.documentElement.dataset.host, platform);
      assert.equal(result.controls.length, 0);
      assert.deepEqual(result.actions, []);
    });
  }
}

test('frameless fallback controls still dispatch window actions', () => {
  const result = renderChrome('linux', '/index.html');
  assert.equal(result.controls.length, 3);
  for (const button of result.controls) button.handlers.click();
  assert.deepEqual(result.actions, ['close', 'minimize', 'zoom']);
});
