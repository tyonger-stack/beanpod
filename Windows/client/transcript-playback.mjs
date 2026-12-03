const playRequests = new WeakMap();

export async function playMedia(player) {
  const request = (playRequests.get(player) || 0) + 1;
  playRequests.set(player, request);
  const source = player.src;
  try { await player.play(); }
  catch (error) {
    if (error?.name === 'AbortError' && (player.paused || player.src !== source || playRequests.get(player) !== request)) return;
    throw error;
  }
}

export function sentenceSpan(segments, index, duration) {
  const start = segments[index]?.start;
  if (!Number.isFinite(start)) return null;
  const explicitEnd = segments[index]?.end;
  const end = Number.isFinite(explicitEnd) && explicitEnd > start ? explicitEnd : segments[index + 1]?.start ?? duration;
  const mediaEnd = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const boundedEnd = Math.min(mediaEnd, Number.isFinite(end) ? end : start);
  return boundedEnd > start ? { start, end: boundedEnd } : null;
}

export function spokenCharacterCount(segment, text, seconds) {
  const words = segment?.words;
  if (!Array.isArray(words) || !words.length || text !== segment.text) return 0;
  let cursor = 0, cutoff = 0, previousEnd = segment.start;
  for (const word of words) {
    const token = word?.word ?? word?.text;
    if (typeof token !== 'string' || !token.trim() || !Number.isFinite(word.start) || !Number.isFinite(word.end)
      || word.start < previousEnd || word.end <= word.start || (Number.isFinite(segment.end) && word.end > segment.end)) return 0;
    const value = token.trim();
    while (cursor < text.length && !text.startsWith(value, cursor) && /[\s\p{P}]/u.test(text[cursor])) cursor++;
    if (!text.startsWith(value, cursor)) return 0;
    cursor += value.length;
    if (seconds >= word.start) cutoff = cursor;
    previousEnd = word.end;
  }
  return /[^\s\p{P}]/u.test(text.slice(cursor)) ? 0 : Array.from(text.slice(0, cutoff)).length;
}

export function createTranscriptPlayback(player, getRecording, changed = () => {}, onError = console.error) {
  let bound = null;
  let source = null;
  let playingID = null;
  let internalSeek = null;
  const clear = () => { bound = null; internalSeek = null; changed(); };
  const seek = seconds => { internalSeek = seconds; player.currentTime = seconds; };
  const currentIndex = () => {
    const item = getRecording();
    if (!item || playingID !== item.id) return -1;
    const index = item.segments?.findLastIndex(segment => segment.start <= player.currentTime) ?? -1;
    const span = sentenceSpan(item.segments || [], index, Number.isFinite(player.duration) ? player.duration : item.duration);
    return span && player.currentTime < span.end ? index : -1;
  };
  async function playAt(seconds, { once = false, loop = false, index } = {}) {
    const item = getRecording();
    clear();
    if (!item?.audioAvailable) return;
    source = player.src;
    playingID = item.id;
    index ??= item.segments?.findLastIndex(segment => segment.start <= seconds);
    const span = sentenceSpan(item.segments || [], index, Number.isFinite(player.duration) ? player.duration : item.duration);
    if ((once || loop) && span) bound = { recordID: item.id, index, mode: loop ? 'loop' : 'once', ...span, passes: 1 };
    seek(Math.max(0, seconds));
    changed();
    await playMedia(player);
  }
  function tick() {
    if (!bound) return changed();
    if (bound.recordID !== getRecording()?.id || source !== player.src) return clear();
    if (player.currentTime >= bound.end) {
      if (bound.mode === 'loop') { bound.passes++; seek(bound.start); if (player.paused) void playMedia(player).catch(error => { clear(); onError(error); }); }
      else { const end = bound.end; clear(); player.pause(); seek(end); }
    }
    changed();
  }
  player.addEventListener('timeupdate', tick);
  player.addEventListener('ended', tick);
  const reset = () => { playingID = null; clear(); };
  player.addEventListener('emptied', reset);
  let frame = null, frameIndex = -1;
  const cancelFrame = () => { if (frame !== null) globalThis.cancelAnimationFrame?.(frame); frame = null; };
  const animate = () => {
    frame = null;
    if (player.paused || player.ended) return;
    const index = currentIndex();
    if (bound || index !== frameIndex || getRecording()?.segments?.[index]?.words?.length) tick();
    frameIndex = index;
    frame = globalThis.requestAnimationFrame?.(animate) ?? null;
  };
  player.addEventListener('play', () => { playingID = getRecording()?.id; source = player.src; cancelFrame(); animate(); changed(); });
  player.addEventListener('pause', () => { cancelFrame(); changed(); });
  player.addEventListener('emptied', cancelFrame);
  player.addEventListener('seeked', tick);
  player.addEventListener('ratechange', tick);
  player.addEventListener('seeking', () => {
    if (internalSeek !== null && Math.abs(player.currentTime - internalSeek) < .05) { internalSeek = null; return; }
    clear();
  });
  function setLoop(enabled) {
    if (!enabled) return clear();
    const item = getRecording(), index = currentIndex();
    const span = sentenceSpan(item?.segments || [], index, Number.isFinite(player.duration) ? player.duration : item?.duration);
    if (!item?.audioAvailable || !span) return;
    source = player.src;
    bound = { recordID: item.id, index, mode: 'loop', ...span, passes: 1 };
    changed();
  }
  return { playAt, clear, reset, currentIndex, setLoop, get bound() { return bound; } };
}
