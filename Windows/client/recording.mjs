import { createLiveTranscriptAssist } from './live-transcript-assist.mjs';
import { PCMRecorder, encodeWav } from './pcm-recorder.mjs';
import { AudioCapture } from './audio-capture.mjs';
import { createRecordingStage, stageClock } from './stage.mjs';
import { createKeepCard } from './keep-card.mjs';

const names = { microphone: '这台电脑的麦克风', system: '电脑里的声音', both: '麦克风 + 电脑声音', device: '密盒', xiaomi: '小米遥控器' };
const active = phase => phase === 'recording' || phase === 'paused';
const acceptingCaptions = phase => active(phase) || phase === 'saving';
function wavDuration(bytes) {
  if (!bytes || bytes.byteLength < 44) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rate = view.getUint32(24, true);
  const dataBytes = view.getUint32(40, true);
  return rate && dataBytes >= 2 ? dataBytes / (rate * 2) : 0;
}
const elapsed = clock => clock.seconds + (clock.since === null ? 0 : (performance.now() - clock.since) / 1000);
const newClock = () => ({ seconds: 0, since: null });
function setClock(clock, running) {
  clock.seconds = elapsed(clock);
  clock.since = running ? performance.now() : null;
}

export function installRecording({ api, status, refresh, discardSaved, deviceCommand }) {
  const $ = id => document.getElementById(id);
  const record = $('record'), source = $('capture-source'), player = $('player');
  const summaryReady = item => {
    const text = typeof item?.transcript === 'string' ? item.transcript.trim() : '';
    const summary = typeof item?.summary === 'string' ? item.summary.trim() : '';
    return text.length >= 8 && !summary && !['open', 'paused', 'failed'].includes(item?.transcriptRun) && item?.transcriptPartial !== true;
  };
  const imported = item => document.dispatchEvent(new CustomEvent('beanpod-imported', { detail: { id: item.id, process: true, ...(summaryReady(item) ? { summarize: true } : {}) } }));
  const keep = createKeepCard(discardSaved, imported);
  let local = null;
  let remote = { connected: false, phase: 'idle', marks: [], clock: newClock() };
  let timer;
  const stage = createRecordingStage({
    onPause: () => togglePause(), onResume: () => togglePause(), onFinish: finish,
    onMark: mark, onVocabulary: () => api.openSettings('vocabulary'), onError: error => status(error.message)
  });
  const playbackBlocked = () => Boolean(local && ['system', 'both'].includes(local.mode) && ['requesting', 'recording', 'paused'].includes(local.phase));
  function current() {
    if (local) return local;
    return active(remote.phase) ? remote : null;
  }
  function configureLive(session, prefs = {}) {
    session.liveEnabled = Boolean(prefs.liveEnabled || (prefs.liveTranscriptAssist && ['local', 'analysis'].includes(prefs.transcriptAssist)));
    const enabled = Boolean(prefs.liveTranscriptAssist && ['local', 'analysis'].includes(prefs.transcriptAssist));
    session.liveTranscriptAssist = enabled;
    if (session.assistance && (!enabled || session.assistMode !== prefs.transcriptAssist)) {
      session.assistance.stop(); session.assistance = null;
      session.segments = session.segments.map(({ clean, joinPrevious, state, ...source }) => source);
    }
    if (enabled && !session.assistance) {
      const previous = session.segments || [];
      session.assistMode = prefs.transcriptAssist;
      session.assistance = createLiveTranscriptAssist({ assist: payload => api.liveAssist(payload), cancel: sessionId => { void api.cancelLiveAssist?.(sessionId).catch(() => {}); }, onChange: render,
        onError: () => { session.note = prefs.language === 'en' ? 'Correction unavailable. Source captions remain visible.' : '纠错暂不可用，原文字幕仍会保留。'; render(); } });
      session.segments = session.assistance.segments;
      for (const source of previous) session.assistance.append(source);
    }
    if (session.liveEnabled) holdForWarmup(session);
    else { session.warming = false; session.captionQueue = []; if (session.note === warmupNote) session.note = ''; }
  }
  const warmupNote = '录音已经开始。字幕还在预热，现在说的话都会留下。';
  const readyNote = '可以说话了。停一下就会出字。';
  function hasCaption(session) {
    return Boolean(session.provisional?.text?.trim()) || (session.segments || []).some(segment => segment.text?.trim());
  }
  function clearPrompt(session) {
    if (session.note === warmupNote || session.note === readyNote) session.note = '';
  }
  function holdForWarmup(session) {
    if (session.warm) { if (!session.warming) pumpLive(session); return; }
    session.warming = true;
    if (!hasCaption(session)) session.note = warmupNote;
    session.warm = (api.warmTranscribe?.() ?? Promise.resolve(false)).catch(() => false).finally(() => {
      session.warming = false;
      session.warmupUntil = elapsed(session.clock);
      session.recorder?.dropPendingCaption?.();
      if (session.liveEnabled === false) return;
      if (!hasCaption(session)) session.note = readyNote;
      render();
      pumpLive(session);
    });
  }
  function appendTranscript(session, result, start, boundary, clipSeconds) {
    if (!acceptingCaptions(session.phase)) return;
    const clipEnd = start + (clipSeconds > 0 ? clipSeconds : 0);
    const append = segment => { segment.boundary = boundary; return session.assistance ? session.assistance.append(segment) : session.segments.push(segment); };
    session.segments ||= [];
    if (result.segments?.length) result.segments.forEach(segment => append({ ...segment, start: start + segment.start, end: Number.isFinite(segment.end) ? start + segment.end : clipEnd, ...(Array.isArray(segment.words) ? { words: segment.words.map(word => ({ ...word, start: start + word.start, end: start + word.end })) } : {}) }));
    else if (result.text) append({ start, end: clipEnd, text: result.text });
    if (result.speakers) session.speakers = result.speakers;
    if (hasCaption(session)) clearPrompt(session);
    render();
  }
  function captionText(result) {
    if (result?.text) return result.text;
    return result?.segments?.map(segment => segment.text).filter(Boolean).join('') || '';
  }
  function visibleSegments(session) {
    if (!session) return [];
    const base = session.segments || [];
    return session.provisional ? [...base, session.provisional] : base;
  }
  function enqueueLive(session, bytes, start, committed = true) {
    if (session.warming || session.liveEnabled === false || !api.liveTranscribe) return;
    if (Number.isFinite(session.warmupUntil) && start < session.warmupUntil - 0.05) return;
    const job = { bytes, start, asrPrepared: session.recorder?.asrPrepared === true, boundary: session.captionBoundary || 0, committed: committed !== false, phrase: session.captionPhrase || 0 };
    if (job.committed) session.captionPhrase = job.phrase + 1;
    const queue = session.captionQueue ||= [];
    if (!job.committed && queue.length && !queue[queue.length - 1].committed) queue[queue.length - 1] = job;
    else queue.push(job);
    pumpLive(session);
  }
  function pumpLive(session) {
    if (session.warming || session.captionBusy || !session.captionQueue?.length || !acceptingCaptions(session.phase)) return;
    const job = session.captionQueue.shift();
    session.captionBusy = true;
    void api.liveTranscribe(job.bytes, false, job.asrPrepared === true).then(result => {
      if (!acceptingCaptions(session.phase)) return;
      if (!job.committed && job.phrase !== (session.captionPhrase || 0)) return;
      if (job.committed) {
        session.provisional = null;
        appendTranscript(session, result, job.start, job.boundary, wavDuration(job.bytes));
      } else {
        const text = captionText(result);
        if (text) session.provisional = { start: job.start, text, boundary: job.boundary };
        if (hasCaption(session)) clearPrompt(session);
        render();
      }
    }).catch(error => {
      if (active(session.phase)) status('实时转写失败：' + error.message);
    }).finally(() => {
      session.captionBusy = false;
      pumpLive(session);
    });
  }
  function render() {
    const session = current();
    const phase = session?.phase || 'idle';
    const mode = session === remote ? 'device' : local?.mode;
    const seconds = session ? elapsed(session.clock) : 0;
    if (!session) clearInterval(timer);
    source.disabled = Boolean(session);
    source.options[0].textContent = '自动 · ' + (remote.connected ? '密盒' : '麦克风');
    record.disabled = phase === 'saving';
    record.textContent = active(phase) ? stageClock(seconds) + (phase === 'paused' ? '　已暂停' : '　录音中') :
      ({ requesting: '取消录音', saving: '正在保存录音…', retry: '重试保存录音' })[phase] || '开始录音';
    record.title = active(phase) ? '回到录音舞台' : record.textContent;
    if (playbackBlocked() && !player.paused) player.pause();
    stage.update({
      phase: active(phase) || phase === 'saving' ? phase : 'idle', sourceKind: mode, canPause: mode !== 'xiaomi', sourceName: local?.sourceName || names[mode],
      elapsed: seconds, levels: local?.levels || remote.levels || [], levelTotal: local?.levelTotal || remote.levelTotal || 0, marks: local?.marks || remote.marks || [],
      liveTranscriptAssist: session?.liveTranscriptAssist, segments: visibleSegments(session), speakers: local?.speakers || remote.speakers || {}, canMark: true, note: mode === 'xiaomi' ? (phase === 'paused' ? '已暂停。按住语音键继续，在录音舞台按确认键（回车）结束并保存。' : local?.note || '正在等待遥控器传送声音…') : mode === 'device' ? remote.note || '没开实时转写，这里不出字，声音也画不出来。录音照常在录。' : local?.note || '录完后，可以在录音详情中转写并整理成纪要。'
    });
    document.dispatchEvent(new CustomEvent('beanpod-recording-state', { detail: {
      phase, elapsed: seconds, source: mode || source.value, sourceName: local?.sourceName || names[mode] || source.selectedOptions[0]?.textContent || '',
      deviceConnected: remote.connected, withSystem: ['system', 'both'].includes(source.value), canPause: mode !== 'xiaomi', level: local?.latestLevel || local?.levels?.at(-1) || remote.levels?.at(-1) || 0
    } }));
  }
  document.addEventListener('beanpod-notch-state-request', render);
  function startTicks() {
    clearInterval(timer);
    timer = setInterval(() => {
      if (local?.phase === 'recording') {
        local.levels.push(local.audio.level());
        if (local.levels.length > 512) local.levels.shift();
        local.levelTotal++;
      }
      render();
    }, 100);
  }
  function togglePause() {
    if (!local) return deviceCommand(remote.phase === 'paused' ? 'start' : 'pause');
    if (!active(local.phase)) return;
    const resume = local.phase === 'paused';
    if (resume) { local.captionBoundary = (local.captionBoundary || 0) + 1; local.recorder.resume(); } else local.recorder.pause();
    setClock(local.clock, resume);
    local.phase = resume ? 'recording' : 'paused';
    render();
  }
  function mark() {
    if (!local && remote.phase === 'recording') {
      return api.markDeviceRecording(elapsed(remote.clock)).then(marks => { remote.marks = marks; render(); }).catch(fail);
    }
    if (local?.phase !== 'recording') return;
    const seconds = elapsed(local.clock);
    if (!local.marks.length || seconds - local.marks.at(-1) >= 2) local.marks.push(seconds);
    render();
  }
  function finish() {
    if (!local) { remote.assistance?.stop(); return deviceCommand('stop'); }
    if (!active(local.phase)) return;
    setClock(local.clock, false);
    local.assistance?.stop();
    local.phase = 'saving';
    render();
    if (local.mode === 'xiaomi') local.stopRemote?.();
    if (local.recorder.state !== 'inactive') local.recorder.stop();
    void local.audio.close();
  }
  function savedCaptions(session) {
    return (session.segments || []).flatMap(segment => {
      const text = typeof segment?.text === 'string' ? segment.text.trim() : '';
      if (!text || !Number.isFinite(segment.start)) return [];
      return [{ start: segment.start, ...(Number.isFinite(segment.end) ? { end: segment.end } : {}), text, ...(segment.clean ? { clean: segment.clean } : {}) }];
    });
  }
  async function drainLive(session) {
    const deadline = performance.now() + 120000;
    while ((session.captionBusy || session.captionQueue?.length) && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  }
  async function save(session) {
    session.phase = 'saving';
    render();
    await drainLive(session);
    let item;
    const captions = session.mode === 'microphone' || session.mode === 'xiaomi' ? savedCaptions(session) : null;
    try { item = await api.saveCapture(session.bytes, session.clock.seconds, session.mode, session.marks, captions, session.warmupUntil || 0); }
    catch (error) {
      session.phase = 'retry'; render();
      status('录音保存失败，可重试：' + error.message);
      return;
    }
    session.bytes = null;
    local = null;
    render();
    if (item.askKeep) keep.show(item, names[session.mode]); else imported(item);
    if (active(remote.phase)) stage.open();
    status('录音已保存。');
    await refresh();
  }
  function fail(error) { status('操作失败：' + error.message); }
  async function start(mode) {
    keep.dismiss();
    const session = { mode, phase: 'requesting', marks: [], segments: [], levels: [], levelTotal: 0, clock: newClock() };
    local = session;
    const audio = new AudioCapture(mode, () => { if (local !== session) return; if (active(session.phase)) finish(); else void audio.close(); });
    session.audio = audio;
    render();
    try {
      let display;
      if (mode !== 'microphone') {
        if (!api.armSystemCapture(true)) throw new Error('无法申请系统音频');
        display = navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      }
      await audio.open(display, () => api.capturePreferences?.());
      if (session !== local || audio.closed) return;
      const capturePrefs = await api.capturePreferences?.();
      const recorder = new PCMRecorder(audio, { voxtOptimization: capturePrefs?.voxtOptimization === true, onClip(bytes, start, committed) {
        if (local === session) enqueueLive(session, bytes, start, committed);
      } });
      recorder.onlimit = () => { status('已达到单次录音容量限制，正在保存。'); finish(); };
      configureLive(session, capturePrefs);
      if (local !== session || audio.closed) return;
      session.recorder = recorder;
      const chunks = [];
      let size = 0;
      recorder.ondataavailable = event => {
        if (!event.data.size) return;
        chunks.push(event.data);
        size += event.data.size;
        if (size > 240 * 1024 * 1024 && active(session.phase)) finish();
      };
      recorder.onstop = async () => {
        try {
          setClock(session.clock, false);
          await audio.close();
          session.bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
          if (!session.bytes.length) { local = null; render(); status('录音失败，没有收到音频数据。'); return; }
          await save(session);
        } catch (error) { fail(error); }
      };
      recorder.onerror = event => {
        status('录音中断：' + (event.error?.message || '音频来源不可用'));
        if (active(session.phase)) finish();
      };
      recorder.start(1000);
      session.phase = 'recording';
      setClock(session.clock, true); render(); startTicks();
      status('正在录音。');
    } catch (error) {
      await audio.close();
      if (local === session) { local = null; render(); fail(error); }
    } finally { if (!local || local === session) api.armSystemCapture(false); }
  }
  function activate() {
    if (local?.phase === 'retry') return save(local).catch(fail);
    if (local?.phase === 'requesting') {
      api.armSystemCapture(false); void local.audio.close(); local = null; render(); status('录音已取消。'); return;
    }
    if (current()) { stage.open(); return; }
    if (source.value === 'auto' && remote.connected) return deviceCommand('start');
    return start(source.value === 'auto' ? 'microphone' : source.value);
  }
  function remoteStart(name, stopRemote) {
    if (local?.mode === 'xiaomi' && local.phase === 'paused') {
      local.captionBoundary = (local.captionBoundary || 0) + 1; local.recorder.resume(); local.phase = 'recording'; setClock(local.clock, true); render(); return;
    }
    if (current()) { status('先结束当前录音，再使用遥控器。'); stopRemote(); return; }
    keep.dismiss();
    const session = { mode: 'xiaomi', sourceName: name, stopRemote, phase: 'recording', marks: [], segments: [], levels: [], levelTotal: 0, clock: newClock(), latestLevel: 0 };
    session.audio = { context: { sampleRate: 16000 }, level: () => session.latestLevel, close: async () => {} };
    session.recorder = new PCMRecorder(session.audio, { onClip(bytes, start, committed) {
      if (local === session) enqueueLive(session, bytes, start, committed);
    } });
    session.recorder.state = 'recording';
    session.recorder.onlimit = () => { status('已达到单次录音容量限制，正在保存。'); finish(); };
    session.recorder.ondataavailable = event => { session.blob = event.data; };
    session.recorder.onstop = async () => {
      try {
        session.bytes = new Uint8Array(await session.blob.arrayBuffer()); session.blob = null;
        if (session.bytes.length <= 44) { local = null; render(); status('遥控器没有传来可保存的声音。'); return; }
        await save(session);
      } catch (error) { fail(error); }
    };
    session.warming = true;
    session.note = warmupNote;
    local = session; setClock(session.clock, true); render(); startTicks();
    void api.capturePreferences?.().then(prefs => { if (local !== session) return; configureLive(session, prefs); render(); }).catch(error => { session.warming = false; fail(error); });
  }
  const stopLiveEvents = api.onDeviceEvent?.(message => {
    if (message.type === 'live-error') { remote.note = '实时转写暂不可用：' + message.message; render(); return; }
    if (message.type !== 'live-audio' || !active(remote.phase) || local) return;
    const session = remote;
    void (async () => {
      session.decoder ||= new AudioContext({ sampleRate: 16000 });
      const decoded = await session.decoder.decodeAudioData(message.bytes.buffer.slice(message.bytes.byteOffset, message.bytes.byteOffset + message.bytes.byteLength));
      if (remote !== session) return;
      const samples = decoded.getChannelData(0), pcm = Int16Array.from(samples, value => Math.round(Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767)));
      session.levels ||= []; session.levelTotal ||= 0;
      for (let i = 0; i < samples.length; i += 1600) {
        const chunk = samples.subarray(i, i + 1600), power = chunk.reduce((sum, value) => sum + value * value, 0) / Math.max(1, chunk.length);
        session.levels.push(Math.min(1, Math.sqrt(power) * 4)); session.levelTotal++;
      }
      session.levels = session.levels.slice(-512); render();
      if (session.warming) return;
      const queue = session.captionQueue ||= [];
      const phrase = session.captionPhrase || 0;
      session.captionPhrase = phrase + 1;
      queue.push({ bytes: encodeWav([pcm], decoded.sampleRate), start: message.start, committed: true, phrase });
      pumpLive(session);
    })().catch(error => { if (remote === session) { session.note = '实时转写失败：' + error.message; render(); } });
  });
  record.onclick = activate;
  source.onchange = () => { $('capture-notice').hidden = !['system', 'both'].includes(source.value); render(); };
  player.addEventListener('play', () => { if (playbackBlocked()) player.pause(); });
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.repeat || (!event.ctrlKey && !event.metaKey) || event.shiftKey || event.altKey) return;
    const key = event.key.toLowerCase();
    if (![',', 'r', 'd', '.', 'l'].includes(key)) return;
    event.preventDefault();
    if (key === ',') { void api.openSettings().catch(fail); return; }
    if (key === 'r' && !current()) return activate();
    if (!active(current()?.phase)) return;
    if (key === 'r') togglePause();
    if (key === 'd') mark();
    if (key === '.') finish();
    if (key === 'l') stage.isOpen() ? stage.collapse() : stage.open();
  });
  window.addEventListener('focus', () => {
    const session = current();
    if (session) void api.capturePreferences?.().then(prefs => { if (session === current()) { configureLive(session, prefs); render(); } }).catch(fail);
  });
  window.addEventListener('unload', () => { clearInterval(timer); local?.assistance?.stop(); remote.assistance?.stop(); stopLiveEvents?.(); void remote.decoder?.close(); keep.dismiss(); stage.destroy(); void local?.audio.close(); });
  render();
  return {
    remoteStart,
    remoteSamples(samples) {
      if (local?.mode !== 'xiaomi' || local.phase !== 'recording') return;
      local.latestLevel = Math.min(1, Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / Math.max(1, samples.length)) * 4);
      local.recorder.addSamples(samples);
    },
    remoteEnd() { if (local?.mode === 'xiaomi' && local.phase === 'recording') togglePause(); },
    remoteFinish() { if (local?.mode !== 'xiaomi' || !active(local.phase)) return false; finish(); return true; },
    imported(item) { if (item.alreadyImported) return; if (item.askKeep) keep.show(item, '密盒'); else imported(item); },
    hasUnsavedCapture: () => Boolean(local),
    deviceState(connected, phase) {
      if (!connected || !active(phase)) { remote.assistance?.stop(); void remote.decoder?.close(); remote = { connected, phase: 'idle', marks: [], clock: newClock() }; }
      else if (remote.phase !== phase) {
        if (remote.phase === 'paused' && phase === 'recording') remote.captionBoundary = (remote.captionBoundary || 0) + 1;
        remote.connected = connected;
        remote.phase = phase; setClock(remote.clock, phase === 'recording');
        const session = remote;
        session.warming = true;
        if (!hasCaption(session)) session.note = warmupNote;
        void api.capturePreferences?.().then(prefs => { if (remote === session) { configureLive(session, prefs); render(); } }).catch(error => { session.warming = false; fail(error); });
        startTicks();
      }
      render();
    }
  };
}
