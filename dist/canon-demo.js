import { createEffect } from './effects.js';

export const canonCues = [
  { time: 0, label: '清晰人声', description: '人声主奏、玻璃杯伴奏、木击节拍' },
  { time: 5, label: '人声收暗', description: '低通逐渐压低人声高频' },
  { time: 14, label: '人声回亮', description: '低通重新打开，玻璃杯开始送入混响' },
  { time: 18, label: '玻璃杯移向右侧', description: '声像移向右侧，延迟和混响从返回轨叠入' },
];

function makeCanonInsert(type, values) {
  const effect = createEffect(type);
  return { ...effect, values: { ...effect.values, ...values } };
}

function canonPoints(pairs) {
  return pairs.map(([time, value]) => ({ time, value }));
}

export function configureCanonDemo(channels, buses) {
  const voiceFilter = makeCanonInsert('filter', { cutoff: 11000, q: .72 });
  Object.assign(channels[0], {
    level: .92, output: 'group', effects: [voiceFilter],
    automation: { [`fx:${voiceFilter.id}:cutoff`]: canonPoints([[0, 11000], [5, 11000], [8, 320], [14, 320], [17, 11000]]) },
  });
  Object.assign(channels[1], {
    level: 1.2, pan: -.32, output: 'group', effects: [makeCanonInsert('eq', { low: 0, mid: 4, high: 3 })],
    automation: {
      pan: canonPoints([[0, -32], [18, -32], [23, 55], [28, 25]]),
      send: canonPoints([[0, 0], [14, 0], [18, 80], [24, 80], [28, 38]]),
    },
  });
  Object.assign(channels[2], {
    level: .76, pan: .18, output: 'master', effects: [makeCanonInsert('compressor', { threshold: -27, ratio: 2.6 })],
    automation: { level: canonPoints([[0, 68], [12, 68], [18, 94], [26, 94], [28, 70]]) },
  });
  buses.group.effects = [makeCanonInsert('compressor', { threshold: -18, ratio: 2.1 })];
  buses.aux.effects = [
    makeCanonInsert('delay', { milliseconds: 320, feedback: 37, mix: 62 }),
    makeCanonInsert('reverb', { seconds: 2.3, mix: 100 }),
  ];
  buses.master.effects = [makeCanonInsert('eq', { low: 0, mid: 0, high: 1 })];
  return `fx:${voiceFilter.id}:cutoff`;
}
