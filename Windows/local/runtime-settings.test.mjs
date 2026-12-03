import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { registerRuntimeSettings } from './runtime-settings.mjs';

test('runtime inspection checks the legacy local model selected by the router', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-legacy-runtime-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const modelPath = path.join(dir, 'fixture.gguf');
  await writeFile(modelPath, 'file-presence fixture; not an inference model');
  const models = { analysis: { provider: 'llama', executable: process.execPath, modelPath } };
  const handlers = new Map();
  registerRuntimeSettings({
    handle: (name, handler) => handlers.set(name, handler),
    models: () => ({ models }), preferences: () => ({ llamaAcceleration: 'cpu' }),
    modelDirectory: dir, runtimeRoot: dir, findRuntime: async () => undefined,
  });
  const inspect = handlers.get('models:runtime');
  const legacy = await inspect(true);
  assert.deepEqual(legacy.modelStatus.analysisLocal, { configured: true, filesAvailable: true, missing: [] });
  assert.equal(legacy.tools.find(tool => tool.id === 'llama-completion').path, process.execPath);
  assert.equal(models.analysisLocal, undefined);
  models.analysisLocal = { ...models.analysis, modelPath: path.join(dir, 'missing.gguf') };
  const dedicated = await inspect(true);
  assert.deepEqual(dedicated.modelStatus.analysisLocal, { configured: true, filesAvailable: false, missing: ['missing.gguf'] });
  delete models.analysisLocal;
  models.analysis = { baseURL: 'http://localhost:8080/v1', model: 'cloud' };
  assert.equal((await inspect(true)).modelStatus.analysisLocal.configured, false);
});
