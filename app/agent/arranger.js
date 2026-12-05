import { MAX_PROJECT_SECONDS, MAX_TRACK_COUNT } from '../project-limits.js';
import { arrangerModelFields, explicitArrangerRange } from './arranger-model.js';

export const arrangerRoles = { lead: '主旋律', backing: '伴奏', drums: '打击', auto: '自动' };
export const arrangerEditLimit = 32;
const namesForRole = {
  lead: /主旋律|旋律|人声|哼唱|口哨|主奏|人声轨/,
  backing: /伴奏|和声|低音|贝斯/,
  drums: /打击|鼓|节奏轨/,
};
const instrumentAlias = /钢琴|贝斯|小提琴|大提琴|吉他|弦乐|人声|哼唱|玻璃杯|木击|卡林巴|长号/;

export function suggestArrangement(takes, score) {
  const ranked = takes.flatMap((take, track) => take && !take.arrangerLayer ? [{ ...take, track }] : []);
  const pitched = ranked.filter(take => take.role !== 'drums' && Number.isFinite(take.root));
  const steady = take => Math.min(1, take.buffer.duration / .65) - Math.abs(take.root - 64) / 70;
  const lead = [...pitched].sort((a, b) => steady(b) - steady(a))[0] ?? ranked[0];
  const pitchedParts = score.parts?.flatMap((part, index) => part.channel === 9 ? [] : [index]) ?? [];
  const percussion = score.parts?.findIndex(part => part.channel === 9) ?? -1;
  let harmony = 1;
  return ranked.map(take => {
    const duration = take.buffer.duration;
    const tone = take.role !== 'drums' && Number.isFinite(take.root);
    const role = (take.role === 'drums' || (!tone && (pitched.length || take !== lead))) ? 'drums' : take === lead ? 'lead' : 'backing';
    const part = role === 'drums' ? percussion : role === 'lead' ? pitchedParts[0]
      : pitchedParts[harmony++ % pitchedParts.length];
    return {
      track: take.track, role, part: part >= 0 ? part : null, rhythm: role === 'drums' && !!score.parts && percussion < 0,
      reason: tone ? (take === lead ? '音高稳定，适合主奏' : '有清晰音高，适合伴奏')
        : duration < .24 ? '起音短，适合敲击' : '音高不稳定，适合节奏',
    };
  });
}

export function parseArrangementRequest(text, takes, start, end) {
  const instruction = text.normalize('NFKC').trim();
  const range = explicitArrangerRange(instruction, start, end);
  const explicitRange = range.start !== start || range.end !== end || /\d\s*(?:秒)?\s*(?:到|至|–|—|~|-)\s*\d/.test(instruction);
  const changes = [];
  let addStrings = false;
  for (const clause of instruction.split(/[，,。；;、\n]|然后|同时/).map(value => value.trim()).filter(Boolean)) {
    if (/(?:保留|锁定|保持|照)(?:原谱|原曲|原调|原音高|原节奏|音高|节奏)|(?:音高|节奏).{0,8}(?:按原曲|不变|照原谱)/.test(clause)
      && !/轻|柔|自然|连|顺|律动|力度|强|响|加入|加点/.test(clause)) continue;
    if (/不要加|别加|去掉|删除|快一点|慢一点|移调|升调|降调|半音/.test(clause)) {
      throw new Error('这条指令目前无法执行。可以调整所选轨道的音量、换音和律动，或加一层弦乐。');
    }
    if (/(?:加(?:入|点|一点|上)?|铺(?:一点|一层|上)?).{0,5}弦乐/.test(clause)) {
      addStrings = true;
      continue;
    }
    const numbered = /(?:第\s*)?(\d|[一二三四五六])\s*(?:号)?轨|轨(?:道)?\s*(\d)/.exec(clause);
    const matching = takes.flatMap((take, track) => take && take.name.length >= 2 && clause.includes(take.name) ? [track] : []);
    const alias = matching.length ? matching : takes.flatMap((take, track) => {
      const name = take && instrumentAlias.exec(take.name)?.[0];
      return name && clause.includes(name) ? [track] : [];
    });
    const role = Object.keys(namesForRole).find(key => namesForRole[key].test(clause)) ?? null;
    const number = numbered?.[1] ?? numbered?.[2];
    const track = number ? (/[一二三四五六]/.test(number) ? '一二三四五六'.indexOf(number) : Number(number) - 1) : null;
    if (track !== null && !takes[track]) throw new Error(`第 ${track + 1} 轨还没有声音素材。`);
    if (track === null && !alias.length && !role && instrumentAlias.test(clause)) {
      throw new Error('当前工程里没有这件乐器。可以写轨道编号，或先从素材库加入它。');
    }
    const gain = /轻(?:一点|一些)?|弱(?:一点|一些)?|降低.{0,3}音量|音量.{0,3}降|小(?:声|一点)|淡一点|收一点|压低|后退/.test(clause) ? .64
      : /响一点|大声|强一点|抬高|提高|更响|突出|往前|推前/.test(clause) ? 1.40 : 1;
    const smooth = /接顺|衔接|连贯|连奏|顺一点|顺一些|柔和|柔一点|断断续续|自然一点/.test(clause);
    const groove = /律动|重拍|轻重|层次|强弱/.test(clause);
    if (gain === 1 && !smooth && !groove) {
      if (/^(?:\d|从\d)/.test(clause) && explicitRange) continue;
      throw new Error('这句话里还有无法执行的要求。可试「主旋律接顺一点」「第 2 轨轻一点」「整体更有律动」「加点弦乐」。');
    }
    changes.push({ tracks: track !== null ? [track] : alias, role: track !== null || alias.length ? null : role, gain, smooth, groove });
  }
  if (!changes.length && !addStrings) throw new Error('请写下要调整的内容，例如「伴奏轻一点」。');
  if (changes.length > 8) throw new Error('一次最多处理 8 项改动。');
  return { ...range, changes, addLayer: addStrings ? 'strings' : null };
}

const withinArrangerBounds = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const validArrangerWindow = item => (item.from === undefined || withinArrangerBounds(item.from, 0, 1))
  && (item.to === undefined || withinArrangerBounds(item.to, 0, 1))
  && (item.to ?? 1) > (item.from ?? 0);

export function validArrangementEdit(edit) {
  return edit && Number.isFinite(edit.start) && Number.isFinite(edit.end)
    && edit.start >= 0 && edit.end > edit.start && edit.end <= MAX_PROJECT_SECONDS
    && Array.isArray(edit.changes) && edit.changes.length <= 8
    && edit.changes.every(change => change && Array.isArray(change.tracks) && change.tracks.length <= MAX_TRACK_COUNT
      && change.tracks.every(track => Number.isInteger(track) && track >= 0 && track < MAX_TRACK_COUNT)
      && (change.role === null || ['lead', 'backing', 'drums'].includes(change.role))
      && withinArrangerBounds(change.gain, 0, 1.65) && typeof change.smooth === 'boolean' && typeof change.groove === 'boolean'
      && validArrangerWindow(change)
      && Object.entries(arrangerModelFields).every(([field, [min, max]]) =>
        change[field] === undefined || withinArrangerBounds(change[field], min, max)))
    && (edit.layer === null || (Number.isInteger(edit.layer) && edit.layer >= 0 && edit.layer < MAX_TRACK_COUNT))
    && (edit.layerShape === undefined || edit.layerShape && validArrangerWindow(edit.layerShape)
      && withinArrangerBounds(edit.layerShape.gain, .10, .85));
}

function meetsArrangementTarget(note, change) {
  return change.tracks.length ? change.tracks.includes(note.sample.trackId) : !change.role || note.role === change.role;
}

export function editArrangement(midi, score, edits, takes, speed) {
  if (!edits.length) return midi;
  let notes = midi.notes;
  for (const edit of edits) {
    const origin = (edit.start - score.start) / speed;
    const span = (edit.end - edit.start) / speed;
    const start = Math.max(0, origin);
    const end = Math.min(midi.duration, origin + span);
    if (end <= start) continue;
    const nextNote = new Map();
    const nextStart = new Map();
    for (const note of [...notes].sort((a, b) => b.time - a.time)) {
      const track = note.sample.trackId;
      const last = nextStart.get(track);
      if (last && last.current - note.time < .012) nextNote.set(note, last.next);
      else {
        nextNote.set(note, last?.current);
        nextStart.set(track, { current: note.time, next: last?.current });
      }
    }
    const beat = 60 / midi.bpm;
    notes = notes.map(note => {
      if (note.time < start - .008 || note.time >= end) return note;
      let { gain, duration, softAttack, attackTime, tone = 0, pan = 0 } = note;
      for (const change of edit.changes) {
        if (!meetsArrangementTarget(note, change)) continue;
        const left = origin + span * (change.from ?? 0);
        const right = Math.min(end, origin + span * (change.to ?? 1));
        const tolerance = change.from === undefined ? .008 : 0;
        if (note.time < left - tolerance || note.time >= right) continue;
        const progress = Math.max(0, (note.time - left) / (right - left));
        gain *= change.gain + ((change.gainEnd ?? change.gain) - change.gain) * progress;
        const accentWeight = change.accent ?? (change.groove ? 1 : 0);
        if (accentWeight) {
          const accent = Math.cos(Math.PI * note.time / beat);
          gain *= 1 + accent * accentWeight * (note.role === 'drums' ? .34 : .20);
        }
        if (change.gate < 1) duration = Math.min(duration, Math.max(.012, duration * change.gate));
        const connect = change.legato ?? (change.smooth ? 1 : 0);
        if (connect && note.role !== 'drums') {
          const next = nextNote.get(note);
          if (next != null) {
            const gap = next - note.time - duration;
            if (gap > .014 && gap <= .24 && next < right) duration += (gap - .009) * connect;
          }
          if (change.smooth) softAttack = true;
          if (change.legato) attackTime = Math.max(attackTime ?? 0, .016 + .068 * connect);
        }
        tone = Math.max(-1, Math.min(1, tone + (change.tone ?? 0)));
        pan = Math.max(-.8, Math.min(.8, pan + (change.pan ?? 0)));
      }
      return gain !== note.gain || duration !== note.duration || softAttack !== note.softAttack || attackTime !== note.attackTime
        || tone !== (note.tone ?? 0) || pan !== (note.pan ?? 0)
        ? { ...note, gain: Math.min(2.2, gain), duration, softAttack, attackTime, tone, pan } : note;
    });
    const instrument = takes.find(take => take.trackId === edit.layer && take.arrangerLayer);
    if (!instrument) continue;
    const layerStart = Math.max(start, origin + (edit.layerShape?.from ?? 0) * span);
    const layerEnd = Math.min(end, origin + (edit.layerShape?.to ?? 1) * span);
    const bars = new Map();
    for (const note of notes) {
      if (note.time < layerStart || note.time >= layerEnd || note.role !== 'backing' || note.sample.arrangerLayer) continue;
      const beatIndex = Math.floor((note.time - layerStart) / beat);
      if (!bars.has(beatIndex) || note.pitch < bars.get(beatIndex).pitch) bars.set(beatIndex, note);
    }
    if (!bars.size) {
      for (const note of notes) {
        if (note.time < layerStart || note.time >= layerEnd || note.role !== 'lead') continue;
        const beatIndex = Math.floor((note.time - layerStart) / (beat * 2));
        if (!bars.has(beatIndex)) bars.set(beatIndex, note);
      }
    }
    const existing = notes.filter(note => note.sample.trackId === edit.layer);
    const layer = [...bars.values()].flatMap(note => {
      if (existing.some(prior => Math.abs(prior.time - note.time) < beat * .48)) return [];
      return [{ ...note, sample: instrument, role: 'backing', pitch: note.pitch > 76 ? note.pitch - 12 : note.pitch,
        duration: Math.min(layerEnd - note.time, Math.max(note.duration, beat * .65), beat * 1.65),
        gain: edit.layerShape?.gain ?? .41, velocity: .64, softAttack: true }];
    });
    notes = [...notes, ...layer].sort((a, b) => a.time - b.time);
  }
  return { ...midi, notes };
}

export function measureComparisonLevel(buffer, duration) {
  const end = Math.min(buffer.length, Math.floor(duration * buffer.sampleRate));
  const stride = 4;
  const block = Math.round(buffer.sampleRate * .12);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  let peak = 0;
  for (const channel of channels) for (let i = 0; i < channel.length; i++) peak = Math.max(peak, Math.abs(channel[i]));
  const energies = [];
  for (let from = 0; from < end; from += block) {
    const to = Math.min(end, from + block);
    let power = 0;
    for (const channel of channels) for (let i = from; i < to; i += stride) power += channel[i] ** 2;
    energies.push(power / (channels.length * Math.ceil((to - from) / stride)));
  }
  const gate = Math.max(1e-8, Math.max(...energies) * .006);
  const audible = energies.filter(value => value >= gate);
  const rms = Math.sqrt(audible.reduce((sum, value) => sum + value, 0) / Math.max(1, audible.length));
  return { rms, peak };
}

export function compareGains(buffers, duration, match = true) {
  const levels = buffers.map(buffer => measureComparisonLevel(buffer, duration));
  if (!match) return levels.map(() => Math.min(1, .86 / Math.max(...levels.map(level => level.peak), .01)));
  const target = Math.min(.14, ...levels.map(({ rms, peak }) => peak ? .86 * rms / peak : Infinity));
  return levels.map(({ rms }) => rms > 1e-6 ? target / rms : 1);
}
