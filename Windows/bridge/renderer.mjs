const SERVICE = '020cf5da-0000-1000-8000-00805f9b34fb';
const WRITE = 0x7777;
const NOTIFY = 0x8888;
export function validBytes(value) {
  return Array.isArray(value) && value.length > 0 && value.length <= 65536 && value.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
}

export class WebBluetoothBridge {
  constructor({ bluetooth, send, timeoutMs = 15000 }) {
    this.bluetooth = bluetooth;
    this.send = send;
    this.timeoutMs = timeoutMs;
    this.link = null;
    this.selection = 0;
  }

  selectDevice() {
    if (this.selectionPending) return Promise.reject(new Error('Device selection is still pending'));
    this.disconnect();
    const generation = this.selection;
    // requestDevice must execute before yielding the user's click handler.
    let cancelSelection;
    const cancelled = new Promise((_, reject) => { cancelSelection = reject; });
    this.cancelSelection = cancelSelection;
    let selection;
    try {
      this.selectionPending = true;
      selection = this.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }, { namePrefix: 'D3200' }], optionalServices: [SERVICE] });
    } catch (error) {
      this.cancelSelection = null;
      this.selectionPending = false;
      return Promise.reject(error);
    }
    Promise.resolve(selection).then(() => { this.selectionPending = false; }, () => { this.selectionPending = false; });
    return this.bounded(Promise.race([selection, cancelled]), null).then(device => {
      if (generation !== this.selection) throw new Error('Selection cancelled');
      let cancel;
      const cancelled = new Promise((_, reject) => { cancel = reject; });
      cancelled.catch(() => {});
      const link = { device, cancelled, cancel, queue: Promise.resolve(), state: 'selected' };
      link.lost = () => this.close(link, new Error('Bluetooth disconnected'));
      device.addEventListener('gattserverdisconnected', link.lost);
      this.link = link;
      this.lastDevice = device;
      return { id: device.id, name: device.name || 'D3200' };
    }).catch(error => {
      if (generation === this.selection) this.send({ type: 'cancel-selection' });
      throw error;
    }).finally(() => { if (this.cancelSelection === cancelSelection) this.cancelSelection = null; });
  }

  bounded(promise, link) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Bluetooth operation timed out')), this.timeoutMs); });
    return Promise.race([promise, timeout, ...(link ? [link.cancelled] : [])]).finally(() => clearTimeout(timer));
  }

  check(link) {
    if (this.link !== link) throw new Error('Bluetooth connection cancelled');
  }

  async connect() {
    if (!this.link && this.lastDevice) {
      let cancel;
      const cancelled = new Promise((_, reject) => { cancel = reject; }); cancelled.catch(() => {});
      const link = { device: this.lastDevice, cancelled, cancel, queue: Promise.resolve(), state: 'selected' };
      link.lost = () => this.close(link, new Error('Bluetooth disconnected'));
      link.device.addEventListener('gattserverdisconnected', link.lost);
      this.link = link;
    }
    const link = this.link;
    if (!link || link.state !== 'selected') throw new Error('Select a device first');
    link.state = 'connecting';
    try {
      const connecting = link.device.gatt.connect();
      connecting.then(server => {
        if (this.link !== link && this.link?.device.id !== link.device.id) server.disconnect();
      }, () => {});
      const server = await this.bounded(connecting, link);
      this.check(link);
      const service = await this.bounded(server.getPrimaryService(SERVICE), link);
      this.check(link);
      link.write = await this.bounded(service.getCharacteristic(WRITE), link);
      this.check(link);
      link.notify = await this.bounded(service.getCharacteristic(NOTIFY), link);
      this.check(link);
      link.data = event => {
        if (this.link !== link) return;
        const value = event.target.value;
        if (value?.byteLength) this.send({ type: 'data', bytes: Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) });
      };
      link.notify.addEventListener('characteristicvaluechanged', link.data);
      await this.bounded(link.notify.startNotifications(), link);
      this.check(link);
      link.state = 'ready';
    } catch (error) {
      this.close(link, error);
      throw error;
    }
  }

  write(bytes) {
    if (!validBytes(bytes)) return Promise.reject(new Error('Invalid Bluetooth bytes'));
    const link = this.link;
    if (!link || link.state !== 'ready') return Promise.reject(new Error('Bluetooth is not connected'));
    const copy = Uint8Array.from(bytes);
    const operation = link.queue.then(async () => {
      for (let offset = 0; offset < copy.length; offset += 20) {
        this.check(link);
        const chunk = copy.slice(offset, offset + 20);
        const characteristic = link.write;
        const result = characteristic.properties.writeWithoutResponse
          ? characteristic.writeValueWithoutResponse(chunk)
          : characteristic.writeValueWithResponse(chunk);
        await this.bounded(result, link);
      }
    }).catch(error => { this.close(link, error); throw error; });
    link.queue = operation.catch(() => {});
    return operation;
  }

  close(link, error) {
    if (this.link !== link) return;
    this.link = null;
    link.cancel(error);
    link.device.removeEventListener('gattserverdisconnected', link.lost);
    if (link.notify && link.data) link.notify.removeEventListener('characteristicvaluechanged', link.data);
    try { link.device.gatt.disconnect(); } catch {}
    this.send({ type: 'disconnect', error: error.message });
  }

  disconnect() {
    this.selection++;
    if (this.cancelSelection) {
      this.cancelSelection(new Error('Selection cancelled'));
      this.send({ type: 'cancel-selection' });
    }
    this.cancelSelection = null;
    if (this.link) this.close(this.link, new Error('Bluetooth disconnected'));
  }

  async receive(message) {
    if (!message || message.type !== 'request' || !Number.isSafeInteger(message.id) || message.id < 1) return;
    if (!['connect', 'write', 'disconnect'].includes(message.method)) return;
    try {
      if (message.method === 'write') await this.write(message.bytes);
      else await this[message.method]();
      this.send({ type: 'reply', id: message.id, ok: true });
    } catch (error) {
      this.send({ type: 'reply', id: message.id, ok: false, error: error.message });
    }
  }
}
