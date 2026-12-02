const CHANNEL = 'beanpod:bluetooth';
const bytes = value => Array.isArray(value) && value.length > 0 && value.length <= 65536 && value.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
function createBluetoothAPI(ipcRenderer) {
  return Object.freeze({
    send(message) {
      if (!message || typeof message !== 'object') throw new Error('Invalid Bluetooth event');
      let safe;
      if (message.type === 'cancel-selection') safe = { type: 'cancel-selection' };
      else if (message.type === 'data' && bytes(message.bytes)) safe = { type: 'data', bytes: [...message.bytes] };
      else if (message.type === 'disconnect') safe = { type: 'disconnect', error: String(message.error || 'Bluetooth disconnected').slice(0, 512) };
      else if (message.type === 'reply' && Number.isSafeInteger(message.id) && message.id > 0 && typeof message.ok === 'boolean') {
        safe = { type: 'reply', id: message.id, ok: message.ok, error: String(message.error || '').slice(0, 512) };
      } else throw new Error('Invalid Bluetooth event');
      ipcRenderer.send(CHANNEL, safe);
    },
    subscribe(callback) {
      const listener = (_event, message) => {
        if (!message || message.type !== 'request' || !Number.isSafeInteger(message.id) || message.id < 1) return;
        if (!['connect', 'write', 'disconnect'].includes(message.method)) return;
        if (message.method === 'write' && !bytes(message.bytes)) return;
        callback({ type: 'request', id: message.id, method: message.method, ...(message.method === 'write' ? { bytes: [...message.bytes] } : {}) });
      };
      ipcRenderer.on(CHANNEL, listener);
      return () => ipcRenderer.removeListener(CHANNEL, listener);
    },
  });
}
module.exports = { createBluetoothAPI };
