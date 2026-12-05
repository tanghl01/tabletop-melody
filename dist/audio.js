import { sCurveCurve } from './vendor/waveform-fades.js';
import { connectEffects } from './effects.js';
import { createStudioGraph, studioEffectTail } from './mix-engine.js';
import { DEFAULT_TRACK_COUNT, MAX_PROJECT_SECONDS } from './project-limits.js';

const MAX_SAMPLE_SECONDS = 6;
const MAX_NOTES = 5000;
const renderRate = duration => duration > 90 ? 32000 : 44100;

export function noteName(midi) {
  const value = Math.round(midi);
  return `${['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][(value + 120) % 12]}${Math.floor(value / 12) - 1}`;
}

function estimatePitch(data, rate) {
  const stride = Math.max(1, Math.floor(rate / 11000));
  const effectiveRate = rate / stride;
  const minLag = Math.floor(effectiveRate / 1150);
  const maxLag = Math.ceil(effectiveRate / 65);
  const frameLength = Math.round(effectiveRate * .032);
  const estimates = [];
  for (const delay of [.018, .05, .091, .144, .205, .285, .386, .55]) {
    const start = Math.floor(delay * rate);
    if (start + (frameLength + maxLag) * stride >= data.length) break;
    const frame = new Float32Array(frameLength + maxLag);
    let mean = 0;
    for (let i = 0; i < frame.length; i++) {
      for (let j = 0; j < stride; j++) frame[i] += data[start + i * stride + j] / stride;
      mean += frame[i] / frame.length;
    }
    let energy = 0;
    for (let i = 0; i < frame.length; i++) {
      frame[i] -= mean;
      energy += frame[i] ** 2;
    }
    if (energy / frame.length < .00022) continue;
    const curve = new Float32Array(maxLag + 1);
    let sum = 0;
    curve[0] = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      let difference = 0;
      for (let i = 0; i < frameLength; i++) difference += (frame[i] - frame[i + lag]) ** 2;
      sum += difference;
      curve[lag] = sum ? difference * lag / sum : 1;
    }
    let lag = minLag;
    while (lag < maxLag && curve[lag] > .17) lag++;
    if (lag === maxLag) continue;
    while (lag + 1 < maxLag && curve[lag + 1] < curve[lag]) lag++;
    const a = curve[lag - 1], b = curve[lag], c = curve[lag + 1];
    const offset = a + c !== 2 * b ? .5 * (a - c) / (a - 2 * b + c) : 0;
    estimates.push(69 + 12 * Math.log2(effectiveRate / (lag + offset) / 440));
  }
  if (estimates.length < 2) return null;
  const matched = estimates.map(value => estimates.filter(candidate => Math.abs(candidate - value) < .75))
    .sort((a, b) => b.length - a.length)[0];
  if (matched.length < 2 || matched.length < estimates.length * .5) return null;
  return matched.reduce((total, value) => total + value, 0) / matched.length;
}

function findSampleStart(source) {
  if (source.duration <= MAX_SAMPLE_SECONDS) return 0;
  const rate = source.sampleRate;
  const block = Math.ceil(rate * .08);
  const data = Array.from({ length: source.numberOfChannels }, (_, index) => source.getChannelData(index));
  const stride = Math.max(1, Math.floor(rate / 1800));
  const end = Math.min(source.length, 120 * rate);
  const levels = [];
  for (let start = 0; start < end; start += block) {
    const stop = Math.min(start + block, end);
    let sum = 0;
    for (const channel of data) for (let i = start; i < stop; i += stride) sum += channel[i] ** 2;
    levels.push(Math.sqrt(sum / (data.length * Math.ceil((stop - start) / stride))));
  }
  const max = Math.max(...levels);
  const onset = levels.findIndex(level => level >= Math.max(.0035, max * .25));
  return Math.max(0, onset - 2) * block;
}

export function prepareSample(context, source, label, { findTake = false } = {}) {
  const rate = source.sampleRate;
  const frame = Math.ceil(rate * .0075);
  const origin = findTake ? findSampleStart(source) : 0;
  const limit = Math.min(source.length - origin, Math.ceil(rate * MAX_SAMPLE_SECONDS));
  const data = new Float32Array(limit);
  for (let c = 0; c < source.numberOfChannels; c++) {
    const channel = source.getChannelData(c);
    for (let i = 0; i < limit; i++) data[i] += channel[origin + i] / source.numberOfChannels;
  }
  let loudest = 0;
  const levels = [];
  for (let start = 0; start < limit; start += frame) {
    let power = 0;
    for (let i = start; i < Math.min(limit, start + frame); i++) power += data[i] ** 2;
    const level = Math.sqrt(power / Math.min(frame, limit - start));
    loudest = Math.max(loudest, level);
    levels.push(level);
  }
  if (loudest < .0035) throw new Error('声音太轻或接近静音，请靠近麦克风重录。');
  const threshold = Math.max(.0025, loudest * .045);
  const first = Math.max(0, (levels.findIndex(level => level >= threshold) - 1) * frame);
  const last = Math.min(limit, (levels.findLastIndex(level => level >= threshold) + 4) * frame, first + rate * 4);
  const trimmed = data.slice(first, last);
  if (trimmed.length < rate * .014) throw new Error('声音太短，请再录一次。');
  const average = trimmed.reduce((sum, value) => sum + value, 0) / trimmed.length;
  let peak = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const envelope = Math.min(1, i / (rate * .0015), (trimmed.length - i - 1) / (rate * .012));
    trimmed[i] = (trimmed[i] - average) * envelope;
    peak = Math.max(peak, Math.abs(trimmed[i]));
  }
  if (peak < .004) throw new Error('声音太轻，请再录一次。');
  for (let i = 0; i < trimmed.length; i++) trimmed[i] *= .76 / peak;
  const buffer = context.createBuffer(1, trimmed.length, rate);
  buffer.copyToChannel(trimmed, 0);
  return { name: label, buffer, root: estimatePitch(trimmed, rate), ...(findTake ? { origin: (origin + first) / rate } : {}) };
}

export function readMidi(data) {
  const Parser = globalThis.Midi ?? globalThis.MidiParser?.Midi;
  if (!Parser) throw new Error('乐谱解析器加载失败，请重新打开页面。');
  try { return new Parser(new Uint8Array(data)); }
  catch { throw new Error('无法读取这个 MIDI，请选择有效的 .mid 或 .midi 文件。'); }
}

export function parseScore(data, clip = {}) {
  const midi = data.tracks ? data : readMidi(data);
  const start = Math.max(0, clip.start ?? 0);
  const end = Math.min(midi.duration, start + Math.min(clip.seconds ?? MAX_PROJECT_SECONDS, MAX_PROJECT_SECONDS));
  const instrumentTracks = midi.tracks.filter(track => !track.instrument.percussion && track.notes.length);
  const leadTrack = clip.lead ?? midi.tracks.findIndex(track => /vocal|melody|voice|main melody/i.test(track.name));
  const notes = midi.tracks.flatMap((track, index) => (!clip.separateParts && track.instrument.percussion) || clip.omit?.includes(index) ? [] : track.notes
    .flatMap((note, position) => {
      const onset = Math.max(start, note.time);
      const length = Math.min(note.time + note.duration, end) - onset;
      if (!Number.isFinite(length) || length <= 0 || note.midi < 0 || note.midi > 127 || note.velocity <= 0) return [];
      return { id: `${index}:${position}`, pitch: note.midi, time: onset - start, duration: length,
        velocity: note.velocity, track: index, drum: track.instrument.percussion,
        backing: instrumentTracks.length > 1 && leadTrack >= 0 && index !== leadTrack, lead: index === leadTrack };
    }))
    .sort((a, b) => a.time - b.time || b.pitch - a.pitch);
  if (!notes.length) throw new Error('这个片段没有可演奏的音符，请换一首曲子。');
  if (notes.length > MAX_NOTES) throw new Error('音符太密，请导入不超过 5,000 个音符的片段。');
  const duration = end - start;
  if (clip.accompany === 'canon') addCanonBacking(notes, duration, start);
  return { notes, duration, start, sourceDuration: midi.duration, profile: clip.profile ?? 'pop', warmVoice: clip.warmVoice,
    parts: clip.separateParts ? midi.tracks.map(track => ({ name: track.name, program: track.instrument.number, channel: track.channel })) : undefined,
    partGains: clip.partGains,
    key: clip.separateParts ? midi.header.keySignatures.findLast(item => item.ticks <= midi.header.secondsToTicks(start)) : undefined,
    meter: clip.separateParts ? midi.header.timeSignatures.findLast(item => item.ticks <= midi.header.secondsToTicks(start))?.timeSignature : undefined,
    bpm: midi.header.tempos.findLast(tempo => tempo.time <= start)?.bpm ?? 100, truncated: !clip.seconds && midi.duration > MAX_PROJECT_SECONDS };
}

function addCanonBacking(notes, duration, start) {
  const chords = [[50, 54, 57], [45, 52, 57], [47, 54, 59], [42, 49, 57], [43, 50, 55], [50, 54, 57], [43, 50, 55], [45, 52, 55]];
  for (let position = Math.floor(start / 2) * 2; position < start + duration; position += 2) {
    const chord = chords[(position / 2) % chords.length];
    for (const [index, delay] of [0, .5, 1, 1.5].entries()) {
      const time = position + delay - start;
      if (time >= duration) break;
      const length = Math.min(index ? .57 : 1.25, duration - time) + Math.min(time, 0);
      if (length <= 0) continue;
      notes.push({ id: `canon:${position}:${index}`, pitch: chord[index % 3], time: Math.max(0, time), duration: length, velocity: index ? .33 : .43, track: 1, backing: true });
    }
  }
  notes.sort((a, b) => a.time - b.time || Number(Boolean(a.backing)) - Number(Boolean(b.backing)) || b.pitch - a.pitch);
}

export function arrangeScore(score, samples, { mode = 'band', speed = 1, feel = true, transpose = 0, allowEmpty = false, soloActive = samples.some(sample => sample.solo && !sample.mute) } = {}) {
  if (!samples.length) throw new Error('先加入一条声音素材。');
  const audible = sample => !sample.mute && (!soloActive || sample.solo) && sample.level > 0;
  const melody = samples.find(sample => sample.role === 'lead')
    ?? samples.find(sample => sample.role === 'auto' && sample.root !== null)
    ?? samples.find(sample => sample.root !== null) ?? samples[0];
  const leadTracks = samples.filter(sample => sample.role === 'lead');
  if (!leadTracks.length) leadTracks.push(melody);
  const harmonyTracks = samples.filter(sample => sample.role === 'backing');
  if (!harmonyTracks.length) {
    const pitched = samples.find(sample => !leadTracks.includes(sample) && sample.role === 'auto' && sample.root !== null);
    harmonyTracks.push(pitched ?? melody);
  }
  const drumTracks = samples.filter(sample => sample.role === 'drums');
  if (!drumTracks.length) {
    const percussion = samples.find(sample => !leadTracks.includes(sample) && !harmonyTracks.includes(sample) && sample.role === 'auto');
    if (percussion) drumTracks.push(percussion);
  }
  if (!score.parts) {
    for (const sample of samples) {
      if (sample.trackId < DEFAULT_TRACK_COUNT || sample.role !== 'auto'
        || leadTracks.includes(sample) || harmonyTracks.includes(sample) || drumTracks.includes(sample)) continue;
      (sample.root === null ? drumTracks : harmonyTracks).push(sample);
    }
  }
  const primary = samples.find(sample => sample.solo && audible(sample)) ?? melody;
  const profile = {
    calm: { harmony: .62, drums: .21, firstDrum: 4, subdivisions: false },
    ballad: { harmony: .68, drums: .15, firstDrum: 24, outro: 16, subdivisions: false },
    storm: { harmony: .56, drums: .27, firstDrum: 4, subdivisions: false },
    pop: { harmony: .51, drums: .25, firstDrum: 4, subdivisions: false },
    cinematic: { harmony: .59, drums: .34, firstDrum: 4, subdivisions: false },
    rock: { harmony: .61, drums: .36, firstDrum: 0, subdivisions: true },
  }[score.profile] ?? { harmony: .55, drums: .25, firstDrum: 4, subdivisions: false };
  const pulse = 60 / Math.min(170, Math.max(55, score.bpm));
  const routes = score.parts?.map(() => []);
  const percussion = score.parts?.findIndex(part => part.channel === 9) ?? -1;
  if (routes) {
    const pitched = score.parts.flatMap((part, index) => part.channel === 9 ? [] : [index]);
    const automatic = samples.filter(sample => !Number.isInteger(sample.sourcePart) && (!sample.arrangerRhythm || percussion >= 0));
    for (const sample of samples) {
      if (sample.arrangerRhythm && percussion < 0) continue;
      const part = score.parts[sample.sourcePart] ? sample.sourcePart
        : sample.role === 'drums' && percussion >= 0 ? percussion
          : score.parts[sample.trackId] ? sample.trackId
            : pitched[sample.trackId % pitched.length] ?? 0;
      routes[part].push(sample);
    }
    for (const [index, part] of routes.entries()) {
      if (part.length) continue;
      const fallback = automatic.filter(sample => index === percussion ? sample.role === 'drums' : sample.role !== 'drums');
      if (fallback.length) part.push(fallback[index % fallback.length]);
    }
  }
  const windows = new Map();
  const notes = score.notes.flatMap((note, index) => {
    const heading = Math.round(note.time * 42);
    const isLead = score.parts ? !note.track : !note.backing && !windows.has(heading);
    if (isLead) windows.set(heading, true);
    const role = note.drum ? 'drums' : isLead ? 'lead' : 'backing';
    const part = note.track ?? 0;
    const tracks = mode === 'solo' ? [primary] : routes
      ? routes[part]
      : isLead ? leadTracks : harmonyTracks;
    const accent = Math.cos(note.time * Math.PI / (pulse * 2));
    const build = Math.min(1, note.time / Math.max(8, score.duration * .67));
    const movement = feel ? .92 + .13 * build + .07 * accent + .05 * Math.sin(index * 2.399) : 1;
    const delay = feel && !isLead ? Math.sin(index * 1.77) * .009 : 0;
    const balance = score.partGains?.[part] ?? (role === 'drums' ? .69 : isLead ? 1 : score.parts ? .88 : profile.harmony);
    return tracks.map(sample => ({ ...note, time: Math.max(0, (note.time + delay) / speed), duration: note.duration / speed,
      gain: movement * balance * sample.level / Math.sqrt(tracks.length), sample, role, index }));
  });
  const rhythmTracks = score.parts ? drumTracks.filter(sample => sample.arrangerRhythm && percussion < 0) : drumTracks;
  if (mode === 'band' && rhythmTracks.length) {
    const interval = profile.subdivisions ? .5 : 1;
    const percussionEnd = Math.max(0, score.duration - (profile.outro ?? 0));
    for (let beat = profile.firstDrum; beat * pulse < percussionEnd; beat += interval) {
      const strong = beat % 4 === 0;
      const backbeat = beat % 2 === 1;
      if (!profile.subdivisions && !strong && !backbeat) continue;
      const build = Math.max(.48, Math.min(1, (beat + 6) * pulse / (score.duration * .66)));
      for (const drum of rhythmTracks) notes.push({ pitch: strong ? 42 : 53, time: beat * pulse / speed, duration: .14,
        velocity: strong ? .76 : backbeat ? .56 : .29, gain: profile.drums * build * drum.level / Math.sqrt(rhythmTracks.length),
        sample: drum, role: 'drums', index: Math.round(beat * 2) });
    }
  }
  const duration = Math.min(MAX_PROJECT_SECONDS, score.duration / speed);
  const activeNotes = notes.flatMap(note => {
    if (!audible(note.sample)) return [];
    const position = note.time + (note.sample.offset ?? 0) / 1000;
    const time = Math.max(0, position);
    const length = Math.min(duration, position + note.duration) - time;
    if (length <= 0) return [];
    const warmVoice = score.warmVoice && note.role === 'lead' && note.sample.name === '人声 · 单元音';
    const shift = (note.sample.shift ?? 0) - (warmVoice ? 12 : 0);
    const pitch = note.role === 'drums' ? note.pitch : Math.min(127, Math.max(0, note.pitch + transpose + shift));
    return { ...note, pitch, time, duration: length, warmVoice };
  });
  if (!allowEmpty && !activeNotes.length) throw new Error('当前选段没有可听的轨道，请检查静音、独听和音量。');
  return { notes: activeNotes, duration, bpm: score.bpm * speed };
}

export function arrangeClips(clips, channels, soloActive) {
  return clips.flatMap(clip => {
    const channel = channels[clip.track];
    if (channel.mute || !channel.level || (soloActive && !channel.solo)) return [];
    return clip.parts.flatMap(part => {
      const start = clip.start + part.at + channel.offset / 1000;
      const time = Math.max(0, start);
      const duration = Math.min(start + part.length, MAX_PROJECT_SECONDS) - time;
      const envelopes = [...(part.envelopes ?? [])];
      if (clip.fadeIn || clip.fadeOut) envelopes.push({ at: 0, duration: clip.duration, fadeIn: clip.fadeIn ?? 0, fadeOut: clip.fadeOut ?? 0 });
      return duration > 0 ? [{ buffer: part.buffer, offset: part.offset + time - start, duration, time, channel,
        trackId: clip.track, relativeTime: time - start + part.at, envelopes }] : [];
    });
  });
}

function applyTrackFades(track, duration, sample) {
  const inTime = Math.min(sample.fadeIn ?? 0, Math.max(0, duration - .004));
  const outTime = Math.min(sample.fadeOut ?? 0, Math.max(0, duration - inTime - .004));
  const start = .025;
  const parameter = track.gain;
  parameter.value = inTime ? 0 : 1;
  if (inTime > 0) parameter.setValueCurveAtTime(sCurveCurve(128, true), start, inTime);
  if (outTime > 0) parameter.setValueCurveAtTime(sCurveCurve(128, false), start + duration - outTime, outTime);
}

function joinHummingNotes(notes) {
  const events = [];
  const phrases = new Map();
  const ordered = notes.some(note => note.vocal) ? [...notes].sort((a, b) => a.time - b.time) : notes;
  for (const note of ordered) {
    const track = note.sample.trackId;
    const naturallyHummed = note.sample.name === '闭口哼唱' && note.role === 'lead';
    if ((!naturallyHummed && !note.vocal) || note.sample.root === null || note.role === 'drums') {
      phrases.delete(track);
      events.push(note);
      continue;
    }
    const { pitch, time, duration, velocity, gain, tone, pan, attackTime } = note;
    const shape = { pitch, duration, velocity, gain, tone, pan, attackTime, id: note.id };
    const phrase = phrases.get(track);
    const gap = phrase ? time - (phrase.time + phrase.duration) : Infinity;
    const last = phrase?.humming.at(-1);
    const repaired = last && note.vocal?.linkFrom && note.vocal.linkFrom === last.id;
    if (repaired || (naturallyHummed && gap <= .115 && gap >= -.025 && time - phrase.time - last.time >= .035)) {
      phrase.humming.push({ ...shape, time: time - phrase.time, ...(repaired ? { repair: note.vocal } : {}) });
      phrase.duration = Math.max(phrase.duration, time + duration - phrase.time);
    } else {
      const event = { ...note, humming: [{ ...shape, time: 0 }] };
      phrases.set(track, event);
      events.push(event);
    }
  }
  return events;
}

function easeHummingParam(parameter, time, duration, valueAt) {
  const points = 12;
  parameter.setValueAtTime(valueAt(0), time);
  for (let index = 1; index <= points; index++) {
    const position = index / points;
    const eased = .5 - .5 * Math.cos(Math.PI * position);
    parameter.linearRampToValueAtTime(valueAt(eased), time + duration * position);
  }
}

const hummingLoopCache = new WeakMap();

function hummingLoop(context, buffer) {
  const cached = hummingLoopCache.get(buffer);
  if (cached) return cached;
  const rate = buffer.sampleRate;
  const start = Math.floor(Math.min(.12, buffer.duration * .25) * rate);
  const end = buffer.length - Math.ceil(Math.min(.038, buffer.duration * .10) * rate);
  const blend = Math.min(Math.round(.024 * rate), start, Math.floor((end - start) / 4));
  const loop = context.createBuffer(buffer.numberOfChannels, buffer.length, rate);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const input = buffer.getChannelData(channel);
    const output = loop.getChannelData(channel);
    output.set(input);
    // Fade towards the samples immediately before the loop restart so that the two sides meet.
    for (let index = 0; index < blend; index++) {
      const mix = .5 - .5 * Math.cos(Math.PI * (index + 1) / blend);
      output[end - blend + index] = input[end - blend + index] * (1 - mix) + input[start - blend + index] * mix;
    }
  }
  const result = { buffer: loop, start: start / rate, end: end / rate };
  hummingLoopCache.set(buffer, result);
  return result;
}

function connectHumming(context, bus, phrase) {
  const { sample, humming, time, duration } = phrase;
  const variants = sample.variants?.filter(take => take.root !== null);
  const takes = variants?.length ? variants : [sample];
  const centerPitch = humming.reduce((sum, note) => sum + note.pitch * note.duration, 0)
    / humming.reduce((sum, note) => sum + note.duration, 0);
  const take = takes.reduce((nearest, candidate) => Math.abs(candidate.root - centerPitch) < Math.abs(nearest.root - centerPitch)
    ? candidate : nearest, takes[0]);
  const source = context.createBufferSource();
  const envelope = context.createGain();
  const start = .025 + time;
  const pitchRate = pitch => 2 ** ((pitch - take.root) / 12);
  const level = note => (.13 + note.velocity * .27) * note.gain * .88;
  const loop = hummingLoop(context, take.buffer);
  source.buffer = loop.buffer;
  source.loop = true;
  source.loopStart = loop.start;
  source.loopEnd = loop.end;
  const first = humming[0];
  source.playbackRate.setValueAtTime(pitchRate(first.pitch), start);
  easeHummingParam(envelope.gain, start, Math.min(first.attackTime ?? .057, first.duration * .45), mix => mix * level(first));

  for (let index = 1; index < humming.length; index++) {
    const previous = humming[index - 1];
    const note = humming[index];
    const at = start + note.time;
    const priorLevel = level(previous);
    const gap = Math.max(0, note.time - previous.time - previous.duration);
    const interval = note.pitch - previous.pitch;
    const repeated = interval === 0;
    const nextLevel = level(note);
    if (note.repair) {
      const blend = note.repair.blendMs / 1000;
      const approach = Math.min((note.time - previous.time) * .54, Math.max(gap + blend * .32, blend * .48));
      const settle = Math.min(blend * .53, note.duration * .35, (note.time - previous.time) * .32);
      const bridge = Math.min(priorLevel, nextLevel) * note.repair.carry;
      // Retain the written onset and pitch change; shape the carry and attack around it.
      source.playbackRate.setValueAtTime(pitchRate(note.pitch), at);
      easeHummingParam(envelope.gain, at - approach, approach, mix => priorLevel + (bridge - priorLevel) * mix);
      easeHummingParam(envelope.gain, at, settle, mix => bridge + (nextLevel - bridge) * mix);
      continue;
    }
    const window = repeated ? .047 : .045 + .004 * Math.min(5, Math.abs(interval));
    const half = Math.min(window / 2, (note.time - previous.time) * .28, note.duration * .25);
    if (!repeated) {
      // Center the change at the written onset and reach stable pitch within the following note.
      easeHummingParam(source.playbackRate, at - half, half * 2, mix => pitchRate(previous.pitch + interval * mix));
    }
    if (!repeated && gap < .025) {
      easeHummingParam(envelope.gain, at - half, half * 2, mix => priorLevel + (nextLevel - priorLevel) * mix);
      continue;
    }
    const dip = Math.max(.71, (repeated ? .86 : .98) - Math.max(0, gap - .013) * 2.05);
    const softLevel = Math.min(priorLevel, nextLevel) * dip;
    const before = Math.max(gap, half);
    easeHummingParam(envelope.gain, at - before, before, mix => priorLevel + (softLevel - priorLevel) * mix);
    easeHummingParam(envelope.gain, at, half, mix => softLevel + (nextLevel - softLevel) * mix);
  }

  const end = start + duration;
  easeHummingParam(envelope.gain, end, .070, mix => level(humming.at(-1)) * (1 - mix));
  source.connect(envelope);
  connectNoteColor(context, envelope, bus, humming, start);
  source.start(start, Math.min(.055, take.buffer.duration * .2));
  source.stop(end + .074);
}

function connectNoteColor(context, input, bus, notes, start) {
  let output = input;
  const automate = (parameter, key, scale) => {
    parameter.setValueAtTime(scale(notes[0][key] ?? 0), start);
    for (const note of notes.slice(1)) parameter.setTargetAtTime(scale(note[key] ?? 0), start + note.time, .012);
  };
  if (notes.some(note => note.tone)) {
    const tone = context.createBiquadFilter();
    tone.type = 'highshelf';
    tone.frequency.value = 1750;
    automate(tone.gain, 'tone', value => value * (value < 0 ? 12 : 7));
    output = output.connect(tone);
  }
  if (notes.some(note => note.pan)) {
    const pan = context.createStereoPanner();
    automate(pan.pan, 'pan', value => value);
    output = output.connect(pan);
  }
  output.connect(bus);
}

function connectVoice(context, bus, note) {
  const { pitch, time, duration, velocity, gain, role, index } = note;
  if (!gain) return;
  const instrument = note.sample;
  const takes = instrument.variants?.length ? instrument.variants : [instrument];
  const sample = instrument.root === null
    ? takes[index % takes.length]
    : takes.reduce((nearest, take) => take.root !== null && Math.abs(take.root - pitch) < Math.abs((nearest.root ?? pitch + 100) - pitch) ? take : nearest, takes[0]);
  const start = .025 + time;
  const level = (.13 + velocity * .27) * gain * (note.warmVoice ? .84 : 1);
  const frequency = 440 * 2 ** ((pitch - 69) / 12);
  const root = sample.root;
  const rate = root === null ? 1 : 2 ** ((pitch - root) / 12);
  const standardShift = root !== null && rate >= .22 && rate <= 4.9 && role !== 'drums';
  const source = context.createBufferSource();
  source.buffer = sample.buffer;
  const playbackRate = role === 'drums' ? 2 ** ((instrument.shift ?? 0) / 12) : standardShift ? rate : 1;
  source.playbackRate.value = playbackRate;
  const envelope = context.createGain();
  const bowed = standardShift && /^小提琴(?: I{1,3})?$/.test(instrument.name);
  const offset = bowed ? Math.min(duration < .17 ? .065 : .028, sample.buffer.duration / 4) : 0;
  const sustain = duration + (bowed ? .04 : .09);
  const drumLength = instrument.name === '原声鼓组' && pitch >= 46 ? .54 : .28;
  const clipLength = Math.min((sample.buffer.duration - offset) / playbackRate, standardShift ? sustain : role === 'drums' ? drumLength : .135);
  const release = Math.min(bowed ? .039 : .055, clipLength * .45);
  const peakGain = standardShift || role === 'drums' ? level : level * .36;
  if (note.warmVoice || bowed || note.softAttack || note.attackTime) {
    envelope.gain.setValueAtTime(0, start);
    const attack = note.attackTime ?? (note.softAttack ? .064 : bowed ? .025 : .022);
    envelope.gain.linearRampToValueAtTime(peakGain, start + Math.min(attack, (clipLength - release) / 2));
  } else envelope.gain.setValueAtTime(peakGain, start);
  envelope.gain.setValueAtTime(peakGain, start + clipLength - release);
  envelope.gain.linearRampToValueAtTime(0, start + clipLength);
  source.connect(envelope);
  const mix = note.tone || note.pan ? context.createGain() : bus;
  if (mix !== bus) connectNoteColor(context, mix, bus, [note], start);
  envelope.connect(mix);
  source.start(start, offset);
  source.stop(start + clipLength + .004);

  if (role === 'drums' || (standardShift && duration <= clipLength + .09)) return;
  const toneLength = Math.min(standardShift ? duration + .065 : duration + .105, 6);
  if (!standardShift && pitch < 105) {
    const excitation = context.createBufferSource();
    excitation.buffer = sample.buffer;
    const resonance = context.createBiquadFilter();
    resonance.type = 'bandpass';
    resonance.frequency.value = frequency;
    resonance.Q.value = 18;
    const resonanceLevel = context.createGain();
    resonanceLevel.gain.value = level * .83;
    excitation.connect(resonance).connect(resonanceLevel).connect(mix);
    excitation.start(start);
    excitation.stop(start + Math.min(.18, sample.buffer.duration));
  }
  const tail = context.createGain();
  const tailStart = standardShift ? start + Math.max(0, clipLength - .055) : start;
  const tailEnd = Math.max(tailStart + .075, start + toneLength);
  const tailLevel = standardShift ? level * .13 : level * .52;
  tail.gain.setValueAtTime(.0001, tailStart);
  tail.gain.exponentialRampToValueAtTime(Math.max(.0002, tailLevel), tailStart + .012);
  tail.gain.exponentialRampToValueAtTime(.0001, tailEnd);
  tail.connect(mix);
  for (const [ratio, shape] of [[1, 1], [2, .11]]) {
    const tone = context.createOscillator();
    const volume = context.createGain();
    tone.frequency.value = frequency * ratio;
    volume.gain.value = shape;
    tone.connect(volume).connect(tail);
    tone.start(tailStart);
    tone.stop(tailEnd + .002);
  }
}

function connectClip(context, bus, clip) {
  const player = context.createBufferSource();
  player.buffer = clip.buffer;
  const gain = context.createGain();
  const start = .025 + clip.time;
  const end = start + clip.duration;
  const edge = Math.min(.003, clip.duration / 4);
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(clip.channel.level, start + edge);
  gain.gain.setValueAtTime(clip.channel.level, end - edge);
  gain.gain.linearRampToValueAtTime(0, end);
  let output = player.connect(gain);
  for (const envelope of clip.envelopes ?? []) {
    const fade = context.createGain();
    const head = clip.relativeTime - envelope.at;
    const tail = head + clip.duration;
    const fadeEnd = envelope.duration - envelope.fadeOut;
    const value = time => Math.max(0, Math.min(1, envelope.fadeIn ? time / envelope.fadeIn : 1,
      envelope.fadeOut ? (envelope.duration - time) / envelope.fadeOut : 1));
    fade.gain.setValueAtTime(value(head), start);
    for (const time of [envelope.fadeIn, fadeEnd, tail]) {
      if (time > head && time <= tail) fade.gain.linearRampToValueAtTime(value(time), start + time - head);
    }
    output = output.connect(fade);
  }
  output.connect(bus);
  player.start(start, clip.offset, clip.duration);
}

export function makeMasterBus(context, destination, space, dryStem = false) {
  const bus = context.createGain();
  if (dryStem) {
    bus.connect(destination);
    return { input: bus, dispose() { bus.disconnect(); } };
  }
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -13;
  limiter.ratio.value = 4;
  limiter.knee.value = 18;
  limiter.attack.value = .003;
  limiter.release.value = .16;
  bus.connect(limiter).connect(destination);
  const echoes = space === 'dry' ? [] : space === 'hall' ? [[.078, -.72, .17], [.14, .69, .13], [.21, -.35, .091], [.32, .41, .073], [.46, -.44, .055], [.61, .38, .038]]
    : [[.053, -.63, .08], [.089, .59, .065], [.135, -.29, .037], [.19, .32, .028]];
  const nodes = [bus, limiter];
  for (const [seconds, pan, gain] of echoes) {
    const delay = context.createDelay();
    delay.delayTime.value = seconds;
    const level = context.createGain();
    level.gain.value = gain;
    const panner = context.createStereoPanner();
    panner.pan.value = pan;
    bus.connect(delay).connect(level).connect(panner).connect(limiter);
    nodes.push(delay, level, panner);
  }
  return { input: bus, dispose() { for (const node of nodes) node.disconnect(); } };
}

async function renderLongStem(arrangement, tail, rate) {
  const { duration, notes, clips = [] } = arrangement;
  const settings = notes[0].sample;
  const numberOfChannels = clips.length ? 2 : 1;
  const length = Math.ceil((duration + tail) * rate);
  const result = new AudioBuffer({ numberOfChannels, length, sampleRate: rate });
  const stemSettings = { ...settings, fadeIn: 0, fadeOut: 0 };
  const groupLength = 12;
  const groups = new Map();
  for (const note of notes) {
    const offset = Math.floor(note.time / groupLength) * groupLength;
    if (!groups.has(offset)) groups.set(offset, []);
    groups.get(offset).push({ ...note, time: note.time - offset, sample: stemSettings });
  }
  for (const [offset, group] of groups) {
    const seconds = Math.min(duration - offset, Math.max(...group.map(note => note.time + note.duration)));
    const part = await renderScoreSegment({ notes: group, duration: seconds }, { preEffects: true, tail: .24, rate, numberOfChannels });
    const start = offset * rate;
    for (let channel = 0; channel < numberOfChannels; channel++) {
      const from = part.getChannelData(channel);
      const to = result.getChannelData(channel);
      for (let index = 0; index < Math.min(from.length, length - start); index++) to[start + index] += from[index];
    }
  }
  if (clips.length) {
    const part = await renderScoreSegment({ notes: [], clips: clips.map(clip => ({ ...clip, channel: { ...clip.channel,
      fadeIn: 0, fadeOut: 0 } })), duration }, { preEffects: true, tail, rate });
    for (let channel = 0; channel < numberOfChannels; channel++) {
      const from = part.getChannelData(channel);
      const to = result.getChannelData(channel);
      for (let index = 0; index < length; index++) to[index] += from[index];
    }
  }
  const inTime = Math.min(settings.fadeIn ?? 0, Math.max(0, duration - .004));
  const outTime = Math.min(settings.fadeOut ?? 0, Math.max(0, duration - inTime - .004));
  if (inTime || outTime) {
    const fadeDuration = Math.round(duration * rate);
    const origin = Math.round(.025 * rate);
    for (const [seconds, fadeIn] of [[inTime, true], [outTime, false]]) {
      if (!seconds) continue;
      const curve = sCurveCurve(128, fadeIn);
      const count = Math.round(seconds * rate);
      const start = origin + (fadeIn ? 0 : fadeDuration - count);
      for (let channel = 0; channel < numberOfChannels; channel++) {
        const data = result.getChannelData(channel);
        for (let index = 0; index < count; index++) {
          const position = index * (curve.length - 1) / count;
          const left = Math.floor(position);
          data[start + index] *= curve[left] + (curve[left + 1] - curve[left]) * (position - left);
        }
        if (!fadeIn) data.fill(0, start + count);
      }
    }
  }
  return result;
}

export async function renderScore(arrangement, { space = 'room', stem = false, preEffects = false,
  tail = space === 'hall' ? 1.25 : .64, rate = renderRate(arrangement.duration), numberOfChannels = 2 } = {}) {
  const prepared = { ...arrangement, notes: joinHummingNotes(arrangement.notes) };
  if (preEffects && prepared.duration > 90 && prepared.notes.length) return renderLongStem(prepared, tail, rate);
  return renderScoreSegment(prepared, { space, stem, preEffects, tail, rate, numberOfChannels });
}

function renderScoreSegment(arrangement, { space = 'room', stem = false, preEffects = false, tail, rate, numberOfChannels = 2 }) {
  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Offline) throw new Error('此浏览器暂不支持本地音频渲染，请用 Chrome、Edge 或 Safari 打开。');
  const context = new Offline(numberOfChannels, Math.ceil((arrangement.duration + tail) * rate), rate);
  const master = makeMasterBus(context, context.destination, space, stem || preEffects);
  const trackBuses = new Map();
  function busFor(trackId, settings) {
    if (!trackBuses.has(trackId)) {
      const track = context.createGain();
      track.channelCountMode = 'explicit';
      track.channelCount = numberOfChannels;
      applyTrackFades(track, arrangement.duration, settings);
      if (preEffects) track.connect(master.input);
      else {
        const pan = context.createStereoPanner();
        pan.pan.value = settings.pan ?? 0;
        connectEffects(context, track, settings.effects).connect(pan).connect(master.input);
      }
      trackBuses.set(trackId, track);
    }
    return trackBuses.get(trackId);
  }
  const warmBuses = new Map();
  for (const note of arrangement.notes) {
    const { trackId } = note.sample;
    const bus = busFor(trackId, note.sample);
    if (note.warmVoice && !warmBuses.has(trackId)) {
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1800;
      filter.Q.value = .65;
      const shelf = context.createBiquadFilter();
      shelf.type = 'highshelf';
      shelf.frequency.value = 1700;
      shelf.gain.value = -11;
      filter.connect(shelf).connect(bus);
      warmBuses.set(trackId, filter);
    }
    if (note.humming) connectHumming(context, bus, note);
    else connectVoice(context, note.warmVoice ? warmBuses.get(trackId) : bus, note);
  }
  for (const clip of arrangement.clips ?? []) connectClip(context, busFor(clip.trackId, clip.channel), clip);
  return context.startRendering();
}

export function studioRenderTail(space, tracks, buses) {
  return (space === 'hall' ? 1.25 : .64) + studioEffectTail(tracks, buses);
}

export async function renderStudioAudio(tracks, { duration, space = 'room', buses, stem, tail = studioRenderTail(space, tracks, buses) }) {
  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const rate = renderRate(duration);
  const context = new Offline(2, Math.ceil((duration + tail) * rate), rate);
  const isolated = stem !== undefined;
  const master = makeMasterBus(context, context.destination, space, isolated);
  const graph = createStudioGraph(context, master.input, tracks, buses, { stem: isolated });
  graph.apply(tracks, buses, { when: 0, offset: 0, length: duration });
  for (const track of tracks) {
    if (isolated && track.id !== stem) continue;
    const source = context.createBufferSource();
    source.buffer = track.buffer;
    source.connect(graph.input(track.id));
    source.start();
  }
  return context.startRendering();
}

export function wavFile(buffer, { normalize = true } = {}) {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  const block = channels.length * 2;
  const data = new ArrayBuffer(44 + buffer.length * block);
  const view = new DataView(data);
  const tag = (position, key) => [...key].forEach((char, i) => view.setUint8(position + i, char.charCodeAt(0)));
  tag(0, 'RIFF'); view.setUint32(4, data.byteLength - 8, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels.length, true);
  view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * block, true);
  view.setUint16(32, block, true); view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, data.byteLength - 44, true);
  let peak = 0;
  for (const channel of channels) for (const value of channel) peak = Math.max(Math.abs(value), peak);
  const gain = peak > 0 ? Math.min(normalize ? 3 : 1, .89 / peak) : 1;
  for (let frame = 0, offset = 44; frame < buffer.length; frame++) {
    for (const channel of channels) {
      view.setInt16(offset, Math.round(channel[frame] * gain * 32767), true);
      offset += 2;
    }
  }
  return new Blob([data], { type: 'audio/wav' });
}
