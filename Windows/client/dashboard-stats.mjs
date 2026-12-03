
const durationOf = item => Number.isFinite(item.duration) ? Math.max(0, item.duration) : 0;
const dateOf = item => Number.isFinite(item.date) ? Date.UTC(2001, 0, 1) + item.date * 1000 : 0;
export function dashboardStats(items, scenes, now = Date.now()) {
  const own = items.filter(item => item.source == null && item.origin !== '语音输入');
  const days = Array.from({ length: 14 }, (_, index) => {
    const date = new Date(now); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() - 13 + index);
    const end = new Date(date); end.setDate(end.getDate() + 1);
    return { date, seconds: own.filter(item => dateOf(item) >= +date && dateOf(item) < +end).reduce((sum, item) => sum + durationOf(item), 0) };
  });
  const topics = new Map();
  for (const item of items) {
    const tags = new Set((item.tags || []).map(tag => String(tag).replace(/^[#＃ \t\n]+|[#＃ \t\n]+$/g, '')).filter(Boolean));
    for (const tag of tags) topics.set(tag, (topics.get(tag) || 0) + 1);
  }
  return {
    count: own.length, seconds: own.reduce((sum, item) => sum + durationOf(item), 0),
    week: own.filter(item => dateOf(item) >= now - 7 * 86400000).length, days,
    scenes: Object.entries(scenes).map(([key, name]) => {
      const records = own.filter(item => item.scene === key);
      return { key, name, count: records.length, seconds: records.reduce((sum, item) => sum + durationOf(item), 0) };
    }).sort((a, b) => b.count - a.count),
    topics: [...topics].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0)).slice(0, 24),
    pending: own.filter(item => !item.summary).length,
  };
}
export function spokenDuration(seconds) {
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ''}` : minutes >= 1 ? `${minutes} 分钟` : `${Math.floor(seconds)} 秒`;
}
export function statsSummary(stats) {
  return `${stats.count} 条录音 · ${stats.seconds >= 3600 ? `${(stats.seconds / 3600).toFixed(1)} 小时` : `${Math.floor(stats.seconds / 60)} 分钟`} · 近 7 天 ${stats.week} 条`;
}
const icons = {
  meeting: '<circle cx="10" cy="6" r="2.5"/><circle cx="3" cy="7" r="2"/><circle cx="17" cy="7" r="2"/><path d="M5 17v-2a5 5 0 0 1 10 0v2ZM1 16v-2a3 3 0 0 1 3-3m15 5v-2a3 3 0 0 0-3-3"/>',
  interview: '<rect x="7" y="2" width="6" height="11" rx="3"/><path d="M4 9v1a6 6 0 0 0 12 0V9M10 16v3m-3 0h6"/>',
  sales: '<path d="M2 2v16h16M5 13l4-5 4 2 5-7m-4 0h4v4"/>',
  talk: '<path d="M2 3h12v9H7l-4 3v-3H2Zm13 4h3v10h-3l-3-3H9"/>',
  call: '<path d="m4 2 4 4-2 3a14 14 0 0 0 5 5l3-2 4 4-2 3C8 18 2 12 1 5Z"/>',
  media: '<rect x="2" y="4" width="16" height="12" rx="2"/><path d="m8 7 5 3-5 3Z"/>',
  conference: '<path d="m1 6 9-5 9 5ZM2 18h16M4 8v8m6-8v8m6-8v8"/>',
  lesson: '<path d="m1 7 9-5 9 5-9 5Zm4 3v5q5 5 10 0v-5m4-3v9"/>',
  memo: '<path d="M7 15v-2a6 6 0 1 1 6 0v2ZM7 18h6"/>',
  other: '<path d="M2 8v4m4-8v12m4-15v18m4-15v12m4-8v4"/>',
};
export function sceneSymbol(scene) {
  const path = Object.hasOwn(icons, scene) ? icons[scene] : icons.other;
  return `<svg class="app-symbol scene-symbol" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}
const node = (tag, text, className) => { const element = document.createElement(tag); if (text != null) element.textContent = text; if (className) element.className = className; return element; };
function chart(days) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 420 165'); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', days.map(day => `${day.date.getMonth() + 1}月${day.date.getDate()}日 ${Math.round(day.seconds / 6) / 10} 分钟`).join('，'));
  const add = (tag, attributes, text) => { const element = document.createElementNS(ns, tag); for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value); if (text != null) element.textContent = text; svg.append(element); };
  const maximum = Math.max(1, ...days.map(day => day.seconds / 60));
  const magnitude = 10 ** Math.floor(Math.log10(maximum));
  const step = [0.2, 0.5, 1, 2, 5].map(value => value * magnitude).find(value => value * 3 >= maximum);
  const ticks = Math.ceil(maximum / step);
  const ceiling = step * ticks;
  for (let index = 0; index <= ticks; index++) {
    const y = 136 - index * 124 / ticks;
    add('line', { x1: 5, x2: 366, y1: y, y2: y, class: 'stats-grid-line' });
    const minutes = index * step;
    add('text', { x: 374, y: y + 4, class: 'stats-axis' }, `${Number(minutes.toFixed(1))} 分`);
  }
  days.forEach((day, index) => {
    const x = 7 + index * 25.5;
    const height = day.seconds / 60 / ceiling * 124;
    add('rect', { x, y: 136 - height, width: 18, height, rx: 3, class: 'stats-bar', 'data-seconds': day.seconds });
    if (index % 2 === 0) {
      add('line', { x1: x + 9, x2: x + 9, y1: 12, y2: 136, class: 'stats-grid-line' });
      add('text', { x: x + 9, y: 156, 'text-anchor': 'middle', class: 'stats-axis' }, `${day.date.getDate()}日`);
    }
  });
  return svg;
}
export function renderDashboardStats(stats, { $, onScene }) {
  const trend = $('overview-trend'), distribution = $('overview-scenes'), topics = $('overview-topics');
  trend.replaceChildren(stats.count ? chart(stats.days) : node('p', '有了录音之后，这里会显示每天录了多久。', 'stats-empty'));
  distribution.replaceChildren();
  const scenes = stats.scenes.filter(scene => scene.count);
  for (const scene of scenes) {
    const row = node('button', null, 'stats-scene'); row.type = 'button'; row.dataset.scene = scene.key;
    const icon = node('span', null, 'stats-scene-icon'); icon.innerHTML = sceneSymbol(scene.key);
    const track = node('span', null, 'stats-scene-track'), fill = node('span', null, 'stats-scene-fill');
    fill.style.width = `${100 * scene.count / scenes[0].count}%`; track.append(fill);
    row.append(icon, node('span', scene.name, 'stats-scene-name'), track, node('span', `${scene.count} 条 · ${spokenDuration(scene.seconds)}`, 'stats-scene-count'));
    row.onclick = () => onScene(scene.key); distribution.append(row);
  }
  if (!scenes.length) distribution.append(node('p', '录音整理之后会自动归类到会议、访谈、销售等场景。', 'stats-empty'));
  topics.replaceChildren(...stats.topics.map(item => node('span', `${item.tag}  ${item.count}`, 'stats-topic')));
  topics.closest('section').hidden = !stats.topics.length;
}
