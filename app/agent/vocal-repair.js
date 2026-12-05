import { MAX_PROJECT_SECONDS, MAX_TRACK_COUNT } from '../project-limits.js';

export const vocalWorkflowLimit = 48;
export const vocalPresets = {
  light: { label: '轻修', maxGap: .145, blendMs: 42, carry: .53, warmth: .15 },
  smooth: { label: '连贯', maxGap: .260, blendMs: 79, carry: .76, warmth: .30 },
};

const vocalNumber = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const vocalNoteId = value => typeof value === 'string' && value.length > 0 && value.length <= 64;

export function validVocalRepair(step) {
  if (!step || !Number.isInteger(step.track) || !vocalNumber(step.track, 0, MAX_TRACK_COUNT - 1)) return false;
  if (step.kind === 'range') return Object.hasOwn(vocalPresets, step.preset)
    && vocalNumber(step.start, 0, MAX_PROJECT_SECONDS) && vocalNumber(step.end, step.start + .09, MAX_PROJECT_SECONDS)
    && step.end - step.start <= 30.01;
  return step.kind === 'pair' && vocalNoteId(step.first) && vocalNoteId(step.second) && step.first !== step.second
    && vocalNumber(step.blendMs, 15, 120) && vocalNumber(step.carry, .20, .88);
}

export function canTuneVocal(sample) {
  return sample && Number.isFinite(sample.root) && sample.buffer.duration >= .105;
}

export function isVocalPair(first, second) {
  if (!first || !second || first.id === second.id || !vocalNoteId(first.id) || !vocalNoteId(second.id)) return false;
  const gap = second.time - first.time - first.duration;
  return second.time - first.time >= .035 && gap >= -.045 && gap <= .46;
}

// The workflow decorates rendered notes. It leaves MIDI pitch, onset and duration intact.
export function applyVocalRepairs(midi, score, steps, speed) {
  if (!steps.length) return midi;
  const ranges = new Map();
  const pairs = new Map();
  for (const step of steps) {
    const byTrack = step.kind === 'range' ? ranges : pairs;
    if (!byTrack.has(step.track)) byTrack.set(step.track, []);
    byTrack.get(step.track).push(step);
  }
  const notesByTrack = new Map();
  for (const note of midi.notes) {
    const track = note.sample.trackId;
    if ((!ranges.has(track) && !pairs.has(track)) || note.role === 'drums' || !canTuneVocal(note.sample)) continue;
    if (!notesByTrack.has(track)) notesByTrack.set(track, []);
    notesByTrack.get(track).push(note);
  }
  const settings = new Map();
  for (const [track, notes] of notesByTrack) {
    notes.sort((a, b) => a.time - b.time || a.pitch - b.pitch);
    const noteRanges = notes.map(note => {
      const at = score.start + (note.time - (note.sample.offset ?? 0) / 1000) * speed;
      return ranges.get(track)?.findLast(step => at >= step.start - .008 && at < step.end);
    });
    const manual = new Map((pairs.get(track) ?? []).map(step => [`${step.first}|${step.second}`, step]));
    for (const [index, note] of notes.entries()) {
      const previous = notes[index - 1];
      const currentRange = noteRanges[index];
      const profile = currentRange ? vocalPresets[currentRange.preset] : null;
      if (profile) settings.set(note, { warmth: profile.warmth });
      if (!isVocalPair(previous, note)) continue;
      const pair = manual.get(`${previous.id}|${note.id}`);
      const gap = note.time - previous.time - previous.duration;
      const blend = pair ?? (profile && currentRange === noteRanges[index - 1] && gap <= profile.maxGap ? profile : null);
      if (!blend) continue;
      const first = settings.get(previous) ?? {};
      const second = settings.get(note) ?? {};
      settings.set(previous, { ...first, follow: note.id });
      settings.set(note, { ...second, linkFrom: previous.id, blendMs: blend.blendMs, carry: blend.carry });
    }
  }
  return { ...midi, notes: midi.notes.map(note => {
    const vocal = settings.get(note);
    return vocal ? { ...note, vocal, tone: Math.max(-1, (note.tone ?? 0) - (vocal.warmth ?? 0)) } : note;
  }) };
}
