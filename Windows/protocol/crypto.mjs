import { createECDH, createCipheriv, hkdfSync, timingSafeEqual } from 'node:crypto';
import { uint } from './frame.mjs';
export function aesCTR(key, iv, data) {
  const k = Buffer.from(key), nonce = Buffer.from(iv);
  if (![16, 24, 32].includes(k.length) || nonce.length !== 16) throw new Error('Invalid AES key or counter length');
  const cipher = createCipheriv(`aes-${k.length * 8}-ctr`, k, nonce);
  return Buffer.concat([cipher.update(Buffer.from(data)), cipher.final()]);
}
export class CryptoSession {
  #ecdh = createECDH('prime256v1');
  #sessionKey = null;
  constructor(privateKey) {
    if (privateKey) this.#ecdh.setPrivateKey(privateKey);
    else this.#ecdh.generateKeys();
  }
  get publicKey() { return this.#ecdh.getPublicKey(); }
  get isReady() { return this.#sessionKey !== null; }
  completeHandshake(packet) {
    this.#sessionKey = null;
    const p = packet.payload;
    if (!p || p.length < 97 || p[0] !== 4) return false;
    try {
      const shared = this.#ecdh.computeSecret(p.subarray(0, 65));
      if (!timingSafeEqual(shared, p.subarray(65, 97))) return false;
      this.#sessionKey = Buffer.from(hkdfSync('sha256', shared, Buffer.from([1, 2, 3]), Buffer.from([1, 2, 3]), 32));
      return true;
    } catch { return false; }
  }
  fileDecryptor(head) {
    if (!this.#sessionKey || !head || head.errorCode) return null;
    const plain = aesCTR(this.#sessionKey, head.sessionNonce, head.encryptedKey);
    if (plain.length < 46 || plain.subarray(0, 14).toString() !== 'soundcored3200') return null;
    return new FileDecryptor(plain.subarray(14, 46), head.nonce);
  }
}
export class FileDecryptor {
  #key; #nonce;
  constructor(key, nonce) {
    this.#key = Buffer.from(key); this.#nonce = Buffer.from(nonce);
    if (this.#key.length !== 32 || this.#nonce.length !== 16) throw new Error('Invalid file key or nonce');
  }
  decrypt(chunk, sequence) {
    const iv = Buffer.from(this.#nonce);
    iv.writeUInt32BE((uint(sequence) * 10) >>> 0, 12);
    return aesCTR(this.#key, iv, chunk);
  }
}
export function parseFileHead(packet) {
  const p = packet.payload;
  if (!packet.matches(26, 7) || p.length < 87) return null;
  const size = p.readUInt32LE(4);
  return { fileID: p.readUInt32LE(0), size, audioBytes: size === 0 || size === 0xffffffff ? null : Math.floor(size / 166) * 160, nonce: Buffer.from(p.subarray(8, 24)), encryptedKey: Buffer.from(p.subarray(24, 70)), sessionNonce: Buffer.from(p.subarray(70, 86)), errorCode: p[86] };
}
export function parseSlices(packet) {
  if (!packet.matches(26, 8) && !packet.matches(26, 18)) return [];
  const p = packet.payload, slices = [];
  for (let i = 0; i + 165 <= p.length; i += 166) {
    const sequence = p.readUInt32LE(i);
    slices.push({ sequence, offset: sequence * 160, marked: (p[i + 4] & 1) !== 0, data: Buffer.from(p.subarray(i + 5, i + 165)) });
  }
  return slices;
}
