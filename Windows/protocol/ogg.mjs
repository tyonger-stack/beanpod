import { le16, le32 } from './frame.mjs';
const crcTable = Array.from({ length: 256 }, (_, i) => {
  let value = i << 24;
  for (let bit = 0; bit < 8; bit++) value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1;
  return value >>> 0;
});
export function oggCRC(bytes) {
  let crc = 0;
  for (const byte of bytes) crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ byte) & 255]) >>> 0;
  return crc;
}
function page(packets, seq, granule, flags) {
  const segments = [];
  for (const packet of packets) {
    let remaining = packet.length;
    while (remaining >= 255) { segments.push(255); remaining -= 255; }
    segments.push(remaining);
  }
  if (segments.length > 255) throw new RangeError('Ogg page segment limit exceeded');
  const header = Buffer.alloc(27);
  header.write('OggS'); header[5] = flags;
  header.writeBigUInt64LE(BigInt(granule), 6);
  header.writeUInt32LE(0x4245414e, 14);
  header.writeUInt32LE(seq, 18); header[26] = segments.length;
  const out = Buffer.concat([header, Buffer.from(segments), ...packets]);
  out.writeUInt32LE(oggCRC(out), 22);
  return out;
}
export const OggOpus = Object.freeze({
  frameSize: 160,
  samplesPerFrame: 960,
  frames(raw) {
    const bytes = Buffer.from(raw), packets = [];
    for (let offset = 0; offset + 160 <= bytes.length; offset += 160) packets.push(Buffer.from(bytes.subarray(offset, offset + 160)));
    return packets;
  },
  mux(raw) { return OggOpus.muxPackets(OggOpus.frames(raw)); },
  muxPackets(packets) {
    const head = Buffer.concat([Buffer.from('OpusHead'), Buffer.from([1, 1]), le16(312), le32(48000), le16(0), Buffer.from([0])]);
    const vendor = Buffer.from('BeanPod');
    const tags = Buffer.concat([Buffer.from('OpusTags'), le32(vendor.length), vendor, le32(0)]);
    const out = [page([head], 0, 0, 2), page([tags], 1, 0, packets.length ? 0 : 4)];
    let seq = 2, granule = 312;
    for (let i = 0; i < packets.length;) {
      const batch = []; let segmentCount = 0;
      while (i < packets.length && batch.length < 50) {
        const packet = Buffer.from(packets[i]);
        const count = Math.floor(packet.length / 255) + 1;
        if (count > 255) throw new RangeError('Opus packet exceeds Ogg page capacity');
        if (segmentCount + count > 255) break;
        batch.push(packet); segmentCount += count; i++;
      }
      granule += batch.length * 960;
      out.push(page(batch, seq++, granule, i === packets.length ? 4 : 0));
    }
    return Buffer.concat(out);
  },
});
