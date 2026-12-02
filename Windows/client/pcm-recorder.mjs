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

export class PCMRecorder {
  constructor(audio, { onClip = () => {}, maxBytes = 120 * 1024 * 1024 } = {}) {
    this.audio = audio; this.onClip = onClip; this.maxBytes = maxBytes; this.state = 'inactive';
    this.chunks = []; this.clip = []; this.samples = 0; this.clipSamples = 0;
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
    if (this.clipSamples >= this.audio.context.sampleRate * 8) this.flushClip();
    if (this.samples * 2 >= this.maxBytes) this.onlimit?.();
  }
  flushClip() {
    if (!this.clipSamples) return;
    this.onClip(encodeWav(this.clip, this.audio.context.sampleRate), (this.samples - this.clipSamples) / this.audio.context.sampleRate);
    this.clip = []; this.clipSamples = 0;
  }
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
