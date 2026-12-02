export function createLiveTranscriptAssist({ assist, cancel = () => {}, onChange = () => {}, onError = () => {}, maxPending = 4 }) {
  const sessionId = crypto.randomUUID();
  const segments = [];
  let stopped = false, busy = false, sequence = 0;
  const jobs = [];
  function freeze(segment) {
    segment.state = 'confirmed';
  }
  function enqueue(segment, revision = false) {
    if (jobs.some(job => job.segment === segment)) return;
    jobs.push({ segment, revision });
    while (jobs.length > maxPending) freeze(jobs.shift().segment);
  }
  async function pump() {
    if (busy || stopped) return;
    const job = jobs.shift();
    if (!job) return;
    const { segment, revision } = job;
    if (segment.state === 'confirmed') return pump();
    busy = true;
    const index = segments.indexOf(segment);
    const context = segments.slice(Math.max(0, index - 1), index + 2).filter(item => item !== segment).map(item => ({ source: item.text.slice(0, 1500) }));
    try {
      const result = await assist({ sessionId, id: segment.id, source: segment.text, context });
      if (stopped || segment.state === 'confirmed') return;
      if (!result || result.id !== segment.id || typeof result.clean !== 'string' || !result.clean.trim() || result.clean.length > 12000) throw new Error('Invalid live clean');
      segment.clean = result.clean.trim();
      segment.state = revision ? 'confirmed' : 'draft';
      if (!revision && segments.at(-1) !== segment) enqueue(segment, true);
    } catch (error) {
      if (!stopped && segment.state !== 'confirmed') { freeze(segment); onError(error); }
    } finally {
      busy = false;
      if (!stopped) { onChange(); void pump(); }
    }
  }
  return {
    segments,
    append(source) {
      if (stopped || typeof source.text !== 'string' || !source.text.trim()) return;
      const segment = { ...source, id: `caption-${++sequence}`, text: source.text, start: Number.isFinite(source.start) ? source.start : 0, state: 'pending', clean: '' };
      for (const key of ['id', 'text', 'start']) Object.defineProperty(segment, key, { writable: false });
      segments.push(segment);
      const older = segments.at(-3);
      if (older) freeze(older);
      const previous = segments.at(-2);
      if (previous?.state === 'draft') enqueue(previous, true);
      enqueue(segment); onChange(); void pump();
      return segment;
    },
    stop() { if (stopped) return; stopped = true; cancel(sessionId); jobs.length = 0; for (const segment of segments) freeze(segment); }
  };
}
