export function batteryPercent(wire) { return wire <= 9 ? (wire + 1) * 10 : Math.min(wire, 100); }
function ascii(bytes) { return [...bytes].filter(b => b >= 32 && b < 127).map(b => String.fromCharCode(b)).join('').trim(); }
export function parseDeviceInfo(packet) {
  const p = packet.payload;
  if (!packet.matches(1, 1) || p.length < 32) return null;
  const info = { micBattery: batteryPercent(p[1]), micCharging: p[2] === 1, firmware: ascii(p.subarray(3, 8)), serial: ascii(p.subarray(8, 24)).toLowerCase(), totalKB: p.readUInt32LE(24), freeKB: p.readUInt32LE(28), caseCharging: false, caseFirmware: '', caseBattery: 0, recording: false };
  info.usedKB = Math.max(0, info.totalKB - info.freeKB);
  if (p.length >= 39) Object.assign(info, { caseCharging: p[32] === 1, caseFirmware: ascii(p.subarray(33, 38)), caseBattery: batteryPercent(p[38]) });
  if (p.length >= 51) info.recording = p[50] === 1;
  return info;
}
export function parseFileList(packet) {
  const width = packet.matches(27, 14) ? 12 : packet.matches(26, 14) ? 8 : 0;
  const p = packet.payload;
  if (!width || p.length < 2) return null;
  const count = p.readUInt16LE(0), end = 2 + count * width;
  if (p.length < end) return null;
  const files = [];
  for (let i = 2; i < end; i += width) {
    const id = p.readUInt32LE(i), durationMs = p.readUInt32LE(i + width - 4);
    files.push({ id, durationMs, duration: durationMs / 1000, audioBytes: Math.floor(durationMs / 20) * 160, startDate: id > 1500000000 ? new Date(id * 1000) : null });
  }
  return { files, activeFileID: p.length >= end + 4 ? p.readUInt32LE(end) : 0, hasMore: files.length >= 10 };
}
