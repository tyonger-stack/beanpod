import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { probeLlamaRuntime, resolveLlamaRuntime, parseLlamaDevices, createLlamaDiagnostics, benchmarkLlamaRuntime, lastLlamaInference, executeLlamaRuntime, resetLlamaRuntimeFailures } from './llama-runtime.mjs';
import { runCLI } from './cli.mjs';

test('inference resolves the sibling Vulkan build under the same resources root as settings', async t => {
  const resources = await mkdtemp(path.join(os.tmpdir(), 'beanpod-runtime-root-'));
  t.after(() => rm(resources, { recursive: true, force: true }));
  const leaf = process.platform === 'win32' ? 'llama-completion.exe' : 'llama-completion';
  const cpu = path.join(resources, 'local-tools', 'llama', leaf);
  const gpu = path.join(resources, 'local-tools', 'llama-vulkan', leaf);
  for (const file of [cpu,gpu]) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '');
  }
  const run = async file => file === gpu ? '  Vulkan0: test GPU\n' : '';
  const selected = await resolveLlamaRuntime({ executable: cpu, runtimeResources: resources, runtimeMode: 'vulkan' }, {run});
  assert.equal(selected.executable, gpu);
  assert.equal(selected.backend, 'vulkan');
});

test('a bundled runtime remembered from another install still uses this install Vulkan build', async t => {
  const resources = await mkdtemp(path.join(os.tmpdir(), 'beanpod-runtime-current-'));
  const previous = await mkdtemp(path.join(os.tmpdir(), 'beanpod-runtime-previous-'));
  t.after(() => Promise.all([rm(resources, { recursive: true, force: true }), rm(previous, { recursive: true, force: true })]));
  const leaf = process.platform === 'win32' ? 'llama-completion.exe' : 'llama-completion';
  const gpu = path.join(resources, 'local-tools', 'llama-vulkan', leaf);
  const stale = path.join(previous, 'local-tools', 'llama', leaf);
  for (const file of [path.join(resources, 'local-tools', 'llama', leaf), gpu, stale]) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '');
  }
  const selected = await resolveLlamaRuntime({ executable: stale, runtimeResources: resources, runtimeMode: 'vulkan' }, { run: async file => file === gpu ? '  Vulkan0: current GPU\n' : '' });
  assert.equal(selected.executable, gpu);
  assert.equal(selected.backend, 'vulkan');
});

test('auto custom runtime selects detected GPU; CPU explicitly disables every offload target', async () => {
  const config = { executable: process.execPath };
  const run = async () => 'Available devices:\n  CUDA0: NVIDIA test GPU (8192 MiB, 8000 MiB free)\n';
  const gpu = await resolveLlamaRuntime(config, { run });
  assert.equal(gpu.backend, 'cuda');
  assert.deepEqual(gpu.args, ['--device', 'CUDA0', '-ngl', 'auto']);
  const cpu = await resolveLlamaRuntime({ ...config, runtimeMode: 'cpu' }, { run });
  assert.deepEqual(cpu.args, ['--device', 'none', '-ngl', '0']);
  assert.equal(cpu.executable, process.execPath);
});

test('auto falls back to CPU with a reason while explicit unavailable Vulkan refuses', async () => {
  const config = { executable: process.execPath };
  const run = async () => 'Available devices:\n';
  const auto = await resolveLlamaRuntime(config, { run });
  assert.equal(auto.backend, 'cpu');
  assert.match(auto.reason, /自动模式使用 CPU/);
  const vulkan = await probeLlamaRuntime({ ...config, runtimeMode: 'vulkan' }, { run });
  assert.equal(vulkan.available, false);
  await assert.rejects(resolveLlamaRuntime({ ...config, runtimeMode: 'vulkan' }, { run }), /Vulkan/);
  await assert.rejects(probeLlamaRuntime({ ...config, runtimeMode: 'made-up' }), /未知/);
});

test('Vulkan probe reads stderr devices and does not accept a CUDA-only runtime', async () => {
  const config = { executable: process.execPath, runtimeMode: 'vulkan' };
  const result = await probeLlamaRuntime(config, { run: async (_exe, _args, options) => { options.onStderr('  Vulkan0: AMD example (8192 MiB)\n'); return ''; } });
  assert.equal(result.available, true);
  assert.equal(result.backend, 'vulkan');
  assert.equal((await probeLlamaRuntime(config, { run: async () => '  CUDA0: NVIDIA example\n' })).available, false);
  assert.equal(parseLlamaDevices('ggml_vulkan: Found devices\n  Vulkan0: test device\n').length, 1);
});

test('diagnostics join partial log chunks and discard generated text', () => {
  const collector = createLlamaDiagnostics();
  collector.onStderr('private transcript must not persist\nload_tensors: offloa');
  collector.onStderr('ded 12/25 layers to GPU\nllama_perf_context_print: prompt eval time = 100.0 ms / 20 tokens (5 ms per token, 200.00 tokens per second)\n');
  collector.onStderr('llama_perf_context_print: eval time = 50 ms / 5 runs (10 ms per token, 100.00 tokens per second)\n');
  assert.deepEqual(collector.result(), { offloadedLayers: 12, totalLayers: 25, promptTokensPerSecond: 200, evalTokensPerSecond: 100 });
  assert.doesNotMatch(JSON.stringify(collector.result()), /private transcript/);
});

test('benchmark retains only model basename, measured diagnostics and command, never generated output', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-runtime-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const modelPath = path.join(dir, 'fixture.gguf'); await writeFile(modelPath, 'model fixture');
  const run = async (_exe, args, options) => {
    if (args.includes('--list-devices')) return '  Vulkan0: fixture GPU\n';
    options.onStderr('load_tensors: offloaded 25/25 layers to GPU\nsecret generated words\n');
    return 'private generated output';
  };
  const result = await benchmarkLlamaRuntime({ executable: process.execPath, runtimeMode: 'vulkan', modelPath }, { run });
  assert.equal(result.observation.verifiedGpuOffload, true);
  assert.equal(result.observation.model, 'fixture.gguf');
  assert.equal(result.observation.timingStatus, 'no timing');
  assert.doesNotMatch(JSON.stringify(result), /private generated|secret generated/);
  assert.deepEqual(lastLlamaInference(), result.observation);
});

test('managed CLI stderr hook sees real child diagnostics while stdout stays separate', async () => {
  const seen = [];
  const result = await runCLI(process.execPath, ['-e', 'process.stderr.write("offloaded 1/2 layers to GPU\\n");process.stdout.write("answer")'], { onStderr: chunk => seen.push(chunk) });
  assert.equal(result, 'answer');
  assert.match(seen.join(''), /offloaded 1\/2/);
});


test('GPU execution failure retries CPU once and later auto requests remember it', async () => {
  const config = { executable: process.execPath, runtimeMode: 'auto' };
  const options = { run: async () => '  Vulkan0: failing GPU\n' };
  const attempts = [];
  const operation = async runtime => { attempts.push(runtime.backend); if (runtime.backend !== 'cpu') throw new Error('driver failure'); return 'CPU answer'; };
  const first = await executeLlamaRuntime(config, operation, options);
  assert.deepEqual(attempts, ['vulkan', 'cpu']);
  assert.equal(first.value, 'CPU answer');
  assert.equal(first.runtime.mode, 'auto');
  assert.equal(first.runtime.backend, 'cpu');
  assert.equal(first.runtime.detectedDevices[0].id, 'Vulkan0');
  assert.match(first.runtime.reason, /GPU 模型执行失败/);
  attempts.length = 0;
  await executeLlamaRuntime(config, operation, options);
  assert.deepEqual(attempts, ['cpu']);
  await assert.rejects(executeLlamaRuntime({ ...config, runtimeMode: 'vulkan' }, operation, options), /driver failure/);
});

test('user cancellation never triggers an automatic CPU retry', async () => {
  const controller = new AbortController();
  const config = { executable: process.execPath, runtimeMode: 'auto' };
  let attempts = 0;
  await assert.rejects(executeLlamaRuntime(config, async () => { attempts++; controller.abort(); throw new Error('操作已取消。'); }, { signal: controller.signal, run: async () => '  CUDA0: cancellation GPU\n' }), /取消/);
  assert.equal(attempts, 1);
});


test('explicit recheck clears failed device cache and preserves last measured observation', async () => {
  const measured = lastLlamaInference();
  resetLlamaRuntimeFailures();
  assert.deepEqual(lastLlamaInference(), measured);
  const probe = await probeLlamaRuntime({ executable: process.execPath }, { run: async () => '  Vulkan0: recovered GPU\n' });
  assert.equal(probe.backend, 'vulkan');
  assert.equal(probe.usable, null);
});

test('semantic completion failures neither retry CPU nor poison the GPU cache', async () => {
 resetLlamaRuntimeFailures();
 const config = { executable: process.execPath, runtimeMode: 'auto' };
 const options = { run: async () => '  Vulkan0: semantic test GPU\n' };
 for (const code of ['OUTPUT_LIMIT', 'CONTEXT_OVERFLOW']) {
  const attempts = [];
  await assert.rejects(executeLlamaRuntime(config, async runtime => { attempts.push(runtime.backend); throw Object.assign(new Error('semantic failure'), { code }); }, options), { code });
  assert.deepEqual(attempts, ['vulkan']);
  const result = await executeLlamaRuntime(config, async runtime => runtime.backend, options);
  assert.equal(result.value, 'vulkan');
 }
});
