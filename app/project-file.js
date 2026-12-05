import { effectCatalog, isAutomatableEffect } from './effects.js';
import { DEFAULT_TRACK_COUNT, MAX_PROJECT_SECONDS, MAX_TRACK_COUNT } from './project-limits.js';
import { arrangerEditLimit, validArrangementEdit } from './agent/arranger.js';
import { validVocalRepair, vocalWorkflowLimit } from './agent/vocal-repair.js';

const projectSizeLimit = 512 * 1024 * 1024;
const projectFormat = 'tabletop-melody';
const busKeys = ['group', 'aux', 'master'];

function checkProject(condition) {
  if (!condition) throw new Error('工程内容不完整或格式不受支持。');
}

const projectNumber = (number, min, max) => Number.isFinite(number) && number >= min && number <= max;
const projectObject = value => value && typeof value === 'object' && !Array.isArray(value);
const projectBool = value => typeof value === 'boolean';
const projectText = value => typeof value === 'string' && value.length > 0 && value.length <= 1024;

function checkMixerStrip(strip, track) {
  checkProject(projectObject(strip) && projectNumber(strip.level, 0, 1.25) && projectObject(strip.automation)
    && Array.isArray(strip.effects) && strip.effects.length <= 8);
  const ranges = new Map([['level', [0, 125]]]);
  if (track) {
    checkProject(projectNumber(strip.pan, -1, 1) && projectNumber(strip.shift, -24, 24) && projectNumber(strip.offset, -1000, 1000)
      && projectNumber(strip.fadeIn, 0, 8) && projectNumber(strip.fadeOut, 0, 8) && projectNumber(strip.send, 0, 1)
      && projectBool(strip.mute) && projectBool(strip.solo) && ['master', 'group'].includes(strip.output));
    checkProject(strip.sourcePart == null || Number.isInteger(strip.sourcePart) && projectNumber(strip.sourcePart, 0, MAX_TRACK_COUNT - 1));
    ranges.set('pan', [-100, 100]);
    ranges.set('send', [0, 100]);
  }
  const ids = new Set();
  for (const effect of strip.effects) {
    checkProject(projectObject(effect) && Object.hasOwn(effectCatalog, effect.type) && projectBool(effect.bypass)
      && projectObject(effect.values) && Number.isInteger(effect.id) && projectNumber(effect.id, 1, 1e8) && !ids.has(effect.id));
    ids.add(effect.id);
    for (const [key, , min, max] of effectCatalog[effect.type].params) {
      checkProject(projectNumber(effect.values[key], min, max));
      if (isAutomatableEffect(effect.type, key)) ranges.set(`fx:${effect.id}:${key}`, [min, max]);
    }
  }
  for (const [key, points] of Object.entries(strip.automation)) {
    const range = ranges.get(key);
    checkProject(range && Array.isArray(points) && points.length <= 128);
    let time = -1;
    for (const point of points) {
      checkProject(projectObject(point) && projectNumber(point.time, 0, MAX_PROJECT_SECONDS) && point.time > time && projectNumber(point.value, ...range));
      time = point.time;
    }
  }
  const mix = { level: strip.level, effects: strip.effects.map(({ id, type, bypass, values }) => ({
    id, type, bypass, values: Object.fromEntries(effectCatalog[type].params.map(([key]) => [key, values[key]])),
  })), automation: strip.automation };
  if (!track) return mix;
  const { pan, shift, offset, fadeIn, fadeOut, send, mute, solo, output } = strip;
  return { ...mix, pan, shift, offset, fadeIn, fadeOut, send, mute, solo, output, sourcePart: strip.sourcePart ?? null };
}

function checkProjectDrafts(drafts) {
  checkProject(Array.isArray(drafts) && drafts.length <= 16);
  for (const draft of drafts) {
    checkProject(projectObject(draft) && projectText(draft.id) && Array.isArray(draft.edits));
    checkProject(draft.arranger == null || Array.isArray(draft.arranger) &&
      draft.arranger.length <= arrangerEditLimit && draft.arranger.every(validArrangementEdit));
    checkProject(draft.vocal == null || Array.isArray(draft.vocal) &&
      draft.vocal.length <= vocalWorkflowLimit && draft.vocal.every(validVocalRepair));
    if (draft.range != null) checkProject(projectObject(draft.range) && Number.isFinite(draft.range.start) && draft.range.start >= 0
      && projectNumber(draft.range.seconds, .1, MAX_PROJECT_SECONDS));
    for (const item of draft.edits) {
      checkProject(Array.isArray(item) && item.length === 2 && projectText(item[0]));
      if (item[1] === null) continue;
      const note = item[1];
      checkProject(projectObject(note) && projectNumber(note.pitch, 0, 127) && Number.isFinite(note.time) && note.time >= 0
        && projectNumber(note.duration, .025, MAX_PROJECT_SECONDS) && projectNumber(note.velocity, 0, 1));
    }
  }
  return drafts;
}

export function writeTabletopProject(state, midiFiles) {
  const members = Object.create(null);
  const assets = [];
  const buffers = new Map();
  let total = 0;

  function saveBuffer(buffer) {
    if (buffers.has(buffer)) return buffers.get(buffer);
    const id = assets.length;
    const samples = buffer.length * buffer.numberOfChannels;
    total += samples * 4;
    if (total > projectSizeLimit) throw new Error('这个工程的音频超过 512 MB，无法保存到单个工程文件。');
    const data = new Float32Array(samples);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) data.set(buffer.getChannelData(channel), channel * buffer.length);
    const filename = `audio/${id}.f32`;
    members[filename] = new Uint8Array(data.buffer);
    assets.push({ path: filename, sampleRate: buffer.sampleRate, frames: buffer.length, channels: buffer.numberOfChannels });
    buffers.set(buffer, id);
    return id;
  }

  const saveTake = take => ({ name: take.name, root: take.root, buffer: saveBuffer(take.buffer) });
  const { samples, clips, ...project } = state;
  const expanded = samples.length !== DEFAULT_TRACK_COUNT || project.channels.some(channel => channel.sourcePart != null)
    || samples.some(sample => sample?.arrangerLayer || sample?.arrangerRhythm)
    || project.drafts.some(draft => draft.arranger?.length || draft.vocal?.length);
  const version = expanded ? 2 : 1;
  const storedSamples = samples.map(sample => sample && { ...saveTake(sample), role: sample.role, cuts: sample.cuts,
    variants: sample.variants?.map(saveTake) ?? null,
    origin: sample.origin, arrangerLayer: sample.arrangerLayer, arrangerRhythm: sample.arrangerRhythm });
  const storedClips = clips.map(clip => ({ ...clip, parts: clip.parts.map(part => ({ ...part, buffer: saveBuffer(part.buffer) })) }));
  for (const [key, bytes] of Object.entries(midiFiles)) if (bytes) members[`midi/${key}.mid`] = new Uint8Array(bytes);
  members['project.json'] = new TextEncoder().encode(JSON.stringify({
    ...project, format: projectFormat, version, assets, samples: storedSamples, clips: storedClips,
  }));
  return new Blob([globalThis.fflate.zipSync(members, { level: 0 })], { type: 'application/zip' });
}

export function readTabletopProject(bytes, audioContext) {
  if (bytes.byteLength > projectSizeLimit + 8 * 1024 * 1024) throw new Error('这个工程太大，无法打开。');
  let members;
  try {
    members = globalThis.fflate.unzipSync(new Uint8Array(bytes), { filter: ({ name, size, originalSize, compression }) => {
      const known = /^(project\.json|audio\/\d+\.f32|midi\/(score|imported)\.mid)$/.test(name);
      // Project files store audio uncompressed. Limit allocation to the physical archive size.
      checkProject(!known || (compression === 0 && size === originalSize && size <= bytes.byteLength));
      return known;
    } });
  } catch { throw new Error('无法读取这个文件，请选择 Tabletop Melody 保存的 .tabletop 工程。'); }
  checkProject(Object.hasOwn(members, 'project.json'));
  let manifest;
  try { manifest = JSON.parse(new TextDecoder().decode(members['project.json'])); }
  catch { throw new Error('无法读取工程清单，文件可能已损坏。'); }
  checkProject(projectObject(manifest) && manifest.format === projectFormat && [1, 2].includes(manifest.version));
  const { settings, assets, samples, clips, channels, buses, drafts, scoreId, importedName } = manifest;
  const maxTracks = manifest.version === 1 ? DEFAULT_TRACK_COUNT : MAX_TRACK_COUNT;
  checkProject(Array.isArray(assets) && Array.isArray(samples) && projectNumber(samples.length, DEFAULT_TRACK_COUNT, maxTracks) && Array.isArray(clips)
    && Array.isArray(channels) && channels.length === samples.length && projectObject(buses) && projectObject(settings)
    && projectText(scoreId) && (importedName === null || projectText(importedName)));
  const audio = assets.map((asset, index) => {
    checkProject(projectObject(asset) && asset.path === `audio/${index}.f32` && projectNumber(asset.sampleRate, 8000, 192000)
      && Number.isInteger(asset.frames) && asset.frames > 0 && Number.isInteger(asset.channels) && projectNumber(asset.channels, 1, 32));
    const data = members[asset.path];
    const bytesPerChannel = asset.frames * 4;
    checkProject(data?.length === bytesPerChannel * asset.channels);
    const buffer = audioContext.createBuffer(asset.channels, asset.frames, asset.sampleRate);
    const samples = new Float32Array(asset.frames);
    const channelBytes = new Uint8Array(samples.buffer);
    for (let channel = 0; channel < asset.channels; channel++) {
      channelBytes.set(data.subarray(channel * bytesPerChannel, (channel + 1) * bytesPerChannel));
      buffer.copyToChannel(samples, channel);
    }
    return buffer;
  });
  function loadBuffer(id) {
    checkProject(Number.isInteger(id) && id >= 0 && id < audio.length);
    return audio[id];
  }
  function loadTake(take) {
    checkProject(projectObject(take) && projectText(take.name) && (take.root === null || projectNumber(take.root, 0, 127)));
    return { name: take.name, root: take.root, buffer: loadBuffer(take.buffer) };
  }

  const restoredSamples = samples.map(sample => {
    if (sample === null) return null;
    const take = loadTake(sample);
    checkProject(['auto', 'lead', 'backing', 'drums'].includes(sample.role) && Array.isArray(sample.cuts) && sample.cuts.length === 2
      && projectNumber(sample.cuts[0], 0, 100) && projectNumber(sample.cuts[1], sample.cuts[0], 100)
      && (sample.variants === null || Array.isArray(sample.variants)));
    checkProject((sample.origin == null || projectNumber(sample.origin, 0, 126)) &&
      (sample.arrangerLayer == null || projectBool(sample.arrangerLayer)) && (sample.arrangerRhythm == null || projectBool(sample.arrangerRhythm)));
    return { ...take, role: sample.role, cuts: sample.cuts, variants: sample.variants?.map(loadTake) ?? null,
      ...(sample.origin == null ? {} : { origin: sample.origin }),
      ...(sample.arrangerLayer ? { arrangerLayer: true } : {}), ...(sample.arrangerRhythm ? { arrangerRhythm: true } : {}) };
  });
  const restoredClips = clips.map(clip => {
    checkProject(projectObject(clip) && projectText(clip.name) && Number.isInteger(clip.track) && projectNumber(clip.track, 0, samples.length - 1)
      && projectNumber(clip.start, 0, MAX_PROJECT_SECONDS) && projectNumber(clip.duration, .029, MAX_PROJECT_SECONDS - clip.start + .002) && Array.isArray(clip.parts));
    const fadeIn = clip.fadeIn ?? 0;
    const fadeOut = clip.fadeOut ?? 0;
    checkProject(projectNumber(fadeIn, 0, clip.duration + .002) && projectNumber(fadeOut, 0, clip.duration - fadeIn + .002));
    return { name: clip.name, track: clip.track, start: clip.start, duration: clip.duration, fadeIn, fadeOut,
      parts: clip.parts.map(part => {
        checkProject(projectObject(part) && projectNumber(part.at, 0, clip.duration + .002)
          && projectNumber(part.offset, 0, Infinity) && projectNumber(part.length, 0, clip.duration - part.at + .002));
        const buffer = loadBuffer(part.buffer);
        checkProject(part.offset + part.length <= buffer.duration + .002);
        const envelopes = part.envelopes ?? [];
        checkProject(Array.isArray(envelopes) && envelopes.every(envelope => projectObject(envelope) && Number.isFinite(envelope.at)
          && projectNumber(envelope.duration, .029, MAX_PROJECT_SECONDS + .002) && projectNumber(envelope.fadeIn, 0, envelope.duration + .002)
          && projectNumber(envelope.fadeOut, 0, envelope.duration - envelope.fadeIn + .002)));
        return { at: part.at, offset: part.offset, length: part.length, buffer, envelopes };
      }) };
  });
  return {
    settings, scoreId, importedName, samples: restoredSamples, clips: restoredClips, drafts: checkProjectDrafts(drafts),
    channels: channels.map(strip => checkMixerStrip(strip, true)),
    buses: Object.fromEntries(busKeys.map(key => [key, checkMixerStrip(buses[key], false)])),
    midi: members['midi/score.mid'],
    importedMidi: members['midi/imported.mid'],
  };
}
