// Adapted from Voxt internal/dsp and internal/vad. See licenses/Voxt-NOTICE.txt.
const db = power => power > 0 ? Math.max(-120, 10 * Math.log10(power)) : -120;
const gain = value => 10 ** (value / 20);
const round = value => Math.sign(value) * Math.round(Math.abs(value));
const pcm16 = value => Math.max(-32768, Math.min(32767, round(value)));
function level(samples) {
  let sum = 0, peak = 0;
  for (const value of samples) { sum += value * value; peak = Math.max(peak, Math.abs(value)); }
  return [db(sum / Math.max(1, samples.length) / 32768 ** 2), peak ? 20 * Math.log10(peak / 32768) : -120];
}
export function voxtGain(speech, floor, peak) {
  let value = 0;
  if (speech <= -120 || !Number.isFinite(speech)) return 0;
  if (speech < -23) value = Math.max(0, Math.min(-23 - speech, 12, -50 - floor, 5 - peak));
  else if (speech > -12) value = Math.max(-12 - speech, -6);
  return Math.abs(value) < 0.5 ? 0 : value;
}
export class VoxtHighPass {
  constructor(rate = 16000) {
    this.sections = [0.5411961001461970, 1.3065629648763766].map(q => {
      const w = 2 * Math.PI * Math.min(80, rate / 5) / rate, cw = Math.cos(w), alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
      return { b0: (1 + cw) / 2 / a0, b1: -(1 + cw) / a0, b2: (1 + cw) / 2 / a0, a1: -2 * cw / a0, a2: (1 - alpha) / a0, s1: 0, s2: 0 };
    });
    this.primed = false;
  }
  process(samples) {
    const out = new Int16Array(samples.length);
    if (!samples.length) return out;
    if (!this.primed) {
      const count = Math.min(samples.length, 320);
      let sum = 0;
      for (let i = 0; i < count; i++) sum += samples[i];
      const f = this.sections[0];
      f.s2 = f.b2 * sum / count; f.s1 = f.b1 * sum / count + f.s2;
      this.primed = true;
    }
    for (let i = 0; i < samples.length; i++) {
      let x = samples[i];
      for (const f of this.sections) {
        const y = f.b0 * x + f.s1;
        f.s1 = f.b1 * x - f.a1 * y + f.s2; f.s2 = f.b2 * x - f.a2 * y; x = y;
      }
      out[i] = pcm16(x);
    }
    return out;
  }
}
class Detector {
  constructor(frame, floor = -50, keepSegments = true) {
    Object.assign(this, { frame, floor, pos: 0, speaking: false, run: 0, hang: 0, segments: keepSegments ? [] : null, recent: [], recentPos: 0 });
  }
  step(e) {
    const start = this.pos, end = start + this.frame;
    this.pos = end; this.recent[this.recentPos] = e; this.recentPos = (this.recentPos + 1) % 125;
    if (this.speaking) {
      if (this.recent.length === 125) {
        const lo = Math.min(...this.recent), hi = Math.max(...this.recent);
        if (lo > -96 && hi <= -24 && hi - lo <= 4 && lo > this.floor) this.floor = lo;
      }
      if (e >= this.floor + 6 && e > -60) { this.lastEnd = end; this.hang = 0; }
      else if (++this.hang >= 15) { this.segments?.push([this.segStart, this.lastEnd]); this.speaking = false; this.run = 0; }
      if (e < this.floor && e > -96) this.floor += (e - this.floor) * 0.5;
      return;
    }
    if (e > this.floor + 10 && e > -60) {
      if (this.run === 0) this.runStart = start;
      if (++this.run >= 3) { this.speaking = true; this.segStart = this.runStart; this.lastEnd = end; this.hang = 0; }
      return;
    }
    this.run = 0;
    if (e > -96) this.floor += (e - this.floor) * (e < this.floor ? 0.5 : 1 - Math.exp(-20 / 750));
  }
}
class Limiter {
  constructor(rate) { this.g = 1; this.rel = Math.exp(-1000 / (50 * rate)); this.ceil = 32768 * gain(-1); }
  process(x) {
    this.g = 1 - (1 - this.g) * this.rel;
    if (Math.abs(x) * this.g > this.ceil) this.g = this.ceil / Math.abs(x);
    return pcm16(x * this.g);
  }
}
export function processVoxtFile(samples, rate = 16000) {
  const out = new VoxtHighPass(rate).process(samples), frame = Math.max(1, Math.floor(rate * 0.02));
  const levels = [];
  for (let at = 0; at + frame <= out.length; at += frame) levels.push(level(out.subarray(at, at + frame))[0]);
  const sorted = levels.filter(e => e > -96).sort((a, b) => a - b);
  let floor = -50;
  if (sorted.length) {
    const p10 = sorted[Math.floor((sorted.length - 1) * 0.1)], p90 = sorted[Math.floor((sorted.length - 1) * 0.9)];
    floor = sorted.length >= 25 && p90 - p10 <= 4 && p90 <= -24 ? p10 : Math.min(p10, -50);
  }
  const det = new Detector(frame, floor);
  for (const e of levels) det.step(e);
  if (det.speaking) det.segments.push([det.segStart, out.length]);
  let power = 0;
  const peaks = [];
  for (const [start, end] of det.segments) for (let at = start; at + frame <= end; at += frame) {
    const [e, pk] = level(out.subarray(at, at + frame));
    if (e >= det.floor + 6 && e > -60) { power += 10 ** (e / 10); peaks.push(pk); }
  }
  peaks.sort((a, b) => a - b);
  const applied = peaks.length ? voxtGain(db(power / peaks.length), det.floor, peaks[Math.floor((peaks.length - 1) * 0.99)]) : 0;
  const lim = new Limiter(rate), multiplier = gain(applied);
  for (let i = 0; i < out.length; i++) out[i] = lim.process(out[i] * multiplier);
  return out;
}
export class VoxtStream {
  constructor(rate = 16000) {
    this.hp = new VoxtHighPass(rate); this.frame = Math.max(1, Math.floor(rate * 0.02)); this.det = new Detector(this.frame, -50, false);
    Object.assign(this, { pending: [], recent: [], speaking: false, n: 0, power: 0, peak: -120, want: 0, g: 0, started: false });
    this.limiter = new Limiter(rate);
    this.rise = 1 - Math.exp(-1000 / (500 * rate)); this.fall = 1 - Math.exp(-1000 / (100 * rate)); this.fast = 1 - Math.exp(-1000 / (10 * rate));
  }
  add(e, pk) {
    this.n++;
    this.power += (10 ** (e / 10) - this.power) * (this.n <= 50 ? 1 / this.n : 1 - Math.exp(-20 / 3000));
    this.peak = Math.max(pk, this.peak - 0.02);
  }
  process(samples) {
    const out = this.hp.process(samples);
    const buffered = new Int16Array(this.pending.length + out.length); buffered.set(this.pending); buffered.set(out, this.pending.length);
    let offset = 0;
    for (; offset + this.frame <= buffered.length; offset += this.frame) {
      const [e, pk] = level(buffered.subarray(offset, offset + this.frame)); this.det.step(e);
      const accepts = value => value >= this.det.floor + 6 && value > -60;
      if (this.det.speaking && !this.speaking) for (const [re, rp] of this.recent) if (accepts(re)) this.add(re, rp);
      this.speaking = this.det.speaking;
      if (this.speaking) { this.recent = []; if (accepts(e)) this.add(e, pk); }
      else { this.recent.push([e, pk]); if (this.recent.length > 3) this.recent.shift(); }
    }
    this.pending = buffered.slice(offset);
    if (this.n >= 3) this.want = voxtGain(db(this.power), this.det.floor, this.peak);
    const fast = !this.started && this.n >= 3;
    if (fast) this.started = true;
    for (let i = 0; i < out.length; i++) {
      this.g += (this.want - this.g) * (fast ? this.fast : this.want < this.g ? this.fall : this.rise);
      out[i] = this.limiter.process(out[i] * gain(this.g));
    }
    return out;
  }
}
