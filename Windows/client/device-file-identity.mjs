export function deviceFileIdentity(item) {
  const match = /^D3200 (.+) · 设备文件 (\d+)$/.exec(item?.origin || '');
  if (!match || match[1] === 'unknown') return null;
  const id = Number(match[2]);
  return Number.isSafeInteger(id) && id >= 0 && id <= 0xffffffff ? { serial: match[1], id } : null;
}
