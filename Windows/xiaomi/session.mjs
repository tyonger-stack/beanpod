import { XiaomiRemoteAudio } from './audio.mjs';
export const XiaomiUUID = Object.freeze({ service: 'ab5e0001-5a21-4f05-bc7d-af01f617b664', transmit: 'ab5e0002-5a21-4f05-bc7d-af01f617b664', audio: 'ab5e0003-5a21-4f05-bc7d-af01f617b664', control: 'ab5e0004-5a21-4f05-bc7d-af01f617b664' });
export class XiaomiVoiceSession {
  constructor({ write, onStart = () => {}, onSamples = () => {}, onEnd = () => {}, onReady = () => {}, onError = () => {} }) {
    Object.assign(this, { write, onStart, onSamples, onEnd, onReady, onError });
    this.decoder = new XiaomiRemoteAudio(); this.state = 'idle'; this.ready = false; this.synced = false;
  }
  send(bytes) { Promise.resolve().then(() => this.write(Uint8Array.from(bytes))).catch(error => this.fail(error)); }
  negotiate(model) {
    if (/ARN9/i.test(model) || !/RC00[13]/i.test(model)) throw new Error('不支持的遥控器型号：' + model);
    this.name = /RC003/i.test(model) ? '小米蓝牙语音遥控器 2 Pro' : '小米蓝牙语音遥控器 2';
    this.negotiating = true;
    this.send([0x0a, 1, 0, 0, 3, 3]);
  }
  fail(error) { this.negotiating = false; this.ready = false; this.end(); this.onError(error); }
  control(bytes) {
    if (bytes[0] === 0x0b && this.negotiating && !this.ready) {
      const codec = (bytes[3] & 3) === 0 ? bytes[4] : bytes[3];
      if (bytes.length < 7 || bytes[1] !== 1 || bytes[2] !== 0 || !(codec & 2) || !(bytes[5] * 256 + bytes[6])) return this.fail(new Error('遥控器不支持 ATVV 1.0 / 16 kHz 语音'));
      this.ready = true; this.onReady(this.name); return;
    }
    if (!this.ready) return;
    switch (bytes[0]) {
      case 0x08:
        if (this.state !== 'idle') return;
        this.decoder.reset(); this.synced = false; this.state = 'requested'; this.send([0x0c, 0]);
        this.timer = setTimeout(() => { this.end(); this.onError(new Error('遥控器未开始传送语音，请重新按住语音键')); }, 3000);
        break;
      case 0x04: {
        const codec = bytes[2] ?? 2, id = bytes[3] ?? 0;
        if (codec !== 2) return this.fail(new Error('遥控器选择了不支持的语音编码'));
        if (this.state === 'streaming') { if (this.id === id) return; this.end(); }
        clearTimeout(this.timer);
        if (!this.synced) this.decoder.reset();
        this.synced = false; this.id = id; this.state = 'streaming'; this.onStart(this.name); break;
      }
      case 0x0a:
        if (bytes.length < 7) return;
        if (bytes[1] !== 2) return this.fail(new Error('遥控器同步编码不是 16 kHz'));
        this.decoder.reset((bytes[4] << 8 | bytes[5]) << 16 >> 16, bytes[6]);
        this.synced = this.state !== 'streaming'; break;
      case 0x00: this.end(); break;
      case 0x0c:
        if (bytes.length >= 3) { this.end(); this.onError(new Error('遥控器麦克风打开失败：' + (bytes[1] * 256 + bytes[2]))); } break;
    }
  }
  audio(bytes) { if (this.ready && this.state === 'streaming') this.onSamples(this.decoder.ingest(bytes)); }
  end() {
    const streaming = this.state === 'streaming'; clearTimeout(this.timer);
    this.state = 'idle'; this.synced = false; this.decoder.reset();
    if (streaming) this.onEnd();
  }
  stop() { if (this.state === 'streaming') this.send([0x0d, this.id]); this.end(); }
  close() { this.ready = false; this.negotiating = false; this.end(); }
}

export class XiaomiBluetoothClient {
  constructor({ bluetooth = navigator.bluetooth, storage = globalThis.localStorage, ...callbacks }) { this.storage = storage; this.bluetooth = bluetooth; this.callbacks = callbacks; this.revision = 0; }
  async restore() {
    const revision=this.revision,id=this.storage?.getItem('beanpod-xiaomi-device');
    if(!id||typeof this.bluetooth.getDevices!=='function')return false;
    const devices=await this.bluetooth.getDevices(),device=devices.find(candidate=>candidate.id===id);
    if(!device||revision!==this.revision)return false;await this.connect(device);return true;
  }
  async connect(pairedDevice = null) {
    this.disconnect();
    const revision = this.revision;
    const device = pairedDevice || await this.bluetooth.requestDevice({ filters: [{ services: [XiaomiUUID.service] }, { namePrefix: '小米' }, { namePrefix: 'Xiaomi' }, { name: 'Mi RC' }], optionalServices: [XiaomiUUID.service, 'device_information'] });
    if (revision !== this.revision) throw new Error('遥控器连接已取消');
    this.device = device;
    const bounded = promise => {
      let timer;
      return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('遥控器连接超时')), 15000); })]).finally(() => clearTimeout(timer));
    };
    const check = () => { if (this.device !== device) throw new Error('遥控器连接已取消'); };
    this.lost = () => { this.disconnect(); this.callbacks.onDisconnect?.(); };
    device.addEventListener('gattserverdisconnected', this.lost);
    try {
      const server = await bounded(device.gatt.connect()); check();
      const service = await bounded(server.getPrimaryService(XiaomiUUID.service)); check();
      const transmit = await bounded(service.getCharacteristic(XiaomiUUID.transmit)); check();
      this.session = new XiaomiVoiceSession({ ...this.callbacks, onReady: name => { try { this.storage?.setItem('beanpod-xiaomi-device',device.id); } catch {} this.callbacks.onReady?.(name); }, write: bytes => {
        check(); return transmit.properties.writeWithoutResponse ? transmit.writeValueWithoutResponse(bytes) : transmit.writeValueWithResponse(bytes);
      } });
      this.listeners = [];
      for (const name of ['audio', 'control']) {
        const characteristic = await bounded(service.getCharacteristic(XiaomiUUID[name])); check();
        const listener = event => { if (this.device !== device) return; const value = event.target.value; this.session[name](new Uint8Array(value.buffer, value.byteOffset, value.byteLength)); };
        characteristic.addEventListener('characteristicvaluechanged', listener); this.listeners.push([characteristic, listener]);
        await bounded(characteristic.startNotifications()); check();
      }
      const info = await bounded(server.getPrimaryService('device_information')); check();
      const modelCharacteristic = await bounded(info.getCharacteristic('model_number_string')); check();
      const model = await bounded(modelCharacteristic.readValue()); check();
      this.session.negotiate(new TextDecoder().decode(model));
      this.timeout = setTimeout(() => { if (!this.session?.ready) { this.disconnect(); this.callbacks.onError?.(new Error('遥控器协议验证超时')); } }, 15000);
    } catch (error) {
      if (this.device === device) this.disconnect();
      else { try { device.gatt.disconnect(); } catch {} }
      throw error;
    }
  }
  stop() { this.session?.stop(); }
  disconnect({ forget = false } = {}) {
    if(forget){try{this.storage?.removeItem('beanpod-xiaomi-device');}catch{}}
    this.revision++; clearTimeout(this.timeout);
    for (const [characteristic, listener] of this.listeners || []) characteristic.removeEventListener('characteristicvaluechanged', listener);
    this.listeners = []; this.session?.close(); this.session = null;
    const device = this.device; this.device = null;
    if (device) { device.removeEventListener('gattserverdisconnected', this.lost); device.gatt.disconnect(); }
  }
}
