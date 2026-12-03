export function encodeWav(chunks, sampleRate) {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(44 + length * 2), view = new DataView(bytes.buffer);
  const text = (offset, value) => { for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, length * 2, true);
  let offset = 44;
  for (const chunk of chunks) for (const sample of chunk) { view.setInt16(offset, sample, true); offset += 2; }
  return bytes;
}

const FIRST_SECONDS = 0.5;
const STRIDE_SECONDS = 0.6;
const MAX_SECONDS = 12;
const FINAL_MIN_SECONDS = 0.3;

function concatInt16(chunks) {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Int16Array(length);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

function audible(samples) {
  if (!samples.length) return false;
  const step = Math.max(1, Math.floor(samples.length / 2000));
  let energy = 0, count = 0;
  for (let index = 0; index < samples.length; index += step) {
    const value = samples[index] / 32768;
    energy += value * value;
    count++;
  }
  return Math.sqrt(energy / count) > 0.005;
}

export function lastPauseCut(samples, sampleRate, forced) {
  const frame = Math.max(1, Math.round(sampleRate * 0.02));
  const span = 15;
  const count = Math.floor(samples.length / frame);
  if (count <= 75 + span) return null;
  const energy = new Float64Array(count);
  for (let index = 0; index < count; index++) {
    let total = 0;
    const base = index * frame;
    for (let offset = 0; offset < frame; offset++) {
      const value = samples[base + offset] / 32768;
      total += value * value;
    }
    energy[index] = Math.sqrt(total / frame);
  }
  const sorted = Array.from(energy).sort((left, right) => left - right);
  const speech = sorted[Math.floor(count * 8 / 10)];
  if (speech <= 0.002) return forced ? samples.length : null;
  const smooth = [];
  let window = 0;
  for (let index = 0; index < span; index++) window += energy[index];
  smooth.push(window / span);
  for (let index = 1; index <= count - span; index++) {
    window += energy[index + span - 1] - energy[index - 1];
    smooth.push(window / span);
  }
  const from = 75;
  const to = smooth.length - 10;
  if (to <= from) return null;
  for (let index = to - 1; index >= from; index--) {
    if (smooth[index] < speech * 0.3) return Math.min(samples.length, (index + Math.floor(span / 2)) * frame);
  }
  if (!forced) return null;
  const begin = Math.max(from, Math.floor(count * 2 / 3));
  if (begin >= to) return samples.length;
  let quietest = begin;
  for (let index = begin + 1; index < to; index++) if (smooth[index] < smooth[quietest]) quietest = index;
  return Math.min(samples.length, (quietest + Math.floor(span / 2)) * frame);
}

export class PCMRecorder {
  constructor(audio, { onClip = () => {}, maxBytes = 120 * 1024 * 1024 } = {}) {
    this.audio = audio; this.onClip = onClip; this.maxBytes = maxBytes; this.state = 'inactive';
    this.chunks = []; this.clip = []; this.samples = 0; this.clipSamples = 0; this.previewSamples = 0;
  }
  start() {
    const context = this.audio.context;
    this.node = context.createScriptProcessor(4096, 1, 1);
    this.source = context.createMediaStreamSource(this.audio.destination.stream);
    this.source.connect(this.node); this.node.connect(context.destination);
    this.state = 'recording';
    this.node.onaudioprocess = event => {
      if (this.state !== 'recording') return;
      this.addSamples(event.inputBuffer.getChannelData(0));
    };
  }
  addSamples(input) {
    if (this.state !== 'recording') return;
    const pcm = Int16Array.from(input, sample => Math.round(Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 32768 : 32767)));
    this.chunks.push(pcm); this.clip.push(pcm); this.samples += pcm.length; this.clipSamples += pcm.length;
    this.emitCaption(false);
    if (this.samples * 2 >= this.maxBytes) this.onlimit?.();
  }
  emitCaption(final) {
    const rate = this.audio.context.sampleRate;
    if (!this.clipSamples) return;
    const minFinal = Math.round(rate * FINAL_MIN_SECONDS);
    if (final && this.clipSamples < minFinal) {
      this.clip = []; this.clipSamples = 0; this.previewSamples = 0; return;
    }
    if (!final && this.clipSamples < Math.round(rate * FIRST_SECONDS)) return;
    const samples = concatInt16(this.clip);
    const start = (this.samples - this.clipSamples) / rate;
    const max = Math.round(rate * MAX_SECONDS);
    const forced = final || samples.length >= max;
    const window = samples.length > max ? samples.subarray(0, max) : samples;
    const cut = forced ? (lastPauseCut(window, rate, true) ?? window.length) : lastPauseCut(window, rate, false);
    if (!cut) {
      const stride = Math.round(rate * STRIDE_SECONDS);
      if (this.previewSamples && this.clipSamples - this.previewSamples < stride) return;
      if (!audible(window)) return;
      this.previewSamples = this.clipSamples;
      this.onClip(encodeWav([window], rate), start, false);
      return;
    }
    this.onClip(encodeWav([window.subarray(0, cut)], rate), start, true);
    const rest = samples.subarray(cut);
    this.clip = rest.length ? [rest] : [];
    this.clipSamples = rest.length;
    this.previewSamples = 0;
    if (rest.length >= Math.round(rate * FIRST_SECONDS)) this.emitCaption(final);
  }
  flushClip() { this.emitCaption(true); }
  snapshot(start, end) {
    const chunks = [];
    let offset = 0;
    for (const chunk of this.chunks) {
      if (offset >= end) break;
      if (offset + chunk.length > start) chunks.push(chunk.subarray(Math.max(0, start - offset), end - offset));
      offset += chunk.length;
    }
    return encodeWav(chunks, this.audio.context.sampleRate);
  }
  pause() { this.state = 'paused'; this.flushClip(); }
  resume() { this.state = 'recording'; }
  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive'; this.node?.disconnect(); this.source?.disconnect(); if (this.node) this.node.onaudioprocess = null;
    this.flushClip();
    const data = new Blob([encodeWav(this.chunks, this.audio.context.sampleRate)], { type: 'audio/wav' });
    this.chunks = [];
    this.ondataavailable?.({ data });
    void this.onstop?.();
  }
}
