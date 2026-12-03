export function sentenceSpan(segments, index, duration) {
  const start = segments[index]?.start;
  if (!Number.isFinite(start)) return null;
  const end = segments[index + 1]?.start ?? duration;
  const mediaEnd = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const boundedEnd = Math.min(mediaEnd, Math.max(start + .3, Number.isFinite(end) ? end : start + .5));
  return boundedEnd > start ? { start, end: boundedEnd } : null;
}

export function createTranscriptPlayback(player, getRecording, changed = () => {}) {
  let bound = null;
  let source = null;
  let playingID = null;
  let internalSeek = null;
  const clear = () => { bound = null; internalSeek = null; changed(); };
  const seek = seconds => { internalSeek = seconds; player.currentTime = seconds; };
  const currentIndex = () => {
    const item = getRecording();
    if (!item || playingID !== item.id) return -1;
    return item?.segments?.findLastIndex(segment => segment.start <= player.currentTime + .05) ?? -1;
  };
  async function playAt(seconds, { once = false, loop = false, index } = {}) {
    const item = getRecording();
    clear();
    if (!item?.audioAvailable) return;
    source = player.src;
    playingID = item.id;
    index ??= item.segments?.findLastIndex(segment => segment.start <= seconds + .05);
    const span = sentenceSpan(item.segments || [], index, Number.isFinite(player.duration) ? player.duration : item.duration);
    if ((once || loop) && span) bound = { recordID: item.id, index, mode: loop ? 'loop' : 'once', ...span, passes: 1 };
    seek(Math.max(0, seconds));
    changed();
    await player.play();
  }
  function tick() {
    if (!bound) return changed();
    if (bound.recordID !== getRecording()?.id || source !== player.src) return clear();
    if (player.currentTime >= bound.end - .025) {
      if (bound.mode === 'loop') { bound.passes++; seek(bound.start); if (player.paused) void player.play().catch(clear); }
      else { const end = bound.end; clear(); player.pause(); seek(end); }
    }
    changed();
  }
  player.addEventListener('timeupdate', tick);
  player.addEventListener('ended', tick);
  const reset = () => { playingID = null; clear(); };
  player.addEventListener('emptied', reset);
  player.addEventListener('play', () => { playingID = getRecording()?.id; changed(); });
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
