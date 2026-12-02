import https from 'node:https';
import dgram from 'node:dgram';
import { randomBytes, createHash } from 'node:crypto';
import { Command, Reassembler } from '../protocol/index.mjs';
import { D3200Session } from './session.mjs';

export function privateDeviceHost(host) {
  if (typeof host !== 'string' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  const parts = host.split('.').map(Number);
  return parts.every(n => n <= 255) && (parts[0] === 10 || parts[0] === 192 && parts[1] === 168 || parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31);
}
export function websocketFrame(opcode, bytes) {
  bytes = Buffer.from(bytes); const mask = randomBytes(4);
  const header = Buffer.alloc(bytes.length < 126 ? 2 : bytes.length <= 65535 ? 4 : 10);
  header[0] = 0x80 | opcode;
  if (header.length === 2) header[1] = 0x80 | bytes.length;
  else if (header.length === 4) { header[1] = 0xfe; header.writeUInt16BE(bytes.length, 2); }
  else { header[1] = 0xff; header.writeBigUInt64BE(BigInt(bytes.length), 2); }
  const masked = Buffer.from(bytes); for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}
export class WebSocketMessages {
  constructor({ onBinary, onPing = () => {}, onClose = () => {}, maxBytes = 64 * 1024 * 1024 }) { Object.assign(this, { onBinary, onPing, onClose, maxBytes }); this.buffer = Buffer.alloc(0); this.fragments = []; this.fragmentSize = 0; }
  feed(bytes) {
    if (this.buffer.length + bytes.length > this.maxBytes + 14) throw new Error('Wi-Fi message exceeds limit');
    this.buffer = Buffer.concat([this.buffer, bytes]);
    while (this.buffer.length >= 2) {
      const first = this.buffer[0], second = this.buffer[1], opcode = first & 15, final = Boolean(first & 128);
      if (first & 112 || second & 128) throw new Error('Invalid device WebSocket frame');
      let length = second & 127, offset = 2;
      if (length === 126) { if (this.buffer.length < 4) return; length = this.buffer.readUInt16BE(2); offset = 4; }
      if (length === 127) { if (this.buffer.length < 10) return; const large = this.buffer.readBigUInt64BE(2); if (large > BigInt(this.maxBytes)) throw new Error('Wi-Fi message exceeds limit'); length = Number(large); offset = 10; }
      if (length > this.maxBytes || opcode >= 8 && (!final || length > 125)) throw new Error('Invalid device WebSocket length');
      if (this.buffer.length < offset + length) return;
      const payload = this.buffer.subarray(offset, offset + length); this.buffer = this.buffer.subarray(offset + length);
      if (opcode === 8) { this.onClose(); return; }
      if (opcode === 9) { this.onPing(payload); continue; }
      if (opcode === 10) continue;
      if (![0, 1, 2].includes(opcode) || opcode === 0 && !this.fragmentType || opcode !== 0 && this.fragmentType) throw new Error('Invalid device WebSocket continuation');
      if (opcode) this.fragmentType = opcode;
      this.fragmentSize += payload.length; if (this.fragmentSize > this.maxBytes) throw new Error('Wi-Fi message exceeds limit');
      this.fragments.push(payload);
      if (final) { const message = Buffer.concat(this.fragments); const type = this.fragmentType; this.fragments = []; this.fragmentSize = 0; this.fragmentType = null; if (type === 2) this.onBinary(message); }
    }
  }
}
export function startWiFiHeartbeat({ host, localAddress, createSocket = dgram.createSocket }) {
  if (!privateDeviceHost(host)) throw new Error('Invalid heartbeat endpoint');
  const socket = createSocket('udp4');
  let timer, stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true; clearInterval(timer);
    try { socket.close(); } catch {}
  };
  socket.on('error', stop); socket.unref();
  socket.bind(0, localAddress, () => {
    if (stopped) return;
    timer = setInterval(() => {
      try { socket.send(Buffer.from('ping'), 32003, host, () => {}); } catch { stop(); }
    }, 100);
    timer.unref();
  });
  return stop;
}
export class DeviceWiFiTransport {
  constructor({ host, port, localAddress, timeoutMs = 10000 }) {
    if (!privateDeviceHost(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid device hotspot endpoint');
    if (localAddress !== undefined && !privateDeviceHost(localAddress)) throw new Error('Invalid hotspot interface address');
    Object.assign(this, { host, port, localAddress, timeoutMs }); this.listeners = new Set(); this.disconnections = new Set();
  }
  onData(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  onDisconnect(fn) { this.disconnections.add(fn); return () => this.disconnections.delete(fn); }
  async connect() {
    const key = randomBytes(16).toString('base64');
    await new Promise((resolve, reject) => {
      const request = https.request({ hostname: this.host, port: this.port, localAddress: this.localAddress, path: '/', method: 'GET', rejectUnauthorized: false, agent: false, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' } });
      this.request = request;
      request.setTimeout(this.timeoutMs, () => request.destroy(new Error('设备 Wi-Fi 连接超时')));
      request.once('error', reject); request.once('response', response => { response.resume(); reject(new Error('设备没有升级 WebSocket')); });
      request.once('upgrade', (response, socket, head) => {
        const expected = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        if (response.headers['sec-websocket-accept'] !== expected) { socket.destroy(); reject(new Error('Invalid device WebSocket handshake')); return; }
        this.socket = socket; socket.setTimeout(0);
        this.stopHeartbeat?.(); this.stopHeartbeat = startWiFiHeartbeat(this);
        const messages = new WebSocketMessages({ onBinary: bytes => { for (const fn of this.listeners) fn(bytes); }, onPing: bytes => socket.write(websocketFrame(10, bytes)), onClose: () => this.disconnect() });
        socket.on('data', bytes => { if (this.socket !== socket) return; try { messages.feed(bytes); } catch (error) { socket.destroy(error); } });
        socket.on('error', error => { if (this.socket === socket) this.lost(error); }); socket.on('close', () => { if (this.socket === socket) this.lost(new Error('设备 Wi-Fi 已断开')); });
        try { if (head.length) messages.feed(head); resolve(); } catch (error) { socket.destroy(); reject(error); }
      });
      request.end();
    });
  }
  lost(error) { this.stopHeartbeat?.(); this.stopHeartbeat = null; if (!this.socket) return; const socket = this.socket; this.socket = null; socket.destroy(); for (const fn of this.disconnections) fn(error); }
  text(text) { if (!this.socket) throw new Error('设备 Wi-Fi 未连接'); this.socket.write(websocketFrame(1, Buffer.from(text))); }
  write(command) {
    if (command[5] !== 26 || command[6] !== 7) throw new Error('Unsupported Wi-Fi command');
    this.text(Command.wifiPullText(command.readUInt32LE(13), { offset: command.readUInt32LE(9) }));
  }
  async disconnect() { this.request?.destroy(new Error('设备 Wi-Fi 已取消')); this.request = null; const socket = this.socket; if (!socket) return; this.lost(new Error('设备 Wi-Fi 已断开')); socket.destroy(); }
  finishFile() { this.text(Command.wifiDoneText()); }
  finish() { if (this.socket) this.text('FINISH'); }
}
export function authenticatedWiFiSession(transport, crypto, { maxReconnects = 2, onReconnect = () => {}, ...options } = {}) {
  if (!Number.isInteger(maxReconnects) || maxReconnects < 0 || maxReconnects > 10) throw new Error('Invalid Wi-Fi reconnect limit');
  const session = new D3200Session(transport, options);
  session.crypto = crypto; session.state = 'ready'; session.recordingState = 'idle';
  session.reassembler = new Reassembler({ validateChecksum: false });
  let recovery = null, attempt = 0, transfer = null;
  session.recoverTransfer = error => {
    if (recovery || session.state !== 'ready') return recovery;
    const pending = session.pending, generation = session.generation;
    if (pending !== transfer) { transfer = pending; attempt = 0; }
    recovery = Promise.resolve().then(async () => {
      while (session.state === 'ready' && session.generation === generation) {
        if (attempt++ >= maxReconnects) throw new Error(`Wi-Fi 连接反复中断：${error.message}`);
        onReconnect({ attempt, maxReconnects });
        // Retire the old socket before opening another; this callback is already guarded.
        await transport.disconnect();
        if (session.state !== 'ready' || session.generation !== generation) return;
        try { await transport.connect(); } catch (nextError) { error = nextError; continue; }
        if (session.state !== 'ready' || session.generation !== generation) { await transport.disconnect(); return; }
        try { if (pending && session.pending === pending) await pending.restart(); } catch (nextError) { error = nextError; continue; }
        return;
      }
    }).catch(error => session.close(error)).finally(() => { recovery = null; });
    return recovery;
  };
  const download = session.downloadFile.bind(session);
  session.downloadFile = async (...args) => { if (recovery) await recovery; return download(...args); };
  session.unsubscribers = [transport.onData(bytes => {
    for (const packet of session.reassembler.feed(bytes)) {
      if (packet.matches(26, 6)) { void session.close(new Error('密盒开始录音了，快传中止')); break; }
      session.pending?.receive(packet);
    }
  }), transport.onDisconnect(error => { void session.recoverTransfer(error); })];
  return session;
}
