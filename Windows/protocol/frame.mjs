export function checksum(bytes) { return bytes.reduce((sum, byte) => (sum + byte) & 255, 0); }
export function uint(value, max = 0xffffffff) {
  if (!Number.isInteger(value) || value < 0 || value > max) throw new RangeError('Unsigned integer out of range');
  return value;
}
export function le16(value) { const b = Buffer.alloc(2); b.writeUInt16LE(uint(value, 65535)); return b; }
export function le32(value) { const b = Buffer.alloc(4); b.writeUInt32LE(uint(value)); return b; }
export function encodeFrame(type, id, payload = []) {
  const body = Buffer.from(payload);
  const length = uint(body.length + 10, 65535);
  const out = Buffer.concat([Buffer.from([8, 238, 0, 0, 0, uint(type, 255), uint(id, 255)]), le16(length), body, Buffer.alloc(1)]);
  out[out.length - 1] = checksum(out.subarray(0, -1));
  return out;
}
export class Packet {
  constructor(raw) {
    this.raw = Buffer.from(raw);
    if (this.raw.length < 10 || this.raw[0] !== 9 || this.raw[1] !== 255 || this.raw.readUInt16LE(7) !== this.raw.length) throw new Error('Invalid reply frame');
  }
  get status() { return this.raw[4]; }
  get type() { return this.raw[5]; }
  get id() { return this.raw[6]; }
  get payload() { return this.raw.subarray(9, -1); }
  get isSuccess() { return (this.status & 15) === 1; }
  matches(type, id) { return this.type === type && this.id === id; }
}
export class Reassembler {
  #buffer = Buffer.alloc(0);
  constructor({ validateChecksum = true } = {}) { this.validateChecksum = validateChecksum; }
  reset() { this.#buffer = Buffer.alloc(0); }
  feed(bytes) {
    this.#buffer = Buffer.concat([this.#buffer, Buffer.from(bytes)]);
    const packets = [];
    let i = 0;
    while (i + 1 < this.#buffer.length) {
      if (this.#buffer[i] !== 9 || this.#buffer[i + 1] !== 255) { i++; continue; }
      if (this.#buffer.length - i < 9) break;
      if (!this.validateChecksum && (this.#buffer[i + 2] !== 0 || this.#buffer[i + 3] !== 0)) { i++; continue; }
      const total = this.#buffer.readUInt16LE(i + 7);
      if (total < 10) { i++; continue; }
      if (this.#buffer.length - i < total) break;
      const raw = this.#buffer.subarray(i, i + total);
      if (this.validateChecksum && checksum(raw.subarray(0, -1)) !== raw.at(-1)) { i++; continue; }
      packets.push(new Packet(raw));
      i += total;
    }
    this.#buffer = Buffer.from(this.#buffer.subarray(i));
    return packets;
  }
}
