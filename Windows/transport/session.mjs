import { Command, CryptoSession, Reassembler, parseDeviceInfo, parseFileList, parseFileHead, parseSlices, OggOpus } from '../protocol/index.mjs';

export class D3200Session {
  constructor(transport, { timeoutMs = 8000, maxResumes = 200, maxAudioBytes = 512 * 1024 * 1024, onRecordingState = () => {}, onLiveChunk = () => {}, onLiveError = () => {} } = {}) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || !Number.isInteger(maxResumes) || maxResumes < 0 || !Number.isSafeInteger(maxAudioBytes) || maxAudioBytes < 160) throw new Error('Invalid session limits');
    this.transport = transport;
    this.timeoutMs = timeoutMs;
    this.maxResumes = maxResumes;
    this.maxAudioBytes = maxAudioBytes;
    if (typeof onRecordingState !== 'function') throw new Error('Invalid recording state callback');
    this.onRecordingState = onRecordingState;
    this.onLiveChunk = onLiveChunk; this.onLiveError = onLiveError; this.live = null;
    this.recordingState = null;
    this.activeFileID = 0;
    this.state = 'disconnected';
    this.reassembler = new Reassembler();
    this.pending = null;
    this.busy = false;
    this.unsubscribers = [];
    this.generation = 0;
  }

  async connect() {
    if (this.state !== 'disconnected') throw new Error('Session is already connected or connecting');
    this.state = 'connecting';
    const generation = ++this.generation;
    this.crypto = new CryptoSession();
    this.reassembler.reset();
    this.unsubscribers = [this.transport.onData(bytes => {
      if (this.generation !== generation) return;
      for (const packet of this.reassembler.feed(bytes)) {
        if (this.generation !== generation) return;
        if (this.state === 'ready' && packet.matches(24, 130) && packet.isSuccess && packet.payload.length === 1 && packet.payload[0] <= 2) {
          this.recordingState = ['idle', 'recording', 'paused'][packet.payload[0]];
          if (this.recordingState === 'idle') this.activeFileID = 0;
          this.onRecordingState(this.recordingState);
        }
        if (this.state === 'ready' && packet.matches(26, 6) && packet.isSuccess && packet.payload.length >= 4 && packet.payload.readUInt32LE(0)) {
          this.activeFileID = packet.payload.readUInt32LE(0);
          this.recordingState = 'recording';
          this.onRecordingState(this.recordingState);
        }
        if (this.generation !== generation) return;
        if (this.live?.streaming && packet.type === 26 && [7, 8, 18, 10].includes(packet.id)) this.receiveLive(packet);
        this.pending?.receive(packet);
      }
    }), this.transport.onDisconnect(() => {
      if (this.generation === generation) this.close(new Error('Device disconnected'));
    })];
    try {
      await this.exchange(() => {}, pending => Promise.resolve(this.transport.connect()).then(() => {
        if (this.pending !== pending || this.state !== 'connecting') throw new Error('Connection cancelled');
        pending.finish(null, true);
      }));
      const reply = await this.request(Command.keyExchange(this.crypto.publicKey), p => p.matches(46, 1));
      if (!this.crypto.completeHandshake(reply)) throw new Error('Device key exchange failed');
      await this.request(Command.syncTime(), p => p.matches(1, 166));
      const info = await this.readInfo();
      this.state = 'ready';
      this.recordingState = info.recording ? 'recording' : 'idle';
      return info;
    } catch (error) {
      if (this.generation === generation) this.close(error);
      throw error;
    }
  }

  close(error = new Error('Session disconnected')) {
    this.state = 'disconnected';
    this.recordingState = null;
    this.activeFileID = 0;
    this.generation++;
    this.crypto = null;
    this.live = null;
    this.pending?.finish(error);
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe?.();
    this.reassembler.reset();
    try { return Promise.resolve(this.transport.disconnect()).catch(() => {}); }
    catch { return Promise.resolve(); }
  }

  async disconnect() {
    await this.close();
  }

  exchange(handle, send) {
    if (this.pending) return Promise.reject(new Error('Another command is pending'));
    return new Promise((resolve, reject) => {
      let timer;
      const pending = {
        touch: () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            const error = new Error('Device response timed out');
            if (this.recoverTransfer && pending.restart) void this.recoverTransfer(error);
            else this.close(error);
          }, this.timeoutMs);
        },
        finish: (error, value) => {
          if (this.pending !== pending) return;
          clearTimeout(timer);
          this.pending = null;
          error ? reject(error) : resolve(value);
        },
        receive: packet => {
          try { handle(packet, pending); } catch (error) { pending.finish(error); }
        },
      };
      this.pending = pending;
      pending.touch();
      Promise.resolve().then(() => {
        if (this.pending === pending) return send(pending);
      }).catch(error => pending.finish(error));
    });
  }

  request(command, matches) {
    return this.exchange((packet, pending) => {
      if (!matches(packet)) return;
      if (!packet.isSuccess) throw new Error(`Device rejected command ${packet.type}/${packet.id}`);
      pending.finish(null, packet);
    }, () => this.transport.write(command));
  }

  async operation(run) {
    if (this.state !== 'ready') throw new Error('Device session is not ready');
    if (this.busy) throw new Error('Device session is busy');
    this.busy = true;
    const generation = this.generation;
    try { return await run(); }
    catch (error) { if (this.generation === generation) this.close(error); throw error; }
    finally { this.busy = false; }
  }

  async readInfo() {
    const info = parseDeviceInfo(await this.request(Command.deviceInfo(), p => p.matches(1, 1)));
    if (!info) throw new Error('Malformed device information');
    return info;
  }

  getDeviceInfo() { return this.operation(() => this.readInfo()); }

  startRecording() { return this.#controlRecording(Command.startRecording(), 1); }
  pauseRecording() { return this.#controlRecording(Command.pauseRecording(), 2); }
  stopRecording() { return this.#controlRecording(Command.stopRecording(), 0); }

  #controlRecording(command, expectedOperation) {
    return this.operation(async () => {
      const generation = this.generation;
      const reply = await this.request(command, p => p.matches(24, 130));
      if (this.generation !== generation || this.state !== 'ready') throw new Error('Device disconnected');
      if (reply.payload.length !== 1 || reply.payload[0] !== expectedOperation) throw new Error('Invalid recording control acknowledgement');
      return reply;
    });
  }

  async startLive(id) {
    if (this.state !== 'ready' || this.recordingState !== 'recording' || !Number.isInteger(id) || id <= 0) return;
    if (this.live?.streaming && this.live.id === id) return;
    if (!this.live || this.live.id !== id) this.live = { id, next: 0, pending: new Map(), chunks: [], first: 0 };
    this.live.streaming = true; this.live.decryptor = null;
    try { await this.transport.write(Command.pullFile(id, { offset: this.live.next * 166, realtime: true })); }
    catch (error) { this.live.streaming = false; this.onLiveError(error); }
  }

  flushLive() {
    const live = this.live;
    if (!live?.chunks.length) return;
    this.onLiveChunk({ ogg: OggOpus.muxPackets(live.chunks), start: live.first * .02 });
    live.chunks = []; live.first = live.next;
  }

  async stopLive() {
    if (!this.live?.streaming) return;
    this.live.streaming = false; this.flushLive(); this.live.pending.clear();
    try { await this.transport.write(Command.stopTransfer()); } catch (error) { this.onLiveError(error); }
  }

  receiveLive(packet) {
    const live = this.live;
    try {
      if (!packet.isSuccess) throw new Error('设备拒绝实时音频传输');
      if (packet.id === 7) {
        const head = parseFileHead(packet);
        if (!head || head.fileID !== live.id || head.errorCode) throw new Error('实时音频文件头无效');
        live.decryptor = this.crypto.fileDecryptor(head);
        if (!live.decryptor) throw new Error('实时音频密钥无法解开');
      } else if (packet.id === 8 || packet.id === 18) {
        if (!live.decryptor) return;
        const slices = parseSlices(packet);
        if (!slices.length) throw new Error('实时音频切片无效');
        for (const slice of slices) {
          if (slice.sequence < live.next) continue;
          if (slice.sequence - live.next > 500 || live.pending.size >= 500) throw new Error('实时音频丢包过多，请录完后完整转写');
          live.pending.set(slice.sequence, live.decryptor.decrypt(slice.data, slice.sequence));
        }
        while (live.pending.has(live.next)) {
          live.chunks.push(live.pending.get(live.next)); live.pending.delete(live.next++);
          if (live.chunks.length >= 200) this.flushLive();
        }
      } else if (packet.id === 10) this.flushLive();
    } catch (error) { live.streaming = false; live.pending.clear(); live.chunks = []; void Promise.resolve(this.transport.write(Command.stopTransfer())).catch(() => {}); this.onLiveError(error); }
  }

  configureWiFi(credentials) {
    return this.operation(async () => {
      const packet = await this.request(Command.wifiConfig(credentials), p => p.matches(26, 5));
      if (packet.payload.length < 6) throw new Error('Invalid Wi-Fi endpoint');
      return { host: [...packet.payload.subarray(0, 4)].reverse().join('.'), port: packet.payload.readUInt16LE(4) };
    });
  }

  deleteFile(id) {
    if (!Number.isInteger(id) || id < 0 || id > 0xffffffff) return Promise.reject(new Error('Invalid device file ID'));
    return this.operation(() => this.request(Command.deleteFile(id), p => p.matches(26, 16)));
  }

  listFiles() {
    return this.operation(async () => {
      const files = new Map();
      let activeFileID = 0;
      for (let page = 0; page <= 200; page++) {
        const parsed = parseFileList(await this.request(Command.listFiles(page), p => p.matches(27, 14) || p.matches(26, 14)));
        if (!parsed) throw new Error('Malformed file list');
        if (parsed.activeFileID) activeFileID = parsed.activeFileID;
        let added = 0;
        for (const file of parsed.files) {
          if (!files.has(file.id)) added++;
          files.set(file.id, file);
        }
        if (!parsed.hasMore) { this.activeFileID = activeFileID; return { files: [...files.values()], activeFileID, complete: true }; }
        if (!added) throw new Error('File listing made no progress');
      }
      throw new Error('File list exceeded page limit');
    });
  }

  downloadFile(id, { audioBytes = null, onProgress = () => {} } = {}) {
    if (this.live?.streaming) return Promise.reject(new Error('实时音频正在传送，请结束录音后下载'));
    return this.operation(async () => {
      const slices = new Map(), marks = new Set();
      let expected = audioBytes, decryptor = null, resumes = 0, previousCount = -1;
      const checkSize = size => {
        if (!Number.isSafeInteger(size) || size < 0 || size % 160 || size > this.maxAudioBytes) throw new Error('Invalid or oversized audio length');
      };
      if (expected !== null) checkSize(expected);
      const command = Command.pullFile(id);
      return this.exchange((packet, pending) => {
        if (![7, 8, 18, 10].includes(packet.id) || packet.type !== 26) return;
        if (!packet.isSuccess) throw new Error('Device rejected file transfer');
        pending.touch();
        if (packet.id === 7) {
          const head = parseFileHead(packet);
          if (!head || head.fileID !== id) throw new Error('Invalid file header or wrong file');
          if (head.errorCode) throw new Error(`Device file error ${head.errorCode}`);
          decryptor = this.crypto.fileDecryptor(head);
          if (!decryptor) throw new Error('Cannot decrypt file key');
          if (head.audioBytes !== null) {
            checkSize(head.audioBytes);
            if (expected !== null && expected !== head.audioBytes) throw new Error('File size disagrees with listing');
            expected = head.audioBytes;
          }
          if (expected === null) throw new Error('An authoritative total audio length is required; refresh the file listing');
          return;
        }
        if (packet.id === 8 || packet.id === 18) {
          if (!decryptor) throw new Error('Audio arrived before file header');
          const parsed = parseSlices(packet);
          if (!parsed.length || ![0, 165].includes(packet.payload.length % 166)) throw new Error('Malformed audio slice');
          for (const slice of parsed) {
            if (slice.offset + 160 > this.maxAudioBytes || (expected !== null && slice.offset >= expected)) throw new Error('Audio slice exceeds file size');
            const plain = decryptor.decrypt(slice.data, slice.sequence);
            if (slices.has(slice.sequence) && !slices.get(slice.sequence).equals(plain)) throw new Error('Conflicting duplicate audio slice');
            slices.set(slice.sequence, plain);
            if (slice.marked) marks.add(slice.sequence);
          }
          onProgress({ id, received: slices.size * 160, expected });
          return;
        }
        if (!decryptor || packet.payload.length < 9 || packet.payload.readUInt32LE(5) !== id) throw new Error('Invalid file completion');
        const doneSize = Math.floor(packet.payload.readUInt32LE(1) / 20) * 160;
        checkSize(doneSize);
        if (doneSize > expected) throw new Error('Completion exceeds expected file size');
        let firstMissing = 0;
        while (slices.has(firstMissing)) firstMissing++;
        if (firstMissing * 160 === expected && slices.size * 160 === expected) {
          const raw = Buffer.concat(Array.from({ length: firstMissing }, (_, sequence) => slices.get(sequence)));
          pending.finish(null, { id, raw, ogg: OggOpus.mux(raw), marks: [...marks].sort((a, b) => a - b).map(sequence => sequence * 0.02) });
          return;
        }
        if (slices.size <= previousCount || resumes++ >= this.maxResumes) throw new Error('Incomplete audio download; missing slices remain');
        previousCount = slices.size;
        decryptor = null;
        Promise.resolve().then(() => {
          if (this.pending === pending) return this.transport.write(Command.pullFile(id, { offset: firstMissing * 166 }));
        }).catch(error => pending.finish(error));
      }, pending => {
        pending.restart = () => {
          let firstMissing = 0;
          while (slices.has(firstMissing)) firstMissing++;
          decryptor = null;
          this.reassembler.reset();
          pending.touch();
          return this.transport.write(Command.pullFile(id, { offset: firstMissing * 166 }));
        };
        return this.transport.write(command);
      });
    });
  }
}
