import os from 'node:os';
import { performance } from 'node:perf_hooks';

const GiB = 1024 ** 3;

// --list-devices reports memory per adapter. Model tensors must fit on a single adapter.
export function deviceFreeGiB(devices = []) {
  const values = devices.map(({ name }) => {
    const match = /([\d.]+)\s*(MiB|GiB|MB|GB)\s+free\b/i.exec(name);
    if (!match) return 0;
    const factors = { mib: 1 / 1024, gib: 1, mb: 1e6 / GiB, gb: 1e9 / GiB };
    return Number(match[1]) * factors[match[2].toLowerCase()];
  });
  return Math.max(0, ...values);
}

export function recommendQwenTier({ freeGiB, threads, gpuGiB, bandwidthGiBs }) {
  // The larger trio takes ~3 GiB of weights. Leave space for KV cache, audio and the desktop.
  const gpuFits = gpuGiB >= 5 && freeGiB >= 5;
  const cpuFits = freeGiB >= 8 && threads >= 8 && bandwidthGiBs >= 16;
  const tier = gpuFits || cpuFits ? '1.7B' : '0.6B';
  return { tier, id: 'qwen3-asr-dflash-' + tier, freeGiB, threads, gpuGiB, bandwidthGiBs };
}

let lastBandwidth;
export function assessQwenHardware(runtime, force = false) {
  const freeGiB = os.freemem() / GiB;
  if (lastBandwidth === undefined || force) {
    // Touch both buffers before timing. Yield no model download or GPU allocation for this check.
    const bytes = 32 * 1024 * 1024;
    if (freeGiB < 1) lastBandwidth = 0;
    else {
      const source = Buffer.alloc(bytes, 1), destination = Buffer.alloc(bytes, 2);
      const samples = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        source.copy(destination);
        samples.push(bytes / GiB * 1000 / Math.max(0.01, performance.now() - start));
      }
      lastBandwidth = samples.sort((a, b) => a - b)[2];
    }
  }
  return recommendQwenTier({
    freeGiB, threads: os.availableParallelism(), bandwidthGiBs: lastBandwidth,
    gpuGiB: runtime.available && runtime.backend !== 'cpu' ? deviceFreeGiB(runtime.devices) : 0,
  });
}
