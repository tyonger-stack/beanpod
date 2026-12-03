import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { RecordingLibrary } from '../library/index.mjs';
import { waitForAppWindow } from './app-window-smoke.mjs';

const root = path.resolve(import.meta.dirname, '..');
const baseline = process.argv.includes('--baseline');
const out = path.resolve(root, '../.omo/evidence/transcript-parity', `${baseline ? 'baseline' : 'run'}-${Date.now()}`);
const libraryPath = path.join(out, 'library');
const profile = path.join(out, 'profile');
await mkdir(profile, { recursive: true });
await writeFile(path.join(profile, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', appearance: 'light', autoProcess: false }));
await writeFile(path.join(profile, 'workbench.json'), JSON.stringify({ welcome: true, http: false, watchClipboard: false }));

const duration = 20;
const wav = Buffer.alloc(44 + duration * 32000);
wav.write('RIFF');
wav.writeUInt32LE(wav.length - 8, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(16000, 24);
wav.writeUInt32LE(32000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(wav.length - 44, 40);
for (let sample = 0; sample < duration * 16000; sample++) {
  wav.writeInt16LE(Math.round(Math.sin(sample / 16) * Math.abs(Math.sin(sample / 6000)) * 1200), 44 + sample * 2);
}
const audioPath = path.join(out, 'sample.wav');
await writeFile(audioPath, wav);
const library = new RecordingLibrary(libraryPath);
const item = await library.importAudio(audioPath, { title: '交付电话确认', duration, origin: 'Windows · 麦克风' });
const other = await library.importNote('请把豆苍的样品准备好。', { title: '另一条资料' });
const long = baseline ? null : await library.importAudio(audioPath, { title: '长录音跟读', duration });
const segments = [
  { start: 0, end: 0.75, text: '嗯，豆苍的样品准备好了。', clean: '豆苍的样品准备好了。', speaker: 0, extra: 'preserve' },
  { start: 2, text: '什么时候确认交付？', speaker: 1 },
  { start: 5, text: '请在周五之前发来清单。', speaker: 0 },
  { start: 9, text: '好的，我先安排发货。', speaker: 1 },
  { start: 14, text: '收到，周五再联系。' },
];
await library.mutate(records => Object.assign(records.find(record => record.id === item.id), {
  summary: '确认样品和交付日期。', transcript: segments.map(segment => segment.text).join('\n'),
  scene: 'call', tags: ['交付', '电话沟通'], segments, speakers: ['张三', '李四'], marks: [2.2],
  translation: { language: 'English', style: '通用', lines: ['The samples are ready.', 'When should we confirm delivery?', 'Send the list by Friday.', 'I will arrange shipping.', 'Talk on Friday.'] },
  rewrites: [{ id: 'df2d9721-9837-4ad7-99e0-e9b4e4443173', name: '语音摘要', text: '**交付**\n\n- 周五确认', date: 800000000 }],
  extra: 'record metadata',
}));
if (long) {
  const lines = Array.from({ length: 36 }, (_, i) => ({ start: i * 0.5, text: '跟读用的第 ' + (i + 1) + ' 句话。' }));
  await library.update(long.id, { segments: lines, transcript: lines.map(line => line.text).join('\n') });
}
let translationCalls = 0;
const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  const prompt = JSON.parse(JSON.parse(body).messages.at(-1).content);
  translationCalls++;
  const lines = prompt.lines.map((_, i) => '测试译文 ' + (i + 1));
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ lines }) } }] }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const app = await electron.launch({
  args: [process.env.BEANPOD_TEST_ASAR || root, '--mute-audio'],
  env: { ...process.env, BEANPOD_USER_DATA_DIR: profile, BEANPOD_LIBRARY_DIR: libraryPath },
});
const observations = [];
let page;
try {
  page = await waitForAppWindow(app);
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === 'beanpod://app/index.html').setSize(1728, 1032);
  });
  await page.waitForFunction(count => window.beanpodUI?.state.items.length === count, long ? 3 : 2);
  await page.evaluate(() => window.beanpodI18n.setLanguage('zh-Hans'));
  await page.click('#show-library');
  await page.locator('#list').getByText('交付电话确认', { exact: true }).click();
  await page.click('#tab-transcript');
  await page.waitForFunction(() => document.querySelector('#player').readyState >= 1);
  if (baseline) {
    assert.equal(await page.locator('#segment-list textarea').count(), segments.length);
    assert.equal(await page.getByRole('button', { name: '这句再听', exact: true }).count(), 0);
    assert.equal(await page.getByLabel('跟着滚动', { exact: true }).count(), 0);
    await page.screenshot({ path: path.join(out, 'transcript.png') });
    await page.click('#play-toggle');
    const advances = await page.waitForFunction(() => document.querySelector('#player').currentTime > 0.2, null, { timeout: 900 }).then(() => true, () => false);
    observations.push({ advances, formRows: segments.length, replay: false, follow: false });
  } else {
    const row = i => page.locator(`#segment-list .transcript-sentence[data-index="${i}"]`);
    const playback = () => page.locator('#player').evaluate(player => ({ time: player.currentTime, paused: player.paused, controls: player.controls }));
    const saved = () => page.waitForFunction(() => !window.beanpodUI.state.saving && !window.beanpodUI.state.dirty);
    const check = async (label, operation) => { await operation(); observations.push(label); console.log(label); };
    await check('日历分组、来源、重点数、原文润色和三种译文显示', async () => {
      assert.match(await page.locator('#list .list-date').first().textContent(), /今天.*3 条.*秒/);
      assert.equal(await page.locator('#filter-origin').isVisible(), true);
      assert.match(await page.locator('#meta').textContent(), /20 秒/);
      assert.equal(await page.locator('#segment-list textarea').count(), 0);
      assert.equal(await row(0).locator('.sentence-text').textContent(), segments[0].clean);
      assert.match(await row(0).locator('.transcript-translation').textContent(), /samples/);
      await page.click('#transcript-display [data-display="translated"]');
      assert.equal(await row(0).locator('.sentence-text').count(), 0);
      await page.click('#transcript-display [data-display="original"]');
      assert.equal(await row(0).locator('.transcript-translation').count(), 0);
      await page.click('[data-version=raw]');
      assert.equal(await row(0).locator('.sentence-text').textContent(), segments[0].text);
      await page.click('[data-version=clean]');
      await page.screenshot({ path: path.join(out, 'transcript-light.png') });
    });
    await check('实际音频推进、逐句切换、单次停止、单句循环和波形跳出循环', async () => {
      await row(0).locator('.sentence-text').click();
      await page.waitForFunction(() => !document.querySelector('#player').paused && document.querySelector('#player').currentTime > 0.2);
      assert.equal((await playback()).controls, false);
      await page.keyboard.press('Alt+ArrowDown');
      await page.waitForFunction(() => document.querySelector('#segment-list [aria-current=true]')?.dataset.index === '1');
      await page.keyboard.press('Alt+ArrowUp');
      await page.waitForFunction(() => document.querySelector('#segment-list [aria-current=true]')?.dataset.index === '0');
      await page.selectOption('#play-speed', '2');
      await page.click('#sentence-replay');
      await page.waitForFunction(() => document.querySelector('#player').paused && Math.abs(document.querySelector('#player').currentTime - 0.75) < 0.15);
      await page.check('#sentence-loop');
      assert.equal((await playback()).paused, true);
      await row(0).locator('.sentence-time').click();
      await page.waitForFunction(() => /第 [2-9] 遍/.test(document.querySelector('#sentence-loop-count').textContent));
      const wave = await page.locator('#play-waveform').boundingBox();
      await page.locator('#play-waveform').click({ position: { x: wave.width * 0.7, y: wave.height / 2 } });
      await page.waitForFunction(() => document.querySelector('#player').currentTime > 12 && !window.beanpodUI.playback.bound);
      await page.uncheck('#sentence-loop');
      await page.locator('.transcript-listen-hint').click();
      await page.keyboard.press('Space');
      assert.equal((await playback()).paused, true);
    });
    await check('新增说话人、改名和取消标记保留已保存的译文', async () => {
      await row(0).locator('.speaker-menu > summary').click();
      await row(0).getByRole('button', { name: '新增说话人', exact: true }).click();
      await saved();
      assert.equal((await library.get(item.id)).segments[0].speaker, 2);
      await row(0).locator('.speaker-menu > summary').click();
      await row(0).getByRole('button', { name: '重命名…', exact: true }).click();
      await page.getByRole('textbox', { name: '说话人名字' }).fill('客户');
      await page.locator('#speaker-name-dialog button[type=submit]').click();
      await saved();
      assert.equal((await library.get(item.id)).speakers[2], '客户');
      await row(0).locator('.speaker-menu > summary').click();
      await row(0).getByRole('button', { name: '取消标记', exact: true }).click();
      await saved();
      const record = await library.get(item.id);
      assert.equal(record.segments[0].speaker, null);
      assert.equal(record.translation.lines.length, 5);
    });
    await check('文字稿修改自动保存，原文与润色分离，修正建议只提取改动词语', async () => {
      await page.click('#transcript-edit');
      await row(0).locator('textarea').fill('豆苍的新版样品准备好了。');
      await page.keyboard.press('Tab');
      await saved();
      assert.equal((await library.get(item.id)).segments[0].clean, '豆苍的新版样品准备好了。');
      assert.equal((await library.get(item.id)).segments[0].text, segments[0].text);
      await page.click('#transcript-edit');
      await page.click('[data-version=raw]');
      await page.click('#transcript-edit');
      await row(0).locator('textarea').fill('嗯，豆仓的样品准备好了。');
      await page.keyboard.press('Enter');
      await saved();
      await page.waitForFunction(() => document.querySelector('.transcript-fix').textContent.includes('「豆苍」改成了「豆仓」'));
      const record = await library.get(item.id);
      assert.equal(record.segments[0].clean, undefined);
      assert.equal(record.segments[0].extra, 'preserve');
      assert.equal(record.translation, undefined);
      await page.click('#transcript-edit');
      await page.getByRole('button', { name: '全部替换并记住', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('#status').textContent.includes('已加入词库'));
      assert.match((await library.get(other.id)).transcript, /豆仓/);
      assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'preferences.json'))).corrections, [{ from: '豆苍', to: '豆仓' }]);
    });
    await check('同时记住两个更正词时保留全部词库条目', async () => {
      await page.evaluate(id => Promise.all([
        window.beanpod.replaceTranscriptWords(id, { from: '误读甲', to: '词语甲', remember: true }),
        window.beanpod.replaceTranscriptWords(id, { from: '误读乙', to: '词语乙', remember: true }),
      ]), item.id);
      const { corrections } = JSON.parse(await readFile(path.join(profile, 'preferences.json')));
      assert.deepEqual(new Map(corrections.map(({ from, to }) => [from, to])), new Map([
        ['豆苍', '豆仓'], ['误读甲', '词语甲'], ['误读乙', '词语乙'],
      ]));
    });
    await check('从文字稿发起真实翻译流程并显示完整分句译文', async () => {
      await page.evaluate(baseURL => window.beanpod.configureCloud({ baseURL, analysisModel: 'fixture', transcriptionModel: 'fixture-asr', timeoutSeconds: 15, key: '' }),
        'http://127.0.0.1:' + server.address().port);
      await page.click('#transcript-translate');
      await page.getByRole('button', { name: '生成译文', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('dialog[open]') && !document.querySelector('#transcript-display').hidden);
      assert.equal((await library.get(item.id)).translation.lines.length, segments.length);
      assert.ok(translationCalls > 0);
      await page.click('#transcript-display [data-display="both"]');
      assert.equal(await row(0).locator('.transcript-translation').textContent(), '测试译文 1');
    });
    await check('标题失焦保存时播放继续，改写支持格式、视频稿和单篇删除', async () => {
      await row(1).locator('.sentence-time').click();
      await page.waitForFunction(() => !document.querySelector('#player').paused && document.querySelector('#player').currentTime > 2.2);
      await page.fill('#title', '交付时间已确认');
      await page.keyboard.press('Tab');
      await saved();
      assert.equal((await library.get(item.id)).title, '交付时间已确认');
      assert.ok((await playback()).time > 2.2);
      await page.click('#tab-rewrite');
      assert.equal(await page.locator('.rewrite-result-text strong').textContent(), '交付');
      await page.getByRole('button', { name: '做成视频', exact: true }).click();
      assert.equal(await page.getByLabel('口播稿', { exact: true }).inputValue(), '**交付**\n\n- 周五确认');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '删除这份改写', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('.rewrite-result'));
      assert.deepEqual((await library.get(item.id)).rewrites, []);
    });
    await check('深色文字稿、跟着滚动和禁用后的滚动位置', async () => {
      await page.emulateMedia({ colorScheme: null });
      const settingsPending = app.waitForEvent('window');
      await page.evaluate(() => window.beanpod.openSettings('general'));
      const settings = await settingsPending;
      const dark = settings.locator('.appearance-tile[data-appearance=dark]');
      await dark.click();
      await settings.waitForFunction(() => document.querySelector('.appearance-tile[data-appearance=dark]')?.getAttribute('aria-pressed') === 'true');
      assert.equal(JSON.parse(await readFile(path.join(profile, 'preferences.json'))).appearance, 'dark');
      await settings.close();
      await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
      await page.click('#tab-transcript');
      const darkColors = await page.evaluate(() => {
        const colors = (selectors, property) => selectors.map(selector => getComputedStyle(document.querySelector(selector))[property]);
        return {
          surfaces: colors(['.list-pane', '.detail-pane', '.editor-heading', '.editor-content', '.player-dock'], 'backgroundColor'),
          text: colors(['#title', '#list strong', '.sentence-text'], 'color'),
        };
      });
      const channels = color => color.match(/\d+/g).slice(0, 3).map(Number);
      assert.ok(darkColors.surfaces.every(color => channels(color).every(channel => channel < 90)), JSON.stringify(darkColors));
      assert.ok(darkColors.text.every(color => channels(color).every(channel => channel > 165)), JSON.stringify(darkColors));
      await page.screenshot({ path: path.join(out, 'transcript-dark.png') });
      await page.locator('#list').getByText('长录音跟读', { exact: true }).click();
      await page.click('#tab-transcript');
      await page.evaluate(() => window.beanpodUI.playback.playAt(16));
      await page.waitForFunction(() => document.querySelector('.editor-content').scrollTop > 120);
      await page.uncheck('#follow-playback');
      await page.evaluate(() => { document.querySelector('.editor-content').scrollTop = 0; });
      await page.evaluate(() => window.beanpodUI.playback.playAt(17));
      await page.waitForFunction(() => document.querySelector('#player').currentTime > 17.2);
      assert.equal(await page.locator('.editor-content').evaluate(node => node.scrollTop), 0);
    });
    await check('无音频笔记保留编辑和翻译入口，隐藏逐句播放', async () => {
      await page.locator('#list').getByText('另一条资料', { exact: true }).click();
      await page.click('#tab-transcript');
      assert.equal(await page.locator('#transcript-listen').isVisible(), false);
      assert.equal(await page.locator('#transcript-edit').isVisible(), true);
      assert.equal(await page.locator('#transcript-translate').isVisible(), true);
    });
  }
  assert.deepEqual(errors, []);
  await writeFile(path.join(out, 'checks.json'), JSON.stringify(observations, null, 2));
  console.log(out, observations);
} catch (error) {
  await page?.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
  await writeFile(path.join(out, 'checks.json'), JSON.stringify({ observations, error: String(error) }, null, 2));
  throw error;
} finally {
  await app.close();
  server.close();
}
