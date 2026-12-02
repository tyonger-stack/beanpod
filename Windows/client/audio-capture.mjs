export class AudioCapture {
  constructor(mode, onEnded) {
    if (!['microphone', 'system', 'both'].includes(mode)) throw new Error('Invalid capture source');
    this.mode = mode;
    this.onEnded = onEnded;
    this.streams = [];
    this.closed = false;
  }
  async retain(promise) {
    const stream = await promise;
    if (this.closed) { stream.getTracks().forEach(track => track.stop()); throw new Error('录音已取消'); }
    this.streams.push(stream);
    if (!stream.getAudioTracks().length) throw new Error('所选来源没有音频，未开始录音');
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => { if (!this.closed) this.onEnded(); });
    return stream;
  }
  async open(displayPromise) {
    try {
      if (displayPromise) {
        const display = await this.retain(displayPromise);
        display.getVideoTracks().forEach(track => track.stop());
      }
      if (this.mode !== 'system') await this.retain(navigator.mediaDevices.getUserMedia({ audio: true, video: false }));
      if (this.closed || this.streams.some(stream => stream.getAudioTracks().some(track => track.readyState !== 'live'))) throw new Error('音频来源已结束');
      this.context = new AudioContext({ sampleRate: 16000 });
      this.destination = this.context.createMediaStreamDestination();
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 1024;
      this.samples = new Float32Array(this.analyser.fftSize);
      this.nodes = this.streams.map(stream => {
        const source = this.context.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
        source.connect(this.destination);
        source.connect(this.analyser);
        return source;
      });
      await this.context.resume();
      if (this.closed) throw new Error('录音已取消');
      return this.destination.stream;
    } catch (error) { await this.close(); throw error; }
  }
  level() {
    if (!this.analyser || this.closed) return 0;
    this.analyser.getFloatTimeDomainData(this.samples);
    const energy = this.samples.reduce((sum, value) => sum + value * value, 0);
    return Math.min(1, Math.sqrt(energy / this.samples.length) * 4);
  }
  async close() {
    this.closed = true;
    this.streams.forEach(stream => stream.getTracks().forEach(track => track.stop()));
    this.destination?.stream.getTracks().forEach(track => track.stop());
    this.nodes?.forEach(node => node.disconnect());
    if (this.context && this.context.state !== 'closed') {
      this.closePromise ||= this.context.close();
      await this.closePromise;
    }
  }
}
