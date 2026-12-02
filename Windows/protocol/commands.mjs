import { encodeFrame as frame, le16, le32 } from './frame.mjs';
export const BLEID = Object.freeze({ service: '020CF5DA-0000-1000-8000-00805F9B34FB', write: '7777', notify: '8888' });
export const Reply = Object.freeze({ deviceInfo: [1, 1], battery: [1, 3], charging: [1, 4], syncTime: [1, 166], recordControl: [24, 130], recordStatus: [26, 6], fileHead: [26, 7], fileSlice: [26, 8], fileSliceAlt: [26, 18], fileDone: [26, 10], fileList: [26, 14], fileListWithEnd: [27, 14], deleteFile: [26, 16], bind: [11, 135], keyExchange: [46, 1] });
export const Command = Object.freeze({
  deviceInfo: () => frame(1, 1),
  syncTime(date = new Date(), offsetMinutes = -date.getTimezoneOffset()) {
    if (!Number.isFinite(offsetMinutes) || offsetMinutes < -720 || offsetMinutes > 840) throw new RangeError('Invalid UTC offset');
    const halfHours = Math.sign(offsetMinutes) * Math.round(Math.abs(offsetMinutes) / 30);
    return frame(1, 166, Buffer.concat([le32(Math.floor(date.getTime() / 1000)), Buffer.from([24 + halfHours])]));
  },
  startRecording: () => frame(24, 130, [1]),
  pauseRecording: () => frame(24, 130, [2]),
  stopRecording: () => frame(24, 130, [0]),
  listFiles: page => frame(27, 14, le16(page)),
  deleteFile: id => frame(26, 16, le32(id)),
  pullFile: (id, { offset = 0, realtime = false } = {}) => frame(26, 7, Buffer.concat([le32(offset), le32(id), Buffer.from([realtime ? 1 : 0])])),
  stopTransfer: () => frame(26, 169),
  wifiConfig({ ssid, password }) {
    const s = Buffer.from(ssid), p = Buffer.from(password);
    if (s.length > 255 || p.length > 255) throw new RangeError('Wi-Fi credentials exceed wire length');
    return frame(26, 5, Buffer.concat([Buffer.from([s.length]), s, Buffer.from([p.length]), p]));
  },
  wifiPullText: (id, { offset = 0 } = {}) => Buffer.concat([Buffer.from('08ee0000001a071200', 'hex'), le32(offset), le32(id), Buffer.from([27])]).toString('hex'),
  wifiDoneText: () => frame(26, 10, [1]).toString('hex'),
  keyExchange(publicKey) {
    const key = Buffer.from(publicKey);
    if (key.length !== 65 || key[0] !== 4) throw new Error('Expected uncompressed P-256 public key');
    return frame(46, 1, key);
  },
  bind: () => frame(11, 135, [1]),
  unbind: () => frame(11, 135, [0]),
});
