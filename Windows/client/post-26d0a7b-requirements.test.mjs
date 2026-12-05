import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tidyText } from './stage.mjs';
import { liveCaptionPlan, withWarmupGap } from '../local/long-transcription.mjs';
import { Integrations, larkWindowsAsset } from '../workbench/integrations.mjs';
import { RecordingLibrary } from '../library/index.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';

const here = path.dirname(fileURLToPath(import.meta.url));

async function source(relative) {
  return readFile(path.join(here, relative), 'utf8');
}

test('去语气词：整句只有嗯。时标点一起去掉，并保留正常句号', () => {
  assert.equal(tidyText('嗯。'), '');
  assert.equal(tidyText('嗯，'), '');
  assert.equal(tidyText('嗯。嗯。'), '');
  assert.equal(tidyText('嗯，测试字幕内容。'), '测试字幕内容。');
  assert.equal(tidyText('好的嗯。'), '好的。');
  assert.equal(tidyText('啊！'), '啊！');
});

test('去语气词按钮按下后使用红色样式', async () => {
  const css = await source('stage.css');
  assert.match(css, /#recording-stage #stage-tidy\[aria-pressed=true\][^{]*\{[^}]*background:var\(--stage-red\)/);
});

test('预热空档会强制补上开头，即使短于 8 秒', () => {
  const plan = liveCaptionPlan([
    { start: 5, end: 30, text: '预热后的句子。' },
    { start: 30, end: 55, text: '后面继续讲。' },
  ], 60);
  assert.equal(plan.useLive, true);
  assert.equal(plan.gaps.length, 0);
  const withGap = withWarmupGap(plan, 5, 60);
  assert.equal(withGap.gaps[0].start, 0);
  assert.equal(withGap.gaps[0].end, 5);
  assert.equal(withGap.gaps[0].force, true);
  assert.equal(withWarmupGap(plan, 0.2, 60), plan);
  assert.equal(withWarmupGap({ useLive: false, segments: [], gaps: [] }, 5, 60).useLive, false);
});

test('已有覆盖预热区间的空档时不重复插入', () => {
  const plan = { useLive: true, segments: [{ start: 10, text: '后面' }], gaps: [{ start: 0, end: 10 }] };
  const next = withWarmupGap(plan, 8, 30);
  assert.equal(next.gaps.length, 1);
  assert.equal(next.gaps[0].force, undefined);
});

test('飞书妙记缺少 lark-cli 时只提示未安装', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-req-'));
  try {
    const library = new RecordingLibrary(path.join(dir, 'library'));
    const service = new Integrations(library, path.join(dir, 'state'), {
      run: async () => { throw new Error('未找到 lark-cli。请先安装并将它加入 PATH，然后重新打开密盒助手。'); },
    });
    await assert.rejects(service.minutes(), /还没有安装飞书命令行工具/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('飞书下载安装只接受官方 GitHub release 资源', () => {
  const release = {
    assets: [
      { name: 'lark-cli-1.0.100-windows-amd64.zip', browser_download_url: 'https://github.com/larksuite/cli/releases/download/v1.0.100/lark-cli-1.0.100-windows-amd64.zip' },
      { name: 'lark-cli-1.0.100-windows-amd64.zip', browser_download_url: 'https://evil.example/lark-cli.zip' },
    ],
  };
  assert.equal(larkWindowsAsset(release, 'x64'), release.assets[0].browser_download_url);
  assert.throws(() => larkWindowsAsset({ assets: [release.assets[1]] }, 'x64'), /安装包/);
});

test('转写完成后无纪要会自动整理：手动 cloudAction 与自动队列都接了 analyze', async () => {
  const renderer = await source('renderer.js');
  const workbench = await source('workbench-ui.mjs');
  assert.match(renderer, /转写已完成，正在整理纪要/);
  assert.match(renderer, /runCloud\(id, 'analyze'\)/);
  assert.match(workbench, /正在自动整理/);
  assert.match(workbench, /runCloud\(id, "analyze"\)/);
  assert.match(workbench, /transcriptRunOf\(latest\)/);
});

test('录音保存/导入会显式入队处理，不受 autoProcess 关闭影响', async () => {
  const recording = await source('recording.mjs');
  const workbench = await source('workbench-ui.mjs');
  const renderer = await source('renderer.js');
  assert.match(recording, /process: true/);
  assert.match(renderer, /process: true/);
  assert.match(workbench, /detail\?\.process === true/);
  assert.match(workbench, /detail\?\.textOnly === false/);
  assert.match(workbench, /acceptImported\(item\)/);
  assert.match(workbench, /explicit\.add\(id\)/);
  const integration = await source('integration-ui.mjs');
  const feishu = await source('../workbench/integrations.mjs');
  assert.match(integration, /result\.imported && result\.textOnly === false/);
  assert.match(integration, /process \? \{ process: true \}/);
  assert.match(integration, /event\.process === true \? \{ process: true \}/);
  assert.match(feishu, /imported\.imported !== false && imported\.textOnly === false \? \{ process: true \}/);
});

test('退出时取消转写不把操作已取消当成失败', async () => {
  const main = await source('main.mjs');
  const renderer = await source('renderer.js');
  assert.match(main, /if \(quitting\) return null/);
  assert.match(main, /cloudRequest\?\.abort\(\)/);
  assert.match(renderer, /let leaving = false/);
  assert.match(renderer, /if \(!leaving\) status\(`操作失败：\$\{error\.message\}`\)/);
  assert.match(renderer, /if \(token == null\) return/);
});

test('未分说话人显示区分说话人，已分才显示重新区分说话人', async () => {
  const toolbar = await source('recording-toolbar.mjs');
  assert.match(toolbar, /relabel\.textContent = labeled \? '重新区分说话人' : '区分说话人'/);
  assert.match(toolbar, /labeled \? '重新区分说话人' : '区分说话人'/);
  assert.match(toolbar, /labeled \? '重新区分' : '开始区分'/);
  assert.match(toolbar, /relabel\.hidden = !segmentsReady/);
});

test('录完后区分说话人：实时字幕保存后只要未标注就会调度，不再要求超过 600 秒', async () => {
  const main = await source('main.mjs');
  assert.match(main, /const unlabeled = preferences\.qwenSpeakerDiarization === true && Array\.isArray\(item\.segments\)/);
  assert.match(main, /if \(plan\.useLive && unlabeled\)/);
  assert.doesNotMatch(main, /plan\.useLive && preferences\.qwenSpeakerDiarization === true && Number\(item\.duration\) > longRecordingSeconds/);
});

test('预热期不入实时队列，结束后丢掉半截字幕窗口并跳过预热起点前的片段', async () => {
  const recording = await source('recording.mjs');
  const recorder = await source('pcm-recorder.mjs');
  assert.match(recording, /录音已经开始。字幕还在预热，现在说的话都会留下。/);
  assert.match(recording, /可以说话了。停一下就会出字。/);
  assert.match(recording, /if \(session\.warming \|\| session\.liveEnabled === false/);
  assert.match(recording, /warmupUntil\) && start < session\.warmupUntil - 0\.05\) return/);
  assert.match(recording, /dropPendingCaption/);
  assert.match(recorder, /dropPendingCaption\(\)/);
  assert.doesNotMatch(recording, /正在实时转写…/);
});

test('飞书妙记 UI 在未安装时提供下载安装按钮', async () => {
  const ui = await source('integration-ui.mjs');
  const preload = await source('preload.cjs');
  assert.match(ui, /还没有安装飞书命令行工具/);
  assert.match(ui, /下载安装/);
  assert.match(ui, /installLark/);
  assert.match(ui, /去配置/);
  assert.match(ui, /configureLark/);
  assert.match(ui, /去登录/);
  assert.match(preload, /installLark/);
  assert.match(preload, /configureLark/);
  assert.match(preload, /loginLark/);
});
