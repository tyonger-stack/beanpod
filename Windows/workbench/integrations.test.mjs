import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Integrations, parseMinute, cleanFeishuTranscript, runLark, larkWindowsAsset, larkVerificationUrl, larkNeedsLogin, configureLark, loginLark } from './integrations.mjs';
import { RecordingLibrary } from '../library/index.mjs';

async function setup(t, run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-integrations-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const library = new RecordingLibrary(path.join(dir, 'library'));
  return { dir, library, service: new Integrations(library, path.join(dir, 'state'), { run }) };
}
test('Feishu imports transcript when audio scope denied and persists duplicate guard', async t => {
  let downloads = 0;
  const run = async (args, options) => {
    if (args.includes('+search')) return { data: { items: [{ token: 'minute_1', display_info: '会议', meta_data: { description: '时长: 1 分 2 秒' } }] } };
    if (args.includes('+download')) { downloads++; return { error: { subtype: 'missing_scope' } }; }
    assert.ok(args.includes('--transcript')); await writeFile(path.join(options.cwd, 'transcript.txt'), 'header\nSpeaker 1 00:00:02.770\n会议正文'); return { data: {} };
  };
  const { dir, library, service } = await setup(t, run);
  const items = await service.minutes(); assert.equal(items[0].duration, 62);
  const first = await service.pullMinute('minute_1'); assert.equal(first.textOnly, true);
  assert.equal((await library.get(first.id)).transcript, 'Speaker 1：会议正文');
  const restored = new Integrations(library, path.join(dir, 'state'), { run });
  await restored.minutes(); const duplicate = await restored.pullMinute('minute_1'); assert.equal(duplicate.imported, false); assert.equal(downloads, 1);
  assert.equal((await library.list()).length, 1);
});
test('Feishu audio branch preserves origin and uses supplied audio file', async t => {
  const run = async (args, options) => {
    if (args.includes('+search')) return { data: { items: [{ token: 'audio_1', display_info: '音频' }] } };
    await writeFile(path.join(options.cwd, 'audio.wav'), Buffer.from('RIFF audio fixture')); return { data: {} };
  };
  const { library, service } = await setup(t, run); await service.minutes();
  const result = await service.pullMinute('audio_1'); assert.equal(result.textOnly, false);
  assert.equal((await library.get(result.id)).origin, '飞书妙记'); assert.ok(await library.audioPath(result.id));
});
test('video job protocol reports quote, progress and imports a delivered fixture exactly once', async t => {
  const { library, service } = await setup(t);
  const record = await library.importNote('测试口播正文', { title: '口播' });
  const job = await service.video(record.id, { style: 'premium', ratio: '9:16', host: 'host_123' });
  assert.equal(await readFile(path.join(job.folder, 'source.md'), 'utf8'), '测试口播正文');
  const brief = JSON.parse(await readFile(path.join(job.folder, 'brief.json'), 'utf8'));
  assert.equal(brief.host.reference, 'material:host_123'); assert.equal(brief.aspect_ratio, '9:16');
  assert.equal((await library.get(record.id)).videos, undefined);
  assert.equal((await service.jobs())[0].phase, 'waiting');
  await writeFile(path.join(job.folder, 'quote.json'), JSON.stringify({ credits: 10 })); assert.equal((await service.jobs())[0].phase, 'quoted');
  await writeFile(path.join(job.folder, 'progress.json'), JSON.stringify({ index: 2, detail: '检查拼接' })); assert.equal((await service.jobs())[0].phase, 'producing');
  await mkdir(path.join(job.folder, 'out')); await writeFile(path.join(job.folder, 'out/final.mp4'), 'MP4 protocol fixture');
  await writeFile(path.join(job.folder, 'result.json'), JSON.stringify({ video: 'out/final.mp4', seconds: 10, credits_spent: 9 }));
  assert.equal((await service.jobs())[0].phase, 'finished'); await service.jobs();
  const saved = await library.get(record.id); assert.equal(saved.videos.length, 1); assert.equal(saved.videos[0].credits, 9);
  assert.ok(saved.videos[0].file.startsWith(record.id+'-video-'));
  assert.equal(await readFile(path.join(library.rootDir, saved.videos[0].file), 'utf8'), 'MP4 protocol fixture');
});
test('video delivery rejects paths outside job folder', async t => {
  const { library, service } = await setup(t); const item = await library.importNote('text');
  const job = await service.video(item.id, { style: 'variety', ratio: '16:9', host: 'host' });
  await writeFile(path.join(job.folder, 'result.json'), JSON.stringify({ video: '../../secret.mp4' }));
  await assert.rejects(service.jobs(), /工程目录/);
});
test('CLI runner handles JSON stdout and failure without shell interpolation', async () => {
  const result = await runLark(['-e', 'console.log(JSON.stringify({data:{ok:true}}))'], { executable: process.execPath });
  assert.equal(result.data.ok, true);
  await assert.rejects(runLark(['-e', 'process.exit(1)'], { executable: process.execPath }), /失败/);
  assert.equal(parseMinute({ token: '../bad' }), null);
  assert.equal(cleanFeishuTranscript('plain text'), 'plain text');
});
test('Feishu automatic sync records first baseline then imports only newly appearing minutes',async t=>{let tokens=['old'];const run=async(args,options)=>{if(args.includes('+search'))return {data:{items:tokens.map(token=>({token,display_info:token}))}};if(args.includes('+download'))return {error:{subtype:'missing_scope'}};await writeFile(path.join(options.cwd,'text.txt'),'source transcript');return {data:{}};};const {library,service}=await setup(t,run);assert.deepEqual(await service.syncMinutes(),[]);tokens=['old','new'];assert.equal((await service.syncMinutes()).length,1);assert.equal((await service.syncMinutes()).length,0);const records=await library.list();assert.equal(records.length,1);assert.equal(records[0].feishuToken,'new');assert.equal(records[0].feishuOriginalTranscript,'source transcript');});
test('unconfigured and logged-out Feishu errors become setup steps', async t => {
  const missing = await setup(t, async () => ({ error: { type: 'config', message: 'not configured' } }));
  await assert.rejects(missing.service.minutes(), /飞书命令行工具还没配置/);
  const loggedOut = await setup(t, async () => ({ error: { type: 'auth', message: 'not logged in' } }));
  await assert.rejects(loggedOut.service.minutes(), /还没授权读取飞书妙记/);
  const configuredOnly = await setup(t, async () => ({ error: { type: 'validation', message: '--owner-ids: "me" requires a logged-in user with a resolvable open_id' } }));
  await assert.rejects(configuredOnly.service.minutes(), /还没授权读取飞书妙记/);
  assert.equal(larkNeedsLogin('logged-in user'), true);
  assert.equal(larkVerificationUrl('打开 https://open.feishu.cn/page/cli?user_code=ABCD-EFGH 。'), 'https://open.feishu.cn/page/cli?user_code=ABCD-EFGH');
  assert.equal(larkVerificationUrl('https://evil.example/open.feishu.cn'), null);
  const opened = [];
  await configureLark({
    open: url => opened.push(url),
    run: async (args, options) => {
      assert.deepEqual(args, ['config', 'init', '--new']);
      options.onStderr('请打开 https://open.feishu.cn/page/cli?user_code=ABCD-EFGH\n');
      return { appId: 'cli_test', brand: 'feishu' };
    },
  });
  await loginLark({
    open: url => opened.push(url),
    run: async args => {
      if (args.includes('--no-wait')) return { verification_url: 'https://accounts.feishu.cn/oauth?user_code=WXYZ1234', device_code: 'device-code-1' };
      assert.deepEqual(args, ['auth', 'login', '--device-code', 'device-code-1']);
      return 'ok';
    },
  });
  assert.deepEqual(opened, ['https://open.feishu.cn/page/cli?user_code=ABCD-EFGH', 'https://accounts.feishu.cn/oauth?user_code=WXYZ1234']);
  await assert.rejects(loginLark({ open() {}, run: async () => ({ verification_url: 'https://evil.example/login', device_code: 'device-code-1' }) }), /授权链接/);
});
test('missing lark-cli is reported as not installed', async t => {
  const { service } = await setup(t, async () => { throw new Error('未找到 lark-cli。请先安装并将它加入 PATH，然后重新打开密盒助手。'); });
  await assert.rejects(service.minutes(), /还没有安装飞书命令行工具/);
});
test('Windows lark-cli download uses the official release for this CPU', () => {
  const release = { assets: [
    { name: 'lark-cli-1.0.100-windows-arm64.zip', browser_download_url: 'https://github.com/larksuite/cli/releases/download/v1.0.100/lark-cli-1.0.100-windows-arm64.zip' },
    { name: 'lark-cli-1.0.100-windows-amd64.zip', browser_download_url: 'https://github.com/larksuite/cli/releases/download/v1.0.100/lark-cli-1.0.100-windows-amd64.zip' },
    { name: 'notes.txt', browser_download_url: 'https://example.com/notes.txt' },
  ] };
  assert.equal(larkWindowsAsset(release, 'x64'), release.assets[1].browser_download_url);
  assert.equal(larkWindowsAsset(release, 'arm64'), release.assets[0].browser_download_url);
  assert.throws(() => larkWindowsAsset({ assets: [{ name: 'lark-cli-1.0.100-windows-amd64.zip', browser_download_url: 'https://example.com/lark-cli.zip' }] }, 'x64'), /安装包/);
});
test('CLI nonzero exit never accepts success JSON from stdout or stderr',async()=>{
 for(const stream of ['log','error']) await assert.rejects(runLark(['-e',`console.${stream}(JSON.stringify({data:{ok:true}}));process.exit(7)`],{executable:process.execPath}));
});
