import { validBytes } from './renderer.mjs';

export class BluetoothTransport {
  constructor({ send, subscribe, timeoutMs = 20000 }) {
    this.send = send;
    this.timeoutMs = timeoutMs;
    this.nextID = 0;
    this.pending = new Map();
    this.dataListeners = new Set();
    this.disconnectListeners = new Set();
    this.closed = false;
    this.unsubscribe = subscribe(message => this.receive(message));
  }
  onData(callback) { this.dataListeners.add(callback); return () => this.dataListeners.delete(callback); }
  onDisconnect(callback) { this.disconnectListeners.add(callback); return () => this.disconnectListeners.delete(callback); }
  receive(message) {
    if (!message || this.closed) return;
    if (message.type === 'data' && validBytes(message.bytes)) {
      for (const callback of this.dataListeners) callback(Buffer.from(message.bytes));
    } else if (message.type === 'disconnect') {
      this.fail(new Error(typeof message.error === 'string' ? message.error : 'Bluetooth disconnected'));
    } else if (message.type === 'reply' && Number.isSafeInteger(message.id) && typeof message.ok === 'boolean') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.ok) pending.resolve();
      else pending.reject(new Error(typeof message.error === 'string' ? message.error : 'Bluetooth request failed'));
    }
  }
  fail(error) {
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    for (const callback of this.disconnectListeners) callback(error);
  }
  request(method, bytes) {
    if (this.closed) return Promise.reject(new Error('Bluetooth transport disposed'));
    const id = ++this.nextID;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new Error('Bluetooth bridge timed out'));
        try { this.send({ type: 'request', id: ++this.nextID, method: 'disconnect' }); } catch {}
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ type: 'request', id, method, ...(bytes ? { bytes } : {}) }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  connect() { return this.request('connect'); }
  write(bytes) {
    const array = Array.from(bytes);
    return validBytes(array) ? this.request('write', array) : Promise.reject(new Error('Invalid Bluetooth bytes'));
  }
  async disconnect() {
    if (this.closed) return;
    this.fail(new Error('Bluetooth disconnected'));
    // Renderer disconnect events reject outstanding requests, including this one.
    await this.request('disconnect').catch(error => {
      if (error.message !== 'Bluetooth disconnected') throw error;
    });
  }
  dispose() {
    if (this.closed) return;
    this.closed = true;
    try { this.send({ type: 'request', id: ++this.nextID, method: 'disconnect' }); } catch {}
    this.fail(new Error('Bluetooth transport disposed'));
    this.unsubscribe();
    this.dataListeners.clear();
    this.disconnectListeners.clear();
  }
}

export function bindBluetoothIPC({ ipcMain, webContents, channel = 'beanpod:bluetooth', timeoutMs }) {
  const transport = new BluetoothTransport({
    timeoutMs,
    send: message => webContents.send(channel, message),
    subscribe: receive => {
      const listener = (event, message) => {
        if (event.sender !== webContents || event.senderFrame !== webContents.mainFrame) return;
        if (message?.type === 'cancel-selection') webContents.emit('beanpod-cancel-bluetooth-selection');
        else receive(message);
      };
      ipcMain.on(channel, listener);
      return () => ipcMain.removeListener(channel, listener);
    },
  });
  return transport;
}

export function installDeviceChooser(webContents, present, { timeoutMs = 30000 } = {}) {
  let pending;
  const cancel = () => { if (pending) { const old = pending; pending = null; clearTimeout(old.timer); old.callback(''); } };
  const listener = (event, devices, callback) => {
    event.preventDefault();
    if (!pending) pending = { callback, timer: setTimeout(cancel, timeoutMs) };
    pending.callback = callback;
    pending.ids = new Set(devices.map(device => device.deviceId));
    const current = pending;
    present(devices.map(({ deviceId, deviceName }) => ({ deviceId, deviceName })), id => {
      if (pending !== current) return;
      if (id !== null && !current.ids.has(id)) return;
      pending = null;
      clearTimeout(current.timer);
      current.callback(id ?? '');
    });
  };
  webContents.on('select-bluetooth-device', listener);
  webContents.on('beanpod-cancel-bluetooth-selection', cancel);
  return () => {
    cancel();
    webContents.removeListener('select-bluetooth-device', listener);
    webContents.removeListener('beanpod-cancel-bluetooth-selection', cancel);
  };
}
