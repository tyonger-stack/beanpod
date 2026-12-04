import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stat } from 'node:fs/promises';
import { runTool } from '../workbench/tools.mjs';

let lastObservation = null;
const runtimeFailures = new Map();
const runtimeKey = runtime => runtime.executable.toLowerCase() + "|" + runtime.backend;
const modes = new Set(['auto', 'cpu', 'vulkan']);
const backendOf = id => /vulkan/i.test(id) ? 'vulkan' : /cuda/i.test(id) ? 'cuda' : /metal|mtl/i.test(id) ? 'metal' : /sycl/i.test(id) ? 'sycl' : /rocm|hip/i.test(id) ? 'rocm' : 'gpu';
const quotePowerShell = value => "'" + String(value).replaceAll("'", "''") + "'";

export function parseLlamaDevices(text) {
  return String(text).split(/\r?\n/).flatMap(line => {
    const match = line.match(/^\s*((?:Vulkan|CUDA|Metal|MTL|SYCL|ROCm|HIP|GPU)\w*)\s*:\s*(.+)$/i);
    return match ? [{ id: match[1], name: match[2].trim(), backend: backendOf(match[1]) }] : [];
  });
}

export function parseLlamaDiagnostics(text) {
  const result = {};
  for (const line of String(text).split(/\r?\n/)) {
    let match = line.match(/offloaded\s+(\d+)\s*\/\s*(\d+)\s+layers/i);
    if (match) { result.offloadedLayers = Number(match[1]); result.totalLayers = Number(match[2]); }
    match = line.match(/(?:prompt eval time|prompt evaluation time).*?([\d.]+)\s+tokens per second/i);
    if (match) result.promptTokensPerSecond = Number(match[1]);
    match = line.match(/(?<!prompt )\beval time\s*=.*?([\d.]+)\s+tokens per second/i);
    if (match && !/prompt eval time/i.test(line)) result.evalTokensPerSecond = Number(match[1]);
    match = line.match(/(?:using device|using backend|loaded)\s+((?:Vulkan|CUDA|Metal|MTL|SYCL|ROCm|HIP)\w*)/i);
    if (match) result.backend = backendOf(match[1]);
  }
  return result;
}

export function createLlamaDiagnostics() {
  const values = {};
  let pending = '';
  return {
    onStderr(chunk) {
      const lines = (pending + String(chunk)).split(/\r?\n/);
      pending = lines.pop().slice(-2048);
      Object.assign(values, parseLlamaDiagnostics(lines.join('\n')));
    },
    result() { return { ...values, ...parseLlamaDiagnostics(pending) }; },
  };
}

export function recordLlamaInference(runtime, diagnostics, { modelPath, elapsedMs, success = true } = {}) {
  const pathname = runtime.platform === 'win32' ? path.win32 : path;
  lastObservation = {
    mode: runtime.mode, effectiveMode: runtime.effectiveMode, backend: runtime.backend,
    offloadedLayers: diagnostics.offloadedLayers ?? null, totalLayers: diagnostics.totalLayers ?? null,
    promptTokensPerSecond: diagnostics.promptTokensPerSecond ?? null, evalTokensPerSecond: diagnostics.evalTokensPerSecond ?? null,
    timingStatus: diagnostics.evalTokensPerSecond != null || diagnostics.promptTokensPerSecond != null ? 'reported' : 'no timing',
    model: modelPath ? pathname.basename(modelPath) : null, elapsedMs, success,
    verifiedGpuOffload: success && runtime.backend !== 'cpu' && Number(diagnostics.offloadedLayers) > 0,
    date: new Date().toISOString(),
  };
  if (lastObservation.verifiedGpuOffload) runtimeFailures.delete(runtimeKey(runtime));
  return { ...lastObservation };
}
export function lastLlamaInference() { return lastObservation ? { ...lastObservation } : null; }
export function resetLlamaRuntimeFailures() { runtimeFailures.clear(); }

function runtimePaths(config, options) {
  const platform = options.platform || process.platform;
  const paths = platform === 'win32' ? path.win32 : path;
  const resources = options.resourcesPath || config.runtimeResources || process.resourcesPath || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const name = options.kind === 'server' ? 'llama-server' : options.kind === 'asr' || ['qwen-asr', 'gemma-asr'].includes(config.provider) ? 'llama-mtmd-cli' : 'llama-completion';
  const suffix = platform === 'win32' ? '.exe' : '';
  const cpu = paths.join(resources, 'local-tools', 'llama', name + suffix);
  const vulkan = paths.join(resources, 'local-tools', 'llama-vulkan', name + suffix);
  const supplied = config.runtimeExecutable || config.executable;
  const knownDirs = ['llama', 'llama-vulkan'].map(dir => paths.join(resources, 'local-tools', dir).toLowerCase());
  // 设置里记下的是上一次安装目录里的程序。换了安装位置后仍按当前程序自带的运行时选择，避免把 CPU 版当成指定的 Vulkan 程序。
  const bundled = supplied && paths.basename(paths.dirname(paths.dirname(supplied))).toLowerCase() === 'local-tools' && ['llama', 'llama-vulkan'].includes(paths.basename(paths.dirname(supplied)).toLowerCase());
  const custom = supplied && !bundled && !knownDirs.includes(paths.dirname(supplied).toLowerCase()) ? supplied : null;
  if (supplied && !paths.isAbsolute(supplied)) throw new Error('请选择运行时的完整路径。');
  return { platform, paths, cpu, vulkan, custom, native: supplied || cpu };
}

async function inspectRuntime(executable, mode, preferredBackend, config, options, paths) {
  const base = { mode, effectiveMode: preferredBackend, backend: preferredBackend, platform: paths.platform, executable, available: false, devices: [], args: [], reason: '', diagnostics: {} };
  base.validationCommand = '& ' + quotePowerShell(executable) + ' --list-devices';
  try {
    if (!(await stat(executable)).isFile()) throw new Error('运行时文件不存在。');
    let errorOutput = '';
    const output = await (options.run || runTool)(executable, ['--list-devices'], { signal: options.signal, timeout: 15000, limit: 256 * 1024, onStderr: chunk => { errorOutput = (errorOutput + String(chunk)).slice(-32768); } });
    base.devices = parseLlamaDevices(output + '\n' + errorOutput).filter((device, index, all) => all.findIndex(item => item.id === device.id) === index);
    const gpu = preferredBackend !== 'cpu';
    const devices = preferredBackend === 'vulkan' ? base.devices.filter(device => device.backend === 'vulkan') : base.devices;
    if (gpu && !devices.length) { base.reason = preferredBackend === 'vulkan' ? '未检测到 Vulkan GPU。请安装显卡厂商的 Vulkan 驱动，或选择 CPU。' : '没有检测到可用于卸载模型的 GPU。'; return base; }
    base.backend = gpu ? devices[0].backend : 'cpu';
    base.effectiveMode = gpu ? base.backend : 'cpu';
    base.args = gpu ? ['--device', devices.map(device => device.id).join(','), '-ngl', 'auto'] : ['--device', 'none', '-ngl', '0'];
    base.available = true;
    base.enumerated = gpu;
    base.usable = gpu ? null : true;
    if (runtimeFailures.has(runtimeKey(base))) { base.usable = false; base.lastFailure = runtimeFailures.get(runtimeKey(base)); }
    base.reason = base.lastFailure || (gpu ? '已检测到 GPU。实际卸载层数需运行模型后验证。' : 'CPU 模式，不向 GPU 卸载模型。');
    return base;
  } catch (error) {
    if (options.signal?.aborted || /取消|abort/i.test(error.message)) throw error;
    base.reason = error.code === 'ENOENT' ? '未安装所选运行时。' : String(error.message).slice(-500);
    return base;
  }
}

export async function probeLlamaRuntime(config = {}, options = {}) {
  const mode = config.runtimeMode || 'auto';
  if (!modes.has(mode)) throw new Error('未知的运行模式。');
  const paths = runtimePaths(config, options);
  if (mode === 'cpu') return inspectRuntime(paths.custom || (paths.platform === 'win32' ? paths.cpu : paths.native), mode, 'cpu', config, options, paths);
  if (mode === 'vulkan') return inspectRuntime(paths.custom || paths.vulkan, mode, 'vulkan', config, options, paths);
  const gpu = await inspectRuntime(paths.custom || (paths.platform === 'win32' ? paths.vulkan : paths.native), mode, paths.platform === 'win32' && !paths.custom ? 'vulkan' : 'gpu', config, options, paths);
  if (gpu.available && !runtimeFailures.has(runtimeKey(gpu))) return gpu;
  if (runtimeFailures.has(runtimeKey(gpu))) gpu.reason = runtimeFailures.get(runtimeKey(gpu));
  const cpu = await inspectRuntime(paths.custom || (paths.platform === 'win32' ? paths.cpu : paths.native), mode, 'cpu', config, options, paths);
  cpu.detectedDevices = gpu.devices;
  cpu.fallbackReason = gpu.reason;
  cpu.reason = '自动模式使用 CPU。' + gpu.reason + (cpu.available ? '' : ' CPU 运行时也不可用。' + cpu.reason);
  return cpu;
}

export async function resolveLlamaRuntime(config = {}, options = {}) {
  const runtime = await probeLlamaRuntime(config, options);
  if (!runtime.available) throw new Error(runtime.reason);
  return runtime;
}

export async function executeLlamaRuntime(config, operation, options = {}) {
  const runtime = await resolveLlamaRuntime(config, options);
  try { return { runtime, value: await operation(runtime) }; }
  catch (error) {
    if (options.signal?.aborted || /取消|abort/i.test(error.message) || ['OUTPUT_LIMIT', 'CONTEXT_OVERFLOW'].includes(error.code) || runtime.backend === 'cpu') throw error;
    const reason = 'GPU 模型执行失败。本次会话的自动模式已切换到 CPU。可选择 Vulkan 重新检测。';
    runtimeFailures.set(runtimeKey(runtime), reason);
    if (runtime.mode !== 'auto') throw error;
    const cpu = await resolveLlamaRuntime({ ...config, runtimeMode: 'cpu' }, options);
    cpu.mode = 'auto'; cpu.reason = reason; cpu.fallbackReason = reason; cpu.detectedDevices = runtime.devices;
    return { runtime: cpu, value: await operation(cpu) };
  }
}

export async function benchmarkLlamaRuntime(config, options = {}) {
  const paths = runtimePaths(config, options);
  if (!paths.paths.isAbsolute(config.modelPath || '') || !(await stat(config.modelPath)).isFile()) throw new Error('请选择有效的 GGUF 模型用于检测。');
  const checkedConfig = { ...config, provider: 'llama' };
  const checkedOptions = { ...options, kind: 'text' };
  const benchmarkArgs = ['-m', config.modelPath, '-p', 'Once upon a time', '-n', '16', '--seed', '42', '--ignore-eos', '-c', '512', '-t', '4', '--simple-io', '--no-display-prompt', '--no-conversation', '--log-verbosity', '4'];
  const { runtime, value: observation } = await executeLlamaRuntime(checkedConfig, async runtime => {
    const diagnostic = createLlamaDiagnostics();
    const args = [...benchmarkArgs, ...runtime.args];
    const started = performance.now();
    let success = false;
    try {
      await (options.run || runTool)(runtime.executable, args, { signal: options.signal, timeout: options.timeout || 180000, limit: 1024 * 1024, onStderr: diagnostic.onStderr });
      success = true;
    } finally {
      recordLlamaInference(runtime, diagnostic.result(), { modelPath: config.modelPath, elapsedMs: Math.round(performance.now() - started), success });
    }
    return lastLlamaInference();
  }, checkedOptions).catch(error => {
    if (options.signal?.aborted || /取消|abort/i.test(error.message)) throw error;
    throw new Error('模型运行检测失败。请检查模型与运行时是否兼容，以及显存是否足够。');
  });
  const args = [...benchmarkArgs, ...runtime.args];
  const command = '& ' + quotePowerShell(runtime.executable) + ' ' + args.map(quotePowerShell).join(' ') + ' 2>&1';
  return { ...runtime, usable: runtime.backend === 'cpu' || observation.verifiedGpuOffload, diagnostics: observation, observation, validationCommand: command };
}
