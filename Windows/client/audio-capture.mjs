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
  async open(displayPromise, preferences = {}) {
    try {
      if (displayPromise) {
        const display = await this.retain(displayPromise);
        display.getVideoTracks().forEach(track => track.stop());
      }
      if (this.mode !== 'system') {
        const prefs = typeof preferences === 'function' ? await preferences() : preferences;
        if (this.closed) throw new Error('录音已取消');
        const labels = { echoCancellation: '回声消除 / Echo cancellation', noiseSuppression: '降噪 / Noise suppression', autoGainControl: '自动增益 / Automatic gain control' };
        const requested = Object.fromEntries(Object.keys(labels).map(key => [key, prefs?.[key] !== false]));
        const audio = {};
        const supported = navigator.mediaDevices.getSupportedConstraints();
        for (const [key, enabled] of Object.entries(requested)) {
          if (supported[key]) audio[key] = { exact: enabled };
          else if (enabled) throw new Error(`不支持 ${labels[key]}。请在设置中关闭此项后重试。Unsupported; turn this setting off and retry.`);
        }
        const microphone = await this.retain(navigator.mediaDevices.getUserMedia({ audio: Object.keys(audio).length ? audio : true, video: false }));
        this.microphoneSettings = microphone.getAudioTracks()[0].getSettings();
        this.microphoneProcessing = Object.fromEntries(Object.entries(requested).map(([key, enabled]) => [key, { requested: enabled, actual: this.microphoneSettings[key] ?? null }]));
        for (const [key, { exact }] of Object.entries(audio)) {
          if (this.microphoneSettings[key] !== exact && !(exact === false && this.microphoneSettings[key] === undefined)) {
            throw new Error(`未能应用 ${labels[key]} (${key})。请检查设备或调整此设置后重试。Check your device or change this setting and retry.`);
          }
        }
      }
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
