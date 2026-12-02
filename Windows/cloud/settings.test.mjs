import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelSettings, normalizeModel, publicModels, correctTranscript, validatePreferences } from './settings.mjs';

test('independent encrypted model settings survive reload and retain omitted keys', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'beanpod-settings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text).map(byte => byte ^ 85), decryptString: bytes => bytes.map(byte => byte ^ 85).toString() };
  const file = join(dir, 'models.json');
  const settings = new ModelSettings(file, storage);
  await settings.save('asr', { baseURL: 'https://asr.example/v1', model: 'whisper', key: 'asr-secret' });
  await settings.save('analysis', { baseURL: 'http://127.0.0.1:8080/v1', model: 'local', key: 'llm-secret' });
  await settings.save('asr', { baseURL: 'https://asr.example/v1', model: 'next', key: '' });
  const saved = await readFile(file, 'utf8');
  assert.ok(!saved.includes('asr-secret') && !saved.includes('llm-secret'));
  const loaded = await new ModelSettings(file, storage).load();
  assert.equal(loaded.asr.key, 'asr-secret'); assert.equal(loaded.analysis.key, 'llm-secret');
  assert.equal(loaded.asr.model, 'next'); assert.equal(publicModels(loaded).asr.key, undefined);
  await settings.save('asr', { ...loaded.asr, clearKey: true });
  assert.equal(settings.models.asr.key, '');
});

test('unavailable system encryption refuses credentials without writing plaintext', async () => {
  const settings = new ModelSettings('/unused/models.json', { isEncryptionAvailable: () => false });
  await assert.rejects(settings.save('asr', { baseURL: 'https://example.com/v1', model: 'x', key: 'secret' }), /系统加密/);
  assert.throws(() => normalizeModel({ baseURL: 'http://example.com/v1', model: 'x' }), /HTTPS/);
});

test('literal corrections prefer longest match and never cascade replacements', () => {
  assert.equal(correctTranscript('豆苍和豆 (x)', [{ from: '豆', to: '豆苍' }, { from: '豆苍', to: '密盒' }, { from: '(x)', to: '术语' }]), '密盒和豆苍 术语');
  assert.throws(() => validatePreferences({ corrections: [{ from: '', to: 'x' }] }));
  assert.doesNotThrow(() => validatePreferences({ noteLanguage: 'English', scene: '会议', profession: '教师', autoProcess: true }));
});

test('provider switching preserves cloud and local choices without copying credentials to a new host',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'beanpod-variants-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const storage={isEncryptionAvailable:()=>true,encryptString:text=>Buffer.from(text),decryptString:bytes=>bytes.toString()};
 const store=new ModelSettings(join(dir,'models.json'),storage);
 await store.save('analysis',{baseURL:'https://first.example/v1',model:'remote',key:'first-key'});
 await store.save('analysis',{provider:'llama',executable:'/runtime/llama-completion',modelPath:'/models/Qwen3.gguf'});
 assert.equal(store.models.analysisLocal.provider,'llama');assert.equal(store.models.analysisCloud.key,'first-key');
 await store.save('analysis',{baseURL:'https://second.example/v1',model:'other',key:''});
 assert.equal(store.models.analysis.key,'');assert.equal(store.models.analysisLocal.provider,'llama');
 const restored=await new ModelSettings(join(dir,'models.json'),storage).load();assert.equal(restored.analysisLocal.provider,'llama');assert.equal(restored.analysisCloud.model,'other');
});
