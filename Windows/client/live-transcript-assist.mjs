export function canJoinCaptions(left, right) {
  if (/^(?:(?:我|我们|你|你们|他|她|他们|她们))?(?:不是|并不|不太|没有)[。.!！]?$/u.test(left.text.trim()) || /[?？]/u.test(left.text)) return false;
  const distance = right.start - left.start;
  return distance > 0 && distance <= 6 && left.boundary === right.boundary
    && !(Number.isFinite(left.end) && right.start - left.end > 2)
    && (left.speaker == null || right.speaker == null || left.speaker === right.speaker);
}

const negativeStem = /(?:^|[，,。.!！；;])\s*(?:(?:我|我们|你|你们|他|她|他们|她们|这|那|这个|那个|这件事|这次|那次)(?:今天|昨天|刚才|现在|目前|最近|这次)?|今天|昨天|刚才|现在|目前|最近)(?:真的|其实|确实|也|还|并|都|就)?(?:不是|并不|不太|没有)[。.]?$/u;
const degreePredicate = /^(?:特别|非常|很|太|那么|这么|十分|完全|真的|真正)(?:满意|高兴|开心|喜欢|愿意|认可|赞同|同意|清楚|明白|理解|确定|合适|适合|方便|容易|困难|理想|好|差|对|正确|重要|需要|想要|希望)/u;
function negativeContinuation(left, right, context) {
  left = left.trim(); right = right.trim();
  if (/^(?:我|我们|你|你们|他|她|他们|她们)(?:不是|并不|不太|没有)$/u.test(left.replace(/^[。.]+|[。.]+$/gu, ''))) return false;
  if (!/(?:不是|并不|不太|没有)[。.]?$/u.test(left) || /[?？]|的是|[吗呢]。?$/u.test(right)) return false;
  const stem = negativeStem.exec(left), predicate = degreePredicate.exec(right);
  if (!stem || !predicate) return false;
  if (/[好差对]$/u.test(predicate[0]) && (predicate[0].length === right.length || /\p{P}/u.test(right[predicate[0].length]))) return false;
  return !(stem.index === 0 && /[?？]|吗。?$/u.test(context));
}

export function liveCaptionRows(segments, enabled = true) {
  const boundaryAt = index => {
    if (!enabled || index <= 0 || index >= segments.length) return 'separate';
    const left = segments[index - 1], right = segments[index], context = segments[index - 2]?.text || '';
    if (!canJoinCaptions(left, right) || !negativeContinuation(left.text, right.text, context)) return 'separate';
    return negativeContinuation(left.clean || left.text, right.clean || right.text, context) ? 'join' : 'source';
  };
  const rows = [];
  let boundary = boundaryAt(0);
  for (let index = 0; index < segments.length; index++) {
    const source = segments[index], previous = rows.at(-1), nextBoundary = boundaryAt(index + 1);
    const useSource = boundary === 'source' || nextBoundary === 'source';
    const display = enabled && !useSource ? source.clean || source.text : source.text;
    const allowed = previous && canJoinCaptions(previous.sources.at(-1), source)
      && previous.sources.every(item => item.speaker == null || source.speaker == null || item.speaker === source.speaker);
    const localJoin = enabled && allowed && boundary !== 'separate';
    if (enabled && allowed && (source.joinPrevious || localJoin)) {
      const left = previous.text.trimEnd().replace(/[。.!！]+$/u, '');
      previous.text = left + (/[\x00-\x7f]$/u.test(left) && /^[a-z0-9]/iu.test(display) ? ' ' : '') + display;
      previous.sources.push(source);
      previous.state = source.state || previous.state;
      previous.locallyRepaired ||= localJoin && !source.joinPrevious;
    } else rows.push({ ...source, text: display, sources: [source], locallyRepaired: false });
    boundary = nextBoundary;
  }
  return rows;
}

export function createLiveTranscriptAssist({ assist, cancel = () => {}, onChange = () => {}, onError = () => {} }) {
  const sessionId = crypto.randomUUID();
  const segments = [];
  let stopped = false, busy = false, sequence = 0, processed = 0;
  async function pump() {
    if (busy || stopped || processed >= segments.length) return;
    busy = true;
    const end = Math.min(segments.length, processed + 4);
    const start = Math.max(0, end - 4);
    for (const segment of segments.slice(0, start)) segment.state = 'confirmed';
    const sources = segments.slice(start, end);
    const lines = sources.map(({ id, text, start, end, speaker, boundary }) => ({ id, text, start, end, speaker, boundary }));
    try {
      const result = await assist({ sessionId, lines, context: start ? [{ source: segments[start - 1].text.slice(-400) }] : [] });
      if (stopped) return;
      if (!result || Object.keys(result).join() !== 'lines' || !Array.isArray(result.lines) || result.lines.length !== sources.length || result.lines.some((line, i) => !line || Object.keys(line).sort().join() !== 'clean,id,joinPrevious' || line.id !== sources[i].id || typeof line.clean !== 'string' || !line.clean.trim() || typeof line.joinPrevious !== 'boolean')) throw new Error('Invalid live correction');
      result.lines.forEach((line, i) => {
        sources[i].clean = line.clean;
        if (i > 0) sources[i].joinPrevious = line.joinPrevious;
      });
    } catch (error) { if (!stopped) onError(error); }
    finally {
      processed = end;
      sources.forEach(segment => { segment.state = stopped ? 'confirmed' : 'draft'; });
      busy = false;
      if (!stopped) { onChange(); void pump(); }
    }
  }
  return {
    segments,
    append(source) {
      if (stopped || typeof source.text !== 'string' || !source.text.trim()) return;
      const segment = { ...source, id: `caption-${++sequence}`, text: source.text, start: Number.isFinite(source.start) ? source.start : 0, state: 'pending', clean: '', joinPrevious: false };
      for (const key of ['id', 'text', 'start', 'end', 'speaker', 'boundary']) Object.defineProperty(segment, key, { writable: false });
      segments.push(segment); onChange(); void pump();
      return segment;
    },
    stop() { if (stopped) return; stopped = true; cancel(sessionId); for (const segment of segments) segment.state = 'confirmed'; }
  };
}
