import path from 'node:path';
import os from 'node:os';
import { copyFile, link, mkdtemp, rm, stat } from 'node:fs/promises';
import { normalizeAudio } from './audio.mjs';
import { runMultimodal } from './multimodal.mjs';
import { wavDuration } from '../workbench/media.mjs';
import { findTool, runTool } from '../workbench/tools.mjs';

export function parseSpeakerTurns(output, duration, { mergeSilence = true } = {}) {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('音频时长无效');
  const turns = [];
  for (const line of output.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields[1] !== '--') continue;
    const start = Number(fields[0]), end = Number(fields[2]), label = fields[3];
    // sherpa 的末段结束时间会略微超出音频时长，越界部分截断而不是丢弃整份结果
    if (fields.length !== 4 || !/^speaker_\d+$/.test(label)
        || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= duration
        || end <= start || end > duration + 0.5) throw new Error('说话人时间区间无效');
    turns.push({ start, end: Math.min(end, duration), label });
  }
  if (!turns.length) throw new Error('未检测到可区分说话人的语音');
  turns.sort((a, b) => a.start - b.start || a.label.localeCompare(b.label));
  const ids = new Map();
  const events = new Map();
  for (const { start, end, label } of turns) {
    if (!ids.has(label)) ids.set(label, ids.size);
    for (const [time, delta] of [[start, 1], [end, -1]]) {
      if (!events.has(time)) events.set(time, []);
      events.get(time).push([ids.get(label), delta]);
    }
  }
  const boundaries = [...events.keys()].sort((a, b) => a - b);
  const active = new Map();
  const windows = [];
  for (let i = 0; i + 1 < boundaries.length; i++) {
    const start = boundaries[i], end = boundaries[i + 1];
    for (const [id, delta] of events.get(start)) {
      const count = (active.get(id) ?? 0) + delta;
      if (count) active.set(id, count);
      else active.delete(id);
    }
    if (!active.size) continue;
    const speaker = active.size === 1 ? active.keys().next().value : null;
    const previous = windows.at(-1);
    if (previous && previous.speaker === speaker && start - previous.end <= (mergeSilence ? 0.45 : 0) + 1e-9) previous.end = end;
    else windows.push({ start, end, speaker });
  }
  return { windows, speakers: [...ids].map((_, index) => `说话人 ${index + 1}`) };
}

export function validateSpeakerCount(numSpeakers) {
  if (numSpeakers != null && (!Number.isInteger(numSpeakers) || numSpeakers < 1 || numSpeakers > 2147483647)) throw new Error('说话人数应为 1 至 2147483647 的整数');
  return numSpeakers ?? null;
}

export function speakerDiarizationArguments(audio, numSpeakers) {
  validateSpeakerCount(numSpeakers);
  return ['--embedding.model=camplus.onnx', '--segmentation.pyannote-model=segmentation.onnx',
    '--embedding.num-threads=2', '--segmentation.num-threads=2', '--min-duration-off=0.15',
    ...(numSpeakers == null ? [] : [`--clustering.num-clusters=${numSpeakers}`]), path.basename(audio)];
}

function validateTimedSegments(segments) {
  if (!Array.isArray(segments) || !segments.length || !segments.every((segment, index) =>
    segment && Number.isFinite(segment.start) && segment.start >= 0 && typeof segment.text === 'string'
    && (index === 0 || segment.start >= segments[index - 1].start))) throw new Error('需要已有带时间戳的文字稿');
}

export function alignSpeakerLabels(segments, { windows, speakers, duration }) {
  validateTimedSegments(segments);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('音频时长无效');
  const nextStarts = new Array(segments.length);
  for (let i = segments.length - 1; i >= 0; i--) {
    nextStarts[i] = i + 1 < segments.length
      ? segments[i + 1].start > segments[i].start ? segments[i + 1].start : nextStarts[i + 1]
      : duration;
  }
  let firstWindow = 0;
  const relabeled = segments.map((segment, index) => {
    const next = nextStarts[index];
    const end = Math.min(duration, Number.isFinite(segment.end) && segment.end > segment.start && segment.end <= next ? segment.end : next);
    const coverage = new Map();
    let speech = 0;
    while (firstWindow < windows.length && windows[firstWindow].end <= segment.start) firstWindow++;
    for (let i = firstWindow; i < windows.length; i++) {
      const window = windows[i];
      if (window.start >= end) break;
      const overlap = Math.max(0, Math.min(end, window.end) - Math.max(segment.start, window.start));
      speech += overlap;
      if (window.speaker != null) coverage.set(window.speaker, (coverage.get(window.speaker) || 0) + overlap);
    }
    let speaker = null;
    for (const [id, covered] of coverage) if (speech > 0 && covered / speech >= 0.7 - 1e-9) speaker = id;
    return { ...segment, speaker };
  });
  if (!relabeled.some(segment => segment.speaker != null)) throw new Error('未能为现有分段确定说话人，原有标记已保留');
  return { segments: relabeled, speakers: [...speakers] };
}

async function withSpeakerWindows(file, { signal, runtimeDirectory, runtimeResources, numSpeakers, mergeSilence = true, priority }, consume) {
  validateSpeakerCount(numSpeakers);
  signal?.throwIfAborted();
  const root = runtimeDirectory || process.env.BEANPOD_DIARIZATION_DIR || path.join(runtimeResources || process.resourcesPath || path.resolve('Windows'), 'local-tools', 'speaker-diarization');
  const executable = path.join(root, 'bin', 'sherpa-onnx-offline-speaker-diarization' + (process.platform === 'win32' ? '.exe' : ''));
  const embedding = path.join(root, 'camplus.onnx');
  const segmentation = path.join(root, 'segmentation.onnx');
  for (const asset of [executable, embedding, segmentation]) if (!(await stat(asset).catch(() => null))?.isFile()) throw new Error('本机说话人区分组件缺失，请重新安装完整离线包');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-speakers-'));
  try {
    const audio = await normalizeAudio(file, dir, { signal });
    const duration = await wavDuration(audio);
    if (!duration) throw new Error('音频时长无效');
    // The Windows diarizer reads narrow argv paths. A Unicode working directory with ASCII filenames also works on non-UTF-8 systems.
    for (const model of [embedding, segmentation]) {
      const staged = path.join(dir, path.basename(model));
      try { await link(model, staged); }
      catch { await copyFile(model, staged); }
    }
    const output = await runTool(executable, speakerDiarizationArguments(audio, numSpeakers), { cwd: dir, signal, priority, timeout: Math.max(1_800_000, Math.ceil(duration * 4 * 1000)) });
    signal?.throwIfAborted();
    const turns = parseSpeakerTurns(output, duration, { mergeSilence });
    if (numSpeakers != null && turns.speakers.length !== numSpeakers) {
      throw new Error(`指定了 ${numSpeakers} 位说话人，但这段录音只区分出 ${turns.speakers.length} 组，原有标记已保留。`);
    }
    return await consume({ ...turns, duration, audio, dir });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export function speakerWindows(file, options = {}) {
  return withSpeakerWindows(file, options, turns => ({ windows: turns.windows, speakers: turns.speakers, duration: turns.duration }));
}

export async function runSpeakerRelabel(file, segments, options = {}) {
  validateTimedSegments(segments);
  return withSpeakerWindows(file, { ...options, mergeSilence: false }, turns => alignSpeakerLabels(segments, turns));
}

export async function runQwenDiarization(file, config, { signal, runtimeDirectory } = {}) {
  if (config.provider !== 'qwen-asr') throw new Error('说话人区分仅支持本机 Qwen3-ASR');
  return withSpeakerWindows(file, { signal, runtimeDirectory, runtimeResources: config.runtimeResources }, async ({ windows, speakers, audio, dir }) => {
    const ffmpeg = await findTool('ffmpeg');
    const segments = [];
    for (const turn of windows) {
      for (let start = turn.start; start < turn.end - 1e-6; start += 25) {
        signal?.throwIfAborted();
        const end = Math.min(start + 25, turn.end);
        const clip = path.join(dir, 'turn.wav');
        await runTool(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', String(start), '-i', audio, '-t', String(end - start), '-c:a', 'pcm_s16le', clip], { signal, timeout: 300000 });
        const result = await runMultimodal(clip, { ...config, fallback: undefined }, { signal });
        segments.push({ start, end, speaker: turn.speaker, text: result.transcript });
      }
    }
    signal?.throwIfAborted();
    return { transcript: segments.map(segment => segment.text).join('\n'), segments, speakers, modelUsed: config.model };
  });
}
