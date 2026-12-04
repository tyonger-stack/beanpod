export function transcriptRunOf(record) {
  if (record?.transcriptRun === 'open' || record?.transcriptRun === 'paused' || record?.transcriptRun === 'failed') return record.transcriptRun;
  return record?.transcriptPartial === true ? 'open' : '';
}

export function transcriptMark(record, active) {
  const run = transcriptRunOf(record);
  if (!run) return '';
  if (active) return '转写中';
  const last = record?.segments?.at?.(-1);
  const at = Number.isFinite(last?.end) ? last.end : last?.start;
  if (!Number.isFinite(at)) return '转写未完成';
  return `转写未完成 · 已转到 ${Math.floor(at / 60)}:${String(Math.floor(at % 60)).padStart(2, '0')}`;
}
