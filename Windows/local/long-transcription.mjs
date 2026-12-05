import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { normalizeAudio, pcm16kMonoWav } from './audio.mjs';
import { findTool, runTool } from '../workbench/tools.mjs';
import { runMultimodal } from './multimodal.mjs';
import { alignSpeakerLabels, speakerWindows } from './speaker-diarization.mjs';
import { encodeWav, readMonoPCM } from '../client/pcm-wav.mjs';
import { lastPauseCut } from '../client/pcm-recorder.mjs';

export const longRecordingSeconds = 600;
const sampleRate = 16000;
const longestSentenceSeconds = 15;

export function sentenceChunks(samples, rate = sampleRate) {
  const ranges = [];
  const longest = longestSentenceSeconds * rate;
  let start = 0;
  while (samples.length - start > longest) {
    const cut = Math.max(Math.floor(rate * 1.5), Math.min(lastPauseCut(samples.subarray(start, start + longest), rate, true) ?? longest, longest));
    ranges.push({ start, end: start + cut });
    start += cut;
  }
  if (samples.length - start > rate / 4) ranges.push({ start, end: samples.length });
  return ranges;
}

export function hasSpeech(samples) {
  const frame = 320, count = Math.floor(samples.length / frame);
  if (count < 10) return false;
  const energy = new Float64Array(count);
  for (let index = 0; index < count; index++) {
    let total = 0;
    for (let offset = index * frame; offset < (index + 1) * frame; offset++) {
      const value = samples[offset] / 32768;
      total += value * value;
    }
    energy[index] = Math.sqrt(total / frame);
  }
  energy.sort();
  const loud = energy[Math.floor(count * 9 / 10)], quiet = energy[Math.floor(count / 5)];
  return loud > 0.005 && loud > quiet * 1.8;
}

export function isFiller(text) {
  const core = [...text].filter(char => !/[\p{P}\s]/u.test(char));
  return core.length <= 2 && core.every(char => '啊嗯呃哦唉哎嘿噢额'.includes(char));
}

function emptyRecognition(error) {
  return /没有返回转写|未返回完整|没有可转写/.test(String(error?.message || ''));
}

async function loadSamples(file, directory, signal) {
  const audio = (await pcm16kMonoWav(file)) ? file : await normalizeAudio(file, directory, { signal });
  const { samples, rate } = readMonoPCM(await readFile(audio));
  if (rate !== sampleRate || !samples.length) throw new Error('音频时长无效');
  return samples;
}

const captionGapSeconds = 8;

export function liveCaptionPlan(segments, duration) {
  const rows = (Array.isArray(segments) ? segments : []).flatMap(segment => {
    const start = Number(segment?.start);
    const text = typeof segment?.text === 'string' ? segment.text.trim() : '';
    if (!Number.isFinite(start) || start < 0 || !text) return [];
    const end = Number(segment.end);
    return [{ start, end: Number.isFinite(end) && end > start ? end : start, text, ...(typeof segment.clean === 'string' && segment.clean ? { clean: segment.clean } : {}) }];
  }).sort((left, right) => left.start - right.start);
  if (!rows.length || !(duration > 0)) return { useLive: false, segments: [], gaps: [] };
  const gaps = [];
  let cursor = 0;
  for (const row of rows) {
    if (row.start - cursor > captionGapSeconds) gaps.push({ start: cursor, end: row.start });
    cursor = Math.max(cursor, row.end);
  }
  if (duration - cursor > captionGapSeconds) gaps.push({ start: cursor, end: duration });
  const missing = gaps.reduce((sum, gap) => sum + gap.end - gap.start, 0);
  const useLive = missing / duration < 0.25;
  return { useLive, segments: rows, gaps: useLive ? gaps : [] };
}

/** 预热阶段不送实时识别。保存时把 0…warmupUntil 当作必须补上的空档。 */
export function withWarmupGap(plan, warmupUntil, duration) {
  if (!plan?.useLive) return plan;
  const warmup = Number(warmupUntil);
  const total = Number(duration);
  if (!(warmup > 0.4) || !(total > warmup)) return plan;
  const end = Math.min(warmup, total);
  const gaps = Array.isArray(plan.gaps) ? plan.gaps.map(gap => ({ ...gap })) : [];
  const covered = gaps.some(gap => gap.start <= 0.05 && gap.end >= end - 0.05);
  if (!covered) gaps.unshift({ start: 0, end, force: true });
  return { ...plan, gaps };
}

export function resumePoint(segments) {
  if (!Array.isArray(segments) || !segments.length) return { kept: [], from: 0 };
  const from = Number(segments[segments.length - 1]?.start);
  if (!Number.isFinite(from) || from < 0) return { kept: [], from: 0 };
  return { kept: segments.slice(0, -1).map(segment => ({ ...segment })), from };
}

export function mergeResume(kept, added) {
  return [...(kept || []).map(segment => ({ ...segment })), ...(added || [])];
}

export async function transcribeBySentences(file, config, { signal, onSegments, fromSeconds = 0 } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'beanpod-sentences-'));
  try {
    const samples = await loadSamples(file, directory, signal);
    const duration = samples.length / sampleRate;
    const clip = path.join(directory, 'sentence.wav');
    const segments = [];
    for (const range of sentenceChunks(samples)) {
      signal?.throwIfAborted();
      if (range.end / sampleRate <= fromSeconds + 0.05) continue;
      const piece = samples.subarray(range.start, range.end);
      if (!hasSpeech(piece)) continue;
      await writeFile(clip, encodeWav([piece], sampleRate));
      let text = '';
      try {
        text = (await runMultimodal(clip, config, { signal })).transcript.trim();
      } catch (error) {
        if (signal?.aborted || !emptyRecognition(error)) throw error;
      }
      if (!text || isFiller(text)) continue;
      segments.push({ start: range.start / sampleRate, end: range.end / sampleRate, text });
      await onSegments?.({ transcript: segments.map(segment => segment.text).join('\n'), segments: segments.map(segment => ({ ...segment })), duration });
    }
    if (!segments.length) {
      if (fromSeconds > 0) return { transcript: '', segments: [], duration, modelUsed: config.model };
      throw new Error('音频没有可转写的内容');
    }
    return { transcript: segments.map(segment => segment.text).join('\n'), segments, duration, modelUsed: config.model };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export function serialQueue() {
  let tail = Promise.resolve();
  let pending = 0;
  const enqueue = task => {
    pending++;
    const run = tail.then(task).finally(() => { pending--; });
    tail = run.catch(() => {});
    return run;
  };
  enqueue.pending = () => pending;
  return enqueue;
}

export async function speakerTimeline(file, { signal, runtimeResources } = {}) {
  const parsed = await speakerWindows(file, { signal, runtimeResources, priority: os.constants.priority.PRIORITY_BELOW_NORMAL });
  return parsed?.windows?.length ? parsed : null;
}

export async function fillCaptionGaps(file, segments, gaps, config, { signal } = {}) {
  const merged = segments.map(segment => ({ ...segment }));
  if (!gaps?.length) return merged;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'beanpod-caption-gaps-'));
  try {
    const ffmpeg = await findTool('ffmpeg');
    for (const gap of gaps) {
      signal?.throwIfAborted();
      const length = gap.end - gap.start;
      if (!(length > 0.4) || (!(length > captionGapSeconds) && gap.force !== true)) continue;
      const clip = path.join(directory, `gap-${merged.length}.wav`);
      await runTool(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', String(gap.start), '-t', String(length), '-i', file, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', clip], { signal, timeout: 120000 });
      try {
        const piece = await transcribeBySentences(clip, config, { signal });
        for (const segment of piece.segments) merged.push({ ...segment, start: gap.start + segment.start, end: gap.start + (segment.end ?? segment.start) });
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
  merged.sort((left, right) => left.start - right.start);
  return merged;
}

export function fillSpeakers(segments, timeline) {
  if (!Array.isArray(segments) || !segments.length || segments.some(segment => Number.isInteger(segment.speaker))) return null;
  try { return alignSpeakerLabels(segments, timeline); }
  catch { return null; }
}
