import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fillSpeakers, hasSpeech, isFiller, liveCaptionPlan, longRecordingSeconds, mergeResume, resumePoint, sentenceChunks, serialQueue, withWarmupGap } from './long-transcription.mjs';
import { RecordingLibrary } from '../library/index.mjs';
import { runTool } from '../workbench/tools.mjs';

const rate = 16000;

function speechWithPauses(pattern) {
  const samples = new Int16Array(pattern.reduce((sum, [seconds]) => sum + seconds * rate, 0));
  let offset = 0;
  for (const [seconds, loud] of pattern) {
    for (let i = 0; i < seconds * rate; i++) samples[offset + i] = loud ? Math.round(8000 * Math.sin(i / 7)) : (i % 2 ? 20 : -20);
    offset += seconds * rate;
  }
  return samples;
}

test('long recordings split at pauses into sentences of at most 15 seconds', () => {
  assert.equal(longRecordingSeconds, 600);
  const samples = speechWithPauses([[6, true], [1, false], [6, true], [1, false], [6, true], [1, false], [6, true]]);
  const chunks = sentenceChunks(samples);
  assert.equal(chunks[0].start, 0);
  assert.equal(chunks.at(-1).end, samples.length);
  for (let i = 1; i < chunks.length; i++) assert.equal(chunks[i].start, chunks[i - 1].end);
  for (const chunk of chunks) assert.ok(chunk.end - chunk.start <= 15 * rate);
  const firstCut = chunks[0].end / rate;
  assert.ok(firstCut > 13 && firstCut < 14, `cut at ${firstCut}s should land inside the second pause`);
});

test('warmup forces an offline gap at the start of a live transcript', () => {
  const plan = liveCaptionPlan([
    { start: 6, end: 35, text: '预热后继续讲。' },
    { start: 35, end: 58, text: '收尾。' },
  ], 60);
  assert.equal(plan.useLive, true);
  assert.equal(plan.gaps.length, 0);
  const next = withWarmupGap(plan, 6, 60);
  assert.deepEqual(next.gaps[0], { start: 0, end: 6, force: true });
  assert.equal(withWarmupGap(plan, 0.2, 60), plan);
});

test('silence and filler words are skipped', () => {
  assert.equal(hasSpeech(speechWithPauses([[2, false]])), false);
  assert.equal(hasSpeech(speechWithPauses([[1, false], [1, true], [1, false]])), true);
  assert.equal(isFiller('嗯。'), true);
  assert.equal(isFiller('好的'), false);
});

test('speakers are filled by time and never replace existing labels', () => {
  const timeline = { windows: [{ start: 0, end: 5, speaker: 0 }, { start: 5, end: 10, speaker: 1 }], speakers: ['说话人 1', '说话人 2'], duration: 10 };
  const filled = fillSpeakers([{ start: 0, end: 4.8, text: '甲', clean: '甲。' }, { start: 5, end: 10, text: '乙' }], timeline);
  assert.deepEqual(filled.segments.map(segment => segment.speaker), [0, 1]);
  assert.equal(filled.segments[0].clean, '甲。');
  assert.equal(fillSpeakers([{ start: 0, end: 5, text: '甲', speaker: 1 }], timeline), null);
  assert.equal(fillSpeakers([], timeline), null);
});

test('background speaker jobs run one at a time and a failure does not block the next', async () => {
  const queue = serialQueue();
  const events = [];
  let release;
  const first = queue(() => new Promise(resolve => { events.push('first start'); release = () => { events.push('first end'); resolve(1); }; }));
  const second = queue(async () => { events.push('second start'); throw new Error('boom'); });
  const third = queue(async () => { events.push('third start'); return 3; });
  assert.equal(queue.pending(), 3);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(events, ['first start']);
  release();
  assert.equal(await first, 1);
  await assert.rejects(second, /boom/);
  assert.equal(await third, 3);
  assert.deepEqual(events, ['first start', 'first end', 'second start', 'third start']);
  assert.equal(queue.pending(), 0);
});

test('a tool started with lowered priority runs below normal', { skip: process.platform !== 'win32' }, async () => {
  const below = os.constants.priority.PRIORITY_BELOW_NORMAL;
  for (let attempt = 0; attempt < 5; attempt++) {
    const output = await runTool(process.execPath, ['-e', 'console.log(require("os").getPriority())'], { priority: below, timeout: 30000 });
    assert.equal(Number(output.trim()), below);
  }
  const normal = await runTool(process.execPath, ['-e', 'console.log(require("os").getPriority())'], { timeout: 30000 });
  assert.equal(Number(normal.trim()), os.constants.priority.PRIORITY_NORMAL);
});

test('live captions stay when the holes are small and are discarded when the holes dominate', () => {
  const covered = liveCaptionPlan([
    { start: 0, end: 20, text: '开场' },
    { start: 21, end: 50, text: '讨论' },
    { start: 70, end: 100, text: '结尾' },
  ], 100);
  assert.equal(covered.useLive, true);
  assert.deepEqual(covered.gaps, [{ start: 50, end: 70 }]);
  const skipped = liveCaptionPlan([{ start: 0, end: 10, text: '只有开头' }], 100);
  assert.equal(skipped.useLive, false);
  assert.equal(skipped.gaps.length, 0);
});

test('continuing a transcript redoes the last sentence and keeps the earlier ones', () => {
  const segments = [{ start: 0, end: 4, text: '第一句', clean: '第一句。' }, { start: 4, end: 9, text: '半句' }];
  const point = resumePoint(segments);
  assert.equal(point.from, 4);
  assert.deepEqual(point.kept, [segments[0]]);
  const merged = mergeResume(point.kept, [{ start: 4, end: 12, text: '第二句补全' }, { start: 12, end: 18, text: '第三句' }]);
  assert.deepEqual(merged.map(segment => segment.text), ['第一句', '第二句补全', '第三句']);
  assert.equal(merged[0].clean, '第一句。');
  assert.deepEqual(resumePoint([]), { kept: [], from: 0 });
});

test('an unfinished transcript stays marked until a complete one replaces it', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'beanpod-partial-'));
  try {
    await writeFile(path.join(root, 'library.json'), JSON.stringify([{ id: 7, transcript: '' }]));
    const library = new RecordingLibrary(root);
    let saved = await library.update(7, { transcript: '第一句', segments: [{ start: 0, end: 3, text: '第一句' }], speakers: [], transcriptPartial: true });
    assert.equal(saved.transcriptPartial, true);
    const state = JSON.stringify([saved.segments, saved.speakers]);
    saved = await library.update(7, { transcript: '第一句\n第二句', segments: [{ start: 0, end: 3, text: '第一句' }, { start: 3, end: 6, text: '第二句' }], speakers: [], transcriptPartial: true }, { checkSource: true, sourceTranscript: '第一句', sourceSpeakerState: state });
    assert.equal(saved.transcriptPartial, true);
    saved = await library.update(7, { transcript: '第一句\n第二句', segments: saved.segments, speakers: [], transcriptPartial: false });
    assert.equal('transcriptPartial' in saved, false);
    await library.update(7, { transcriptPartial: true });
    saved = await library.update(7, { transcript: '改过', segments: [{ start: 0, text: '改过' }] });
    assert.equal('transcriptPartial' in saved, false, 'a manual edit makes the text the user’s own');
  } finally { await rm(root, { recursive: true, force: true }); }
});
