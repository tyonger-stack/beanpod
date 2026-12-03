import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { normalizeAudio } from './audio.mjs';
import { Worker } from 'node:worker_threads';

export { readMonoPCM } from '../client/pcm-wav.mjs';
export async function withVoxtAudio(file, enabled, signal, action) {
  if (!enabled) return action(file);
  signal?.throwIfAborted();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'beanpod-voxt-'));
  try {
    const normalized = await normalizeAudio(file, directory, { signal });
    signal?.throwIfAborted();
    const output = path.join(directory, 'asr.wav');
    await processVoxtWav(normalized, output, signal);
    signal?.throwIfAborted();
    return await action(output);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function processVoxtWav(input, output, signal) {
  signal?.throwIfAborted();
  const workerURL = new URL('./voxt-worker.mjs', import.meta.url);
  workerURL.pathname = workerURL.pathname.replace('/app.asar/', '/app.asar.unpacked/');
  const worker = new Worker(workerURL, { workerData: { input, output }, execArgv: [] });
  let report;
  const abort = () => { void worker.terminate(); };
  try {
    await new Promise((resolve, reject) => {
      worker.on('message', value => { report = value; });
      worker.once('error', reject);
      worker.once('exit', code => {
        if (signal?.aborted) reject(signal.reason);
        else if (code !== 0 || !report) reject(new Error('Voxt audio worker failed'));
        else resolve();
      });
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
    return report;
  } finally {
    signal?.removeEventListener('abort', abort);
    await worker.terminate();
  }
}
