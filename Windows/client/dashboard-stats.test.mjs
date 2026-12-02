import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardStats, spokenDuration, statsSummary } from './dashboard-stats.mjs';
const scenes = { meeting: '会议', interview: '访谈', call: '电话' };
const now = new Date(2026, 11, 2, 12).getTime();
const date = value => (value - Date.UTC(2001, 0, 1)) / 1000;
test('native statistics distinguish own recordings and full-library normalized topics', () => {
 const items = [
  { duration: 60, date: date(now), scene: 'call', tags: [' #会议 ', '＃会议', 'C#'] },
  { duration: 3600, date: date(now - 86400000), scene: 'call', tags: ['会议'] },
  { duration: 20, date: date(now - 20 * 86400000), scene: 'meeting', tags: ['b'] },
  { duration: 999, source: 'https://example.com', scene: 'meeting', tags: ['素材'] },
  { duration: 999, origin: '语音输入', scene: 'meeting', tags: ['口述'] },
 ];
 const stats = dashboardStats(items, scenes, now);
 assert.equal(stats.count, 3); assert.equal(stats.seconds, 3680); assert.equal(stats.week, 2);
 assert.equal(stats.days.length, 14); assert.equal(stats.days.at(-1).seconds, 60);
 assert.deepEqual(stats.scenes[0], { key: 'call', name: '电话', count: 2, seconds: 3660 });
 assert.equal(stats.topics.find(item => item.tag === '会议').count, 2);
 assert.ok(stats.topics.some(item => item.tag === '素材') && stats.topics.some(item => item.tag === '口述'));
 assert.equal(statsSummary(stats), '3 条录音 · 1.0 小时 · 近 7 天 2 条');
});
test('topics cap and tie order match native while day boundaries use local dates', () => {
 const midnight = new Date(2026, 11, 2).getTime();
 const stats = dashboardStats([{ date: date(midnight - 1), duration: 59, tags: Array.from({length: 30}, (_, i) => `tag${String(i).padStart(2, '0')}`) }, {date: date(midnight), duration: 1}], scenes, now);
 assert.equal(stats.days.at(-2).seconds, 59); assert.equal(stats.days.at(-1).seconds, 1);
 assert.equal(stats.topics.length, 24); assert.equal(stats.topics[0].tag, 'tag00'); assert.equal(stats.topics.at(-1).tag, 'tag23');
 assert.equal(dashboardStats([], scenes, now).count, 0);
});
test('duration copy matches seconds minutes and fractional summary hours', () => {
 assert.equal(spokenDuration(59.9), '59 秒'); assert.equal(spokenDuration(60), '1 分钟');
 assert.equal(spokenDuration(3600), '1 小时'); assert.equal(spokenDuration(3660), '1 小时 1 分');
 assert.equal(statsSummary({count: 1, seconds: 720, week: 1}), '1 条录音 · 12 分钟 · 近 7 天 1 条');
});
