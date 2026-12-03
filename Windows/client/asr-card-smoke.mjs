import { _electron } from 'playwright';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { waitForAppWindow } from './app-window-smoke.mjs';
const root = path.resolve(import.meta.dirname, '..');
const evidence = process.env.BEANPOD_TEST_EVIDENCE || path.resolve(root, '../.omo/evidence/asr-card/ui');
await fs.mkdir(evidence, { recursive: true });
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-asr-card-'));
const profile = path.join(temp, 'profile'); await fs.mkdir(profile);
await fs.writeFile(path.join(profile, 'preferences.json'), JSON.stringify({ language: 'zh-Hans', appearance: 'light', autoProcess: false, asrMode: 'local' }));
const observations = [], errors = [];
const app = await _electron.launch({ args: [process.env.BEANPOD_TEST_ASAR || root], env: { ...process.env, BEANPOD_USER_DATA_DIR: profile, BEANPOD_LIBRARY_DIR: path.join(temp, 'library') } });
try {
 const page = await waitForAppWindow(app); await page.evaluate(() => window.beanpod.openSettings('models'));
 const settings = await waitForAppWindow(app, 'settings.html'); settings.on('pageerror', error => errors.push(error.message));
 await settings.waitForSelector('#local-asr-models');
 const managed = await settings.evaluate(async () => window.beanpod.platform === 'win32' && (await window.beanpod.getSettings()).downloadableModels.some(model => model.id === 'qwen3-asr-dflash-1.7B'));
 await settings.locator(managed ? '#qwen-asr-tier' : '#local-asr-download').waitFor();
 assert.equal(await settings.locator('#qwen-model-options').isVisible(), managed);
 if (!managed) {
   const before = await settings.evaluate(() => window.beanpod.getSettings());
   await settings.click('#local-asr-models [data-value="qwen-asr"]');
   const after = await settings.evaluate(() => window.beanpod.getSettings());
   assert.deepEqual(after.models, before.models);
   assert.equal(await settings.locator('#local-asr-download').getAttribute('data-model-id'), 'qwen3-asr');
 }
 observations.push({platform:await settings.evaluate(() => window.beanpod.platform),managed,legacySelectionPreserved:!managed});
 assert.equal(await settings.locator('#asr-engine-segments button').count(), 4);
 assert.equal(await settings.locator('#local-asr-models button').count(), 4);
 const order = await settings.locator('#transcription-model-card').evaluate(el => [...el.querySelectorAll('[data-preference="transcriptAssist"], #live-transcript-assist, #live-assist-help, #local-asr-models, #qwen-asr-tier, #qwen-runtime-status, #qwen-target-status, #qwen-matched-draft-status, #qwen-draft-enabled, #qwen-speaker-diarization')].map(node => node.id || node.dataset.preference));
 assert.deepEqual(order, ['transcriptAssist','live-transcript-assist','live-assist-help','local-asr-models','qwen-asr-tier','qwen-runtime-status','qwen-target-status','qwen-matched-draft-status','qwen-draft-enabled','qwen-speaker-diarization']); observations.push({order});
 for (const theme of ['light','dark']) {
   await settings.emulateMedia({colorScheme:theme});
   await settings.locator('#transcription-model-card').screenshot({path:path.join(evidence, theme+'.png')});
 }
 if (managed) {
   for (const enabled of [false, true]) {
     await settings.locator('#qwen-draft-enabled').setChecked(enabled);
     await settings.waitForFunction(expected => window.beanpod.getSettings().then(value => value.qwenDraftEnabled === expected), enabled);
     await settings.waitForFunction(() => document.getElementById('qwen-target-status').textContent !== '待检查' && document.getElementById('asr-readiness-detail').textContent !== '文件待检查');
     observations.push({draftEnabled:enabled,targetStatus:await settings.locator('#qwen-target-status').textContent(),badge:await settings.locator('#asr-status').textContent()});
   }
 }
 for (const provider of ['gemma-asr','paraformer','funasr-nano']) {
   await settings.click(`#local-asr-models [data-value="${provider}"]`);
   assert.equal(await settings.locator('#qwen-model-options').isVisible(), false);
   observations.push({provider,status:await settings.locator('#local-asr-model-status').textContent()});
 }
 for (const mode of ['system','cloud','gateway','local']) {
   await settings.click(`#asr-engine-segments [data-value="${mode}"]`);
   await settings.waitForFunction(value => document.querySelector(`#asr-engine-segments [data-value="${value}"]`).getAttribute('aria-pressed') === 'true', mode);
   observations.push({mode,badge:await settings.locator('#asr-status').textContent()});
 }
 await settings.selectOption('[data-preference="transcriptAssist"]', 'analysis');
 await settings.locator('#settings-status').filter({hasText:'设置已保存'}).waitFor();
 await settings.evaluate(() => { document.getElementById('settings-status').textContent = 'newer error must survive'; });
 await settings.waitForTimeout(1800);
 assert.equal(await settings.locator('#settings-status').textContent(), 'newer error must survive');
 await settings.selectOption('[data-preference="transcriptAssist"]', 'off');
 await settings.locator('#settings-status').filter({hasText:'设置已保存'}).waitFor();
 await settings.waitForFunction(() => !document.getElementById('settings-status').textContent);
 assert.equal(await settings.locator('#transcription-model-card #qwen-advanced').count(), 0);
 assert.equal(await settings.locator('#manual-model-options #qwen-advanced').count(), 1);
 observations.push({savedNoticeCleared:true,newerErrorPreserved:true,advancedOutsideCard:true});
 await settings.click('#asr-engine-segments [data-value="cloud"]');
 await settings.click('[data-model-kind="asrCloud"]');
 assert.equal(await settings.locator('#cloud-dialog').evaluate(el=>el.open), true);
 observations.push({cloudDialogOpened:true});
 assert.deepEqual(errors, []);
 await fs.writeFile(path.join(evidence,'observations.json'),JSON.stringify({observations,errors},null,2));
} finally { await app.close(); }
