import { arrangeClips, arrangeScore, noteName, parseScore, prepareSample, readMidi, renderScore, renderStudioAudio, studioRenderTail, wavFile } from './audio.js';
import { createEffect, effectCatalog, isAutomatableEffect, restoreEffectSequence } from './effects.js';
import { createTimeline } from './timeline.js';
import { createLiveTransport } from './transport.js';
import { makeDawProject } from './dawproject.js';
import { createMixerBuses, mixChannelName, valueAtTime } from './mix-engine.js';
import { createAutomationEditor } from './automation.js';
import { canonCues, configureCanonDemo } from './canon-demo.js';
import { readTabletopProject, writeTabletopProject } from './project-file.js';
import { DEFAULT_TRACK_COUNT, MAX_PROJECT_SECONDS, MAX_TRACK_COUNT } from './project-limits.js';
import { songInstruments, songKits, songLevels } from './instrument-kits.js';
import { arrangerEditLimit, arrangerRoles, compareGains, editArrangement, parseArrangementRequest, suggestArrangement } from './agent/arranger.js';
import { arrangerLayerNames, arrangerSystemPrompt, explicitArrangerRange, makePlannedArrangement, validateArrangerModelPlan } from './agent/arranger-model.js';
import { arrangerConnectionSettings, arrangerModelApiError, arrangerModelRequest, arrangerPreset, arrangerPresets, arrangerProtocols, arrangerProviderHint, parseArrangerModelResponse } from './agent/model-providers.js';
import { applyVocalRepairs, canTuneVocal, isVocalPair, validVocalRepair, vocalPresets, vocalWorkflowLimit } from './agent/vocal-repair.js';

const builtIn = [
  { id: 'canon', name: 'D 大调《卡农》', subtitle: '帕赫贝尔 · 效果演示片段', file: 'canon.mid', accompany: 'canon', seconds: 28, profile: 'calm' },
  { id: 'canon-full', name: 'D 大调《卡农》', subtitle: '帕赫贝尔 · 完整版 · 三把小提琴', file: 'canon-full.mid',
    lead: 0, separateParts: true, sampleSounds: true },
  { id: 'winter-wind', name: '冬风', subtitle: '肖邦 · Op. 25 No. 11', file: 'winter-wind.mid', start: 10, seconds: 29, profile: 'storm' },
  { id: 'winter-wind-full', name: '冬风', subtitle: '肖邦 · 完整版 · 三角钢琴', file: 'winter-wind.mid', kit: 'winter' },
  { id: 'moon', name: 'Talking to the Moon', subtitle: 'Bruno Mars', file: 'moon.mid', start: 50.5, lead: 3, omit: [4, 11], seconds: 28, profile: 'pop' },
  { id: 'moon-full', name: 'Talking to the Moon', subtitle: 'Bruno Mars · 完整版', file: 'moon-full.mid', kit: 'moon' },
  { id: 'wo-bu-pei', name: '我不配', subtitle: '周杰伦 · 副歌片段', file: 'wobu.mid', seconds: 28, profile: 'pop' },
  { id: 'wo-bu-pei-full', name: '我不配', subtitle: '周杰伦 · 完整版', file: 'wobu-full.mid', kit: 'wobu' },
  { id: 'last-stardust', name: 'LAST STARDUST', subtitle: 'Aimer', file: 'stardust.mid', lead: 0, seconds: 28, profile: 'cinematic' },
  { id: 'last-stardust-full', name: 'LAST STARDUST', subtitle: 'Aimer · 完整加长编配', file: 'stardust-full.mid', kit: 'stardust' },
  { id: 'zankyosanka', name: '残響散歌', subtitle: 'Aimer', file: 'zankyo.mid', start: 10, lead: 0, omit: [1], seconds: 28, profile: 'rock' },
  { id: 'zankyosanka-full', name: '残響散歌', subtitle: 'Aimer · 完整版', file: 'zankyo-full.mid', kit: 'zankyo' },
  { id: 'kasetsu-touka-legato', name: 'あなたに出会わなければ ～夏雪冬花～', subtitle: 'Aimer · 完整版 · 哼唱连奏修订', file: 'kasetsu-touka-legato.mid', kit: 'kasetsu' },
  { id: 'kasetsu-touka-full', name: 'あなたに出会わなければ ～夏雪冬花～', subtitle: 'Aimer · 旧版', file: 'kasetsu-touka-full.mid',
    lead: 0, profile: 'ballad', sampleSounds: true, warmVoice: true, legacy: true },
  { id: 'kasetsu-touka', name: 'あなたに出会わなければ ～夏雪冬花～', subtitle: 'Aimer · 片段', file: 'kasetsu-touka.mid',
    lead: 0, seconds: 27, profile: 'calm', sampleSounds: true, warmVoice: true },
].map(choice => choice.kit ? { ...choice, separateParts: true, sampleSounds: true, lead: 0, partGains: songLevels[choice.kit] } : choice);

const library = [
  { name: '人声 · 单元音', description: 'VocalSet 真录音', role: 'lead', files: [['voice-c3.mp3', 48], ['voice-c4.mp3', 60], ['voice-f4.mp3', 65]] },
  { name: '玻璃杯', description: 'VCSL 摩擦发声', role: 'backing', files: [['glass-d4.wav', 63], ['glass-a4.wav', 70]] },
  { name: '木击与金属', description: 'Foley 真实敲击', role: 'drums', files: [['wood.flac', null], ['metal.flac', null], ['clink.flac', null]] },
  { name: '卡林巴', description: 'VCSL 拨奏录音', role: 'backing', files: [['kalimba-b2.wav', 47], ['kalimba-a4.wav', 69]] },
];
const violinNames = ['小提琴 I', '小提琴 II', '小提琴 III'];
const violinLibrary = { name: '小提琴', description: 'VSCO 2 CE 弱奏弓弦实录', role: 'auto',
  files: [['g3', 55], ['a3', 57], ['c4', 60], ['e4', 64], ['g4', 67], ['a4', 69],
    ['c5', 72], ['e5', 76], ['g5', 79], ['a5', 81], ['c6', 84], ['e6', 88]]
    .map(([pitch, root]) => [`violin-${pitch}.flac`, root]) };

const byId = id => document.getElementById(id);
for (const id of ['clip-start', 'clip-length', 'clip-fade-in', 'clip-fade-out', 'section-length']) byId(id).max = MAX_PROJECT_SECONDS;
const samples = Array(MAX_TRACK_COUNT).fill(null);
const scoreCache = new Map();
const scoreArchive = new Map();
const drafts = new Map();
const mixDefaults = { level: 1, pan: 0, shift: 0, offset: 0, fadeIn: 0, fadeOut: 0, mute: false, solo: false, output: 'master', send: 0, sourcePart: null };
const channels = samples.map(() => ({ ...mixDefaults, effects: [], automation: {} }));
const buses = createMixerBuses();
const defaultBuses = structuredClone(buses);
const mixSettings = id => typeof id === 'number' ? channels[id] : buses[id];
const bounded = (value, min, max) => Math.min(max, Math.max(min, value));
let context;
let scoreChoice = builtIn[0];
let importedScore;
let capture;
let samplePreview;
let scoreRequest = 0;
let busy = false;
let exporting = false;
let editableScore;
let selectedNote;
let editCursor = 0;
let rollLayout;
let rollGesture;
let lastMix;
let noteSequence = 0;
let transportFrame;
let playWhenReady = false;
let mixRecording;
let canonDemo = true;
let starterCanon = true;
let displayedCanonCue = -1;
const player = createLiveTransport();
const projectRefs = new WeakMap();
const savedControlIds = ['clip-zoom', 'clip-snap', 'include-score', 'snap', 'loop', 'render-mode', 'render-speed',
  'render-space', 'render-feel', 'transpose'];
let projectRefSequence = 0;
let savedProjectFingerprint;
let workspaceFile = '';
let automationVisible = true;
let automaticSamples;
let requestedTrackCount = DEFAULT_TRACK_COUNT;
let visibleTrackCount = DEFAULT_TRACK_COUNT;
let shownScoreChoice;
let comparison;
let comparisonRun;
let comparisonFrame;
let soundDropDepth = 0;
let arrangerProvider;
let arrangerCustomConfig;
let arrangerPlanning;
let arrangerMode = 'local';
let vocalSession;
let vocalPick = [];
const vocalDemoId = 'kasetsu-touka-legato';
const vocalDemoRange = { start: 64, end: 80 };
const maxStudioMarkers = 32;
let studioMarkers = [];
let studioRange = { start: 0, end: 16 };

function canLoadStarter() {
  return starterCanon && byId('include-score').checked && !samples.some(Boolean);
}

function canLoadSampleSounds() {
  return canLoadStarter() || (scoreChoice.sampleSounds && byId('include-score').checked
    && !samples.some(Boolean) && !timeline.getClips().length);
}

function leaveCanonDemo() {
  canonDemo = false;
  if (!starterCanon) return;
  starterCanon = false;
  for (const [index, settings] of channels.entries()) {
    Object.assign(settings, mixDefaults, { effects: [], automation: {} });
    drawEffects(index);
  }
  for (const [id, settings] of Object.entries(buses)) {
    Object.assign(settings, structuredClone(defaultBuses[id]));
    drawEffects(id);
  }
}

async function assetData(file) {
  const embedded = globalThis.embeddedAssets?.[file];
  if (embedded) return Uint8Array.from(atob(embedded), character => character.charCodeAt(0)).buffer;
  const response = await fetch(`./assets/${file}`);
  if (!response.ok) throw new Error(`未能载入 ${file}，请重新打开页面。`);
  return response.arrayBuffer();
}

function draftFor(choice = scoreChoice) {
  if (!drafts.has(choice.id)) drafts.set(choice.id, { edits: new Map(), history: [], arranger: [], vocal: [] });
  return drafts.get(choice.id);
}

async function sourceFor(choice) {
  if (choice.midi) return choice.midi;
  if (!choice.file) return null;
  if (!scoreCache.has(choice.id)) {
    const bytes = await scoreData(choice);
    if (!scoreCache.has(choice.id)) scoreCache.set(choice.id, readMidi(bytes));
  }
  return scoreCache.get(choice.id);
}

async function scoreData(choice) {
  if (!scoreArchive.has(choice.id)) {
    const bytes = await assetData(choice.file);
    if (!scoreArchive.has(choice.id)) scoreArchive.set(choice.id, bytes);
  }
  return scoreArchive.get(choice.id);
}

async function scoreFor(choice, range = draftFor(choice).range) {
  const midi = await sourceFor(choice);
  if (!midi) return null;
  const score = parseScore(midi, { ...choice, ...range });
  const edits = draftFor(choice).edits;
  if (!edits.size) return score;
  const notes = score.notes.filter(note => !edits.has(note.id));
  for (const [id, patch] of edits) {
    if (!patch) continue;
    const position = patch.time - score.start;
    const time = Math.max(0, position);
    const duration = Math.min(score.duration, position + patch.duration) - time;
    if (duration > 0) notes.push({ ...patch, id, time, duration });
  }
  return { ...score, notes: notes.sort((a, b) => a.time - b.time || b.pitch - a.pitch) };
}

async function fromLibrary(entry) {
  const audio = await audioContext();
  const variants = await Promise.all(entry.files.map(async ([file, root]) => ({
    ...prepareSample(audio, await audio.decodeAudioData(await assetData(file)), entry.name), root,
  })));
  return { ...variants[Math.floor(variants.length / 2)], variants, role: entry.role, cuts: [0, 100] };
}

function presetLibrary(choice) {
  if (choice.kit) return songKits[choice.kit];
  if (choice.separateParts) return violinNames.map(name => ({ ...violinLibrary, name }));
  return choice.profile === 'ballad' ? [library[0], library[3], library[2]] : library.slice(0, DEFAULT_TRACK_COUNT);
}

function presetSampleName(index) {
  return presetLibrary(scoreChoice)[index]?.name;
}

function loadPresetSamples(choice) {
  const entries = presetLibrary(choice);
  const decoded = new Map();
  return Promise.all(channels.map(async (_, index) => {
    const entry = entries[index];
    if (!entry) return null;
    if (!decoded.has(entry.files)) decoded.set(entry.files, fromLibrary(entry));
    return { ...await decoded.get(entry.files), name: entry.name, cuts: [0, 100] };
  }));
}

async function addSampleToTrack(index, sample) {
  if (scoreChoice.sampleSounds && canLoadSampleSounds() && index >= presetLibrary(scoreChoice).length) {
    const preset = await loadPresetSamples(scoreChoice);
    preset.forEach((take, track) => { samples[track] = take; });
  }
  leaveCanonDemo();
  samples[index] = sample;
  clearResult();
}

async function audioContext() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) throw new Error('需要支持 Web Audio 的浏览器，例如 Chrome、Edge 或 Safari。');
  context ??= new Audio();
  if (context.state === 'suspended') await context.resume();
  return context;
}

function status(message = '', error = false) {
  const element = byId('status');
  element.textContent = message;
  element.hidden = !message;
  element.dataset.error = error;
}

function clearResult() {
  clearArrangementComparison();
  if (!lastMix) return;
  endMixRecording();
  player.pause();
  lastMix = null;
  player.load(null);
  timeline.showScore(null);
  byId('result').hidden = true;
  byId('output-summary').textContent = '素材或曲子已更新，可以重新生成演奏。';
  byId('master-meter').value = 0;
  for (const button of byId('inspector-tracks').querySelectorAll('.stem')) button.disabled = true;
}

function stopPreview() {
  if (samplePreview) {
    samplePreview.stop();
    samplePreview = null;
  }
}

function resetMix(sample) {
  return { ...sample, role: 'auto', cuts: [0, 100] };
}

function cutSample(sample) {
  const [left, right] = sample.cuts ?? [0, 100];
  if (left === 0 && right === 100) return sample;
  const from = Math.round(sample.buffer.length * left / 100);
  const to = Math.round(sample.buffer.length * right / 100);
  const data = sample.buffer.getChannelData(0).subarray(from, to);
  if (data.length < sample.buffer.sampleRate * .014) throw new Error('裁剪后的声音过短，请延长选区。');
  const buffer = context.createBuffer(1, data.length, sample.buffer.sampleRate);
  const fade = Math.min(140, buffer.length / 2);
  buffer.copyToChannel(data.map((value, index) => value * Math.min(1, index / fade, (data.length - index - 1) / fade)), 0);
  return { ...sample, buffer, variants: null };
}

const timeline = createTimeline({
  onEdit() { if (starterCanon) leaveCanonDemo(); clearResult(); updateView(); },
  onSeek(time) {
    if (comparisonRun && comparison.timelineRange) {
      const relative = time - comparison.timelineRange.start;
      if (relative >= 0 && relative < comparison.duration) seekComparison(relative / comparison.duration * 1000);
      else pauseArrangementComparison();
    }
    if (lastMix) player.currentTime = Math.min(time, player.duration);
    else automationEditor.tick(time);
  },
  onMarker(index) { byId('marker-list').value = index; },
  onEffects(index) {
    const rack = mixerViews[index].panel.querySelector('.track-effects');
    rack.open = true;
    rack.querySelector('summary').focus({ preventScroll: true });
    if (innerWidth <= 940) rack.scrollIntoView({ block: 'nearest' });
  },
  onAutomation(index) {
    if (automationVisible && automationEditor.selection().track === index) {
      automationVisible = false;
      syncAutomationPlacement();
    } else openAutomation(index);
  },
  onSelection: updateInspector,
  onToggle: toggleTrack,
  getTrackState(index) {
    return { ...channels[index], disabled: busy || Boolean(capture)
      || !(samples[index] || canLoadSampleSounds() || timeline.hasTrack(index)) };
  },
  message: status,
  getTrackName(index) {
    const name = samples[index]?.name ?? (canLoadSampleSounds() ? presetSampleName(index) ?? '' : '');
    return name ? `${index + 1} · ${name}` : mixChannelName(index);
  },
  getSample: index => samples[index] ? cutSample(samples[index]) : null,
  isLocked: () => busy || Boolean(capture),
  getSongLength: () => byId('include-score').checked ? editableScore?.duration ?? 0 : 0,
});

const slotViews = samples.map((_, index) => {
  const fragment = byId('slot-template').content.cloneNode(true);
  const card = fragment.querySelector('.slot');
  const name = card.querySelector('h3');
  const description = card.querySelector('p');
  const record = card.querySelector('.record');
  const preview = card.querySelector('.preview');
  const importAudio = card.querySelector('.import-audio');
  const addClip = card.querySelector('.add-clip');
  const remove = card.querySelector('.clear');
  const input = card.querySelector('.file-input');
  const mix = card.querySelector('.slot-mix');
  const shape = card.querySelector('canvas');
  const role = card.querySelector('.role');
  const part = card.querySelector('.source-part');
  const trim = card.querySelector('.trim');
  const cuts = [card.querySelector('.trim-start'), card.querySelector('.trim-end')];
  role.setAttribute('aria-label', `轨道 ${index + 1} 角色`);
  part.setAttribute('aria-label', `轨道 ${index + 1} 跟随曲谱声部`);
  cuts[0].setAttribute('aria-label', `轨道 ${index + 1} 裁剪起点`);
  cuts[1].setAttribute('aria-label', `轨道 ${index + 1} 裁剪终点`);
  record.addEventListener('click', () => capture ? endRecording() : startRecording(index));
  importAudio.addEventListener('click', () => input.click());
  addClip.setAttribute('aria-label', `将声音 ${index + 1} 加到时间线`);
  addClip.draggable = true;
  addClip.addEventListener('click', () => {
    try { timeline.insert(cutSample(samples[index]), undefined, index); }
    catch (error) { status(error.message, true); }
  });
  addClip.addEventListener('dragstart', event => timeline.setSourceDrag(event, index));
  input.addEventListener('change', () => {
    const file = input.files[0];
    input.value = '';
    if (file) loadRecording(index, file, file.name.replace(/\.[^.]+$/, ''), true);
  });
  preview.addEventListener('click', async () => {
    try {
      const audio = await audioContext();
      player.pause();
      pauseArrangementComparison();
      stopPreview();
      const source = audio.createBufferSource();
      source.buffer = cutSample(samples[index]).buffer;
      source.connect(audio.destination);
      source.start();
      samplePreview = source;
      source.onended = () => { if (samplePreview === source) samplePreview = null; };
    } catch (error) { status(error.message, true); }
  });
  remove.addEventListener('click', () => {
    stopPreview();
    samples[index] = null;
    clearResult();
    status(`已移除声音 ${index + 1}。`);
    updateView();
  });
  role.addEventListener('change', () => {
    samples[index].role = role.value;
    delete samples[index].arrangerRhythm;
    clearResult();
    status();
  });
  part.addEventListener('change', () => {
    channels[index].sourcePart = part.value === '' ? null : Number(part.value);
    clearResult();
    status();
    updateView();
  });
  cuts.forEach((slider, end) => slider.addEventListener('input', () => {
    const point = Number(slider.value);
    const sample = samples[index];
    const minSpan = Math.min(100, Math.max(3, Math.ceil(.02 * 100 / sample.buffer.duration)));
    sample.cuts[end] = end ? Math.max(point, sample.cuts[0] + minSpan) : Math.min(point, sample.cuts[1] - minSpan);
    clearResult();
    status();
    updateView();
  }));
  byId('slots').append(fragment);
  return { card, name, description, record, preview, importAudio, addClip, remove, mix, shape, trim, role, part, cuts };
});

const mixerViews = samples.map((_, index) => {
  const fragment = byId('mixer-template').content.cloneNode(true);
  const panel = fragment.querySelector('.channel');
  const title = panel.querySelector('h3');
  const specs = [
    ['.volume', 'level', '音量', 0, 125, 100], ['.pan', 'pan', '声像', -100, 100, 100],
    ['.pitch', 'shift', '移调', -24, 24, 1], ['.offset', 'offset', '错位', -1000, 1000, 1],
    ['.fade-in', 'fadeIn', '淡入', 0, 8, 1], ['.fade-out', 'fadeOut', '淡出', 0, 8, 1],
  ];
  const controls = specs.map(([selector, property, label, min, max, scale]) => {
    const input = panel.querySelector(selector);
    const output = input.nextElementSibling;
    input.setAttribute('aria-label', `轨道 ${index + 1} ${label}`);
    input.addEventListener(input.type === 'range' ? 'input' : 'change', () => {
      if (!Number.isFinite(input.valueAsNumber)) { updateMixer(); return; }
      updateTrackControl(index, property, bounded(input.valueAsNumber, min, max) / scale);
    });
    return { input, output, property, scale };
  });
  const toggles = ['mute', 'solo'].map((property, position) => {
    const button = panel.querySelector(`.${property}`);
    button.setAttribute('aria-label', `轨道 ${index + 1} ${position ? '独听' : '静音'}`);
    button.addEventListener('click', () => toggleTrack(index, property));
    return { button, property };
  });
  const stem = panel.querySelector('.stem');
  stem.setAttribute('aria-label', `导出轨道 ${index + 1} WAV`);
  stem.addEventListener('click', () => exportStem(index));
  configureEffectPicker(panel, index);
  panel.querySelector('.track-effects').open = true;
  const routing = makeRouteRow(index, true);
  panel.append(routing.row);
  byId('inspector-tracks').append(fragment);
  return { panel, title, controls, toggles, stem, routing };
});

function makeRouteRow(index, inInspector = false) {
  const settings = channels[index];
  const fragment = byId('route-template').content.cloneNode(true);
  const row = fragment.querySelector('.route-row');
  const title = fragment.querySelector('span');
  const output = fragment.querySelector('.route-output');
  const send = fragment.querySelector('.route-send');
  const level = fragment.querySelector('output');
  const name = inInspector ? `检查器 ${mixChannelName(index)}` : mixChannelName(index);
  title.textContent = name;
  output.setAttribute('aria-label', `${name} 输出去向`);
  send.setAttribute('aria-label', `${name} 发送量`);
  output.addEventListener('change', () => updateTrackControl(index, 'output', output.value));
  send.addEventListener('input', () => updateTrackControl(index, 'send', send.valueAsNumber / 100));
  if (inInspector) {
    row.classList.add('inspector-route');
    title.textContent = '路由';
    send.parentElement.prepend('发送');
  }
  return { row, title, output, send, level };
}

const routeViews = channels.map((_, index) => {
  const view = makeRouteRow(index);
  byId('routing-table').append(view.row);
  return view;
});

const faderViews = channels.map((_, index) => {
  const panel = document.createElement('section');
  panel.className = 'channel mixer-strip';
  panel.innerHTML = '<button type="button" class="text-button mixer-track-name"></button><div class="mixer-strip-body"><meter min="0" max="1" value="0"></meter><input type="range" min="0" max="125" value="100"></div><output></output><div class="channel-switches"><button type="button" class="rail-effects">M</button><button type="button" class="rail-effects">S</button></div>';
  const title = panel.querySelector('.mixer-track-name');
  const input = panel.querySelector('input');
  const meter = panel.querySelector('meter');
  const level = panel.querySelector('output');
  title.addEventListener('click', () => timeline.selectTrack(index));
  input.setAttribute('aria-label', `混音台轨道 ${index + 1} 音量`);
  meter.setAttribute('aria-label', `混音台轨道 ${index + 1} 电平`);
  input.addEventListener('input', () => updateTrackControl(index, 'level', input.valueAsNumber / 100));
  const toggles = [...panel.querySelectorAll('.rail-effects')].map((button, i) => {
    const property = i === 0 ? 'mute' : 'solo';
    button.setAttribute('aria-label', `混音台轨道 ${index + 1} ${i === 0 ? '静音' : '独听'}`);
    button.addEventListener('click', () => toggleTrack(index, property));
    return { button, property };
  });
  byId('mixer').append(panel);
  return { panel, title, input, meter, level, toggles };
});

const busViews = Object.fromEntries(Object.entries(buses).map(([id, settings]) => {
  const fragment = byId('bus-template').content.cloneNode(true);
  const panel = fragment.querySelector('.channel');
  const fader = panel.querySelector('.bus-fader');
  const meter = panel.querySelector('meter');
  const level = panel.querySelector('output');
  const name = mixChannelName(id);
  panel.querySelector('h3').textContent = name;
  panel.querySelector('.bus-destination').textContent = id === 'master' ? '监听与混音' : '送入主输出';
  fader.setAttribute('aria-label', `${name} 音量`);
  meter.setAttribute('aria-label', `${name}电平`);
  panel.append(byId('mixer-template').content.querySelector('.track-effects').cloneNode(true));
  fader.addEventListener('input', () => {
    settings.level = fader.valueAsNumber / 100;
    level.textContent = `${fader.value}%`;
    updateLiveMix();
  });
  configureEffectPicker(panel, id);
  byId('bus-grid').append(fragment);
  return [id, { panel, fader, level, meter }];
}));
for (const id of Object.keys(busViews)) drawEffects(id);

const automationEditor = createAutomationEditor({
  settingsFor: mixSettings,
  getDuration() {
    return lastMix?.arrangement.duration ?? Math.max(0, editableScore?.duration ?? 0,
      ...timeline.getClips().map(clip => clip.start + clip.duration));
  },
  getInlineDuration: () => timeline.duration(),
  getCursor: () => lastMix ? player.currentTime : timeline.cursor(),
  isLocked: () => busy || Boolean(capture),
  onEdit() { updateLiveMix(); updateMixer(); },
  onChannel: syncAutomationPlacement,
});

function syncAutomationPlacement() {
  const track = automationEditor.selection().track;
  const inline = automationVisible && typeof track === 'number';
  const graph = byId('automation-graph');
  if (!inline && graph.parentElement !== byId('automation-graph-home')) byId('automation-graph-home').append(graph);
  timeline.showAutomation(inline ? track : undefined, graph);
  graph.classList.toggle('inline-graph', inline);
  byId('automation-view').hidden = !automationVisible;
  byId('show-automation').setAttribute('aria-expanded', automationVisible);
  automationEditor.setInline(inline);
}

function openAutomation(id, key) {
  automationVisible = true;
  automationEditor.select(id, key);
  syncAutomationPlacement();
}

byId('show-automation').addEventListener('click', () => { automationVisible = !automationVisible; syncAutomationPlacement(); });

const dockPanels = { piano: 'piano-view', wave: 'wave-editor', mix: 'routing-view' };
function showDock(tab, scroll = false) {
  for (const [key, panel] of Object.entries(dockPanels)) {
    byId(panel).hidden = key !== tab;
    byId(`dock-${key}`).setAttribute('aria-pressed', key === tab);
  }
  setDockCollapsed(false);
  if (scroll) byId('editor-dock').scrollIntoView({ block: 'nearest' });
}

function setDockCollapsed(collapsed) {
  byId('dock-content').hidden = collapsed;
  byId('dock-collapse').textContent = collapsed ? '展开面板' : '收起面板';
  byId('dock-collapse').setAttribute('aria-expanded', !collapsed);
}

for (const tab of Object.keys(dockPanels)) byId(`dock-${tab}`).addEventListener('click', () => showDock(tab));
byId('dock-collapse').addEventListener('click', () => setDockCollapsed(!byId('dock-content').hidden));
byId('show-routing').addEventListener('click', () => showDock('mix', true));
byId('show-wave-editor').addEventListener('click', () => showDock('wave', true));

function updateInspector(index, clips) {
  const clipSelected = clips.length === 1;
  for (const [i, view] of mixerViews.entries()) view.panel.hidden = i !== index || clipSelected;
  for (const [i, view] of faderViews.entries()) view.panel.classList.toggle('selected-strip', index === i);
  byId('inspector-title').textContent = clipSelected ? '片段检查器' : '轨道检查器';
}

function updateTrackControl(index, property, value) {
  channels[index][property] = value;
  if (['level', 'pan', 'output', 'send'].includes(property)) updateLiveMix();
  else clearResult();
  status();
  updateMixer();
}

function toggleTrack(index, property) {
  const settings = channels[index];
  settings[property] = !settings[property];
  if (byId('render-mode').value === 'solo') clearResult();
  else updateLiveMix();
  status();
  updateMixer();
}

function configureEffectPicker(panel, index) {
  const select = panel.querySelector('.effect-type');
  const add = panel.querySelector('.add-effect');
  const name = mixChannelName(index);
  select.setAttribute('aria-label', `${name} 效果器类型`);
  add.setAttribute('aria-label', `${name} 添加效果器`);
  for (const [key, { name }] of Object.entries(effectCatalog)) {
    const option = document.createElement('option');
    option.value = key;
    option.textContent = name;
    select.append(option);
  }
  add.addEventListener('click', () => {
    const settings = mixSettings(index);
    if (settings.effects.length >= 8) return;
    settings.effects.push(createEffect(select.value));
    updateLiveEffects(index);
    drawEffects(index);
    updateMixer();
    automationEditor.refresh();
    status(`${name}已添加${effectCatalog[select.value].name}。`);
  });
}

function drawEffects(index) {
  const panel = typeof index === 'number' ? mixerViews[index].panel : busViews[index].panel;
  const list = panel.querySelector('.effects-list');
  const settings = mixSettings(index);
  const chain = settings.effects;
  const trackLabel = mixChannelName(index);
  panel.querySelector('.track-effects summary span').textContent = chain.length ? `· ${chain.length}` : '';
  list.replaceChildren();
  for (const [position, effect] of chain.entries()) {
    const desc = effectCatalog[effect.type];
    const rack = document.createElement('section');
    rack.className = 'insert-effect';
    rack.dataset.bypass = effect.bypass;
    const header = document.createElement('div');
    header.className = 'effect-head';
    const name = document.createElement('strong');
    name.textContent = desc.name;
    header.append(name);
    for (const [text, label, disabled, change] of [
      [effect.bypass ? '启用' : '旁路', `${desc.name}旁路开关`, false, () => { effect.bypass = !effect.bypass; }],
      ['↑', `上移${desc.name}`, position === 0, () => { [chain[position - 1], chain[position]] = [effect, chain[position - 1]]; }],
      ['↓', `下移${desc.name}`, position === chain.length - 1, () => { [chain[position], chain[position + 1]] = [chain[position + 1], effect]; }],
      ['移除', `移除${desc.name}`, false, () => {
        chain.splice(position, 1);
        for (const [key] of desc.params) delete settings.automation[`fx:${effect.id}:${key}`];
      }],
    ]) {
      const button = document.createElement('button');
      button.className = 'text-button';
      button.type = 'button';
      button.textContent = text;
      button.setAttribute('aria-label', `${trackLabel} ${label}`);
      if (label.endsWith('旁路开关')) button.setAttribute('aria-pressed', effect.bypass);
      if (disabled) button.dataset.fixedDisabled = 'true';
      button.addEventListener('click', () => { change(); updateLiveEffects(index); drawEffects(index); updateMixer(); automationEditor.refresh(); status(); });
      header.append(button);
    }
    const parameters = document.createElement('div');
    parameters.className = 'effect-parameters';
    for (const [id, label, min, max, step] of desc.params) {
      const row = document.createElement('div');
      row.className = 'effect-param';
      const caption = document.createElement('span');
      caption.textContent = label;
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = min; slider.max = max; slider.step = step; slider.value = effect.values[id];
      slider.setAttribute('aria-label', `${trackLabel} ${desc.name} ${label}滑块`);
      const input = document.createElement('input');
      input.type = 'number';
      input.setAttribute('aria-label', `${trackLabel} ${desc.name} ${label}`);
      input.min = min; input.max = max; input.step = step; input.value = effect.values[id];
      function changeValue(control) {
        if (!Number.isFinite(control.valueAsNumber)) return;
        const value = bounded(control.valueAsNumber, min, max);
        effect.values[id] = value;
        if (control === slider) input.value = value;
        else slider.value = value;
        updateLiveEffects(index, { index: position, key: id, value });
      }
      slider.addEventListener('input', () => changeValue(slider));
      input.addEventListener('input', () => changeValue(input));
      input.addEventListener('change', () => { input.value = effect.values[id]; });
      row.append(caption, slider, input);
      if (isAutomatableEffect(effect.type, id)) {
        const write = document.createElement('button');
        write.type = 'button';
        write.className = 'text-button effect-automation';
        write.textContent = '写自动化';
        write.setAttribute('aria-label', `${trackLabel} ${desc.name} ${label} 写自动化`);
        write.addEventListener('click', () => {
          openAutomation(index, `fx:${effect.id}:${id}`);
          byId('automation-graph').scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
        row.append(write);
      }
      parameters.append(row);
    }
    rack.append(header, parameters);
    list.append(rack);
  }
}

function updateLiveEffects(index, parameter) {
  updateLiveMix({ id: index, parameter });
}

function updateLiveMix(effectChange) {
  clearArrangementComparison();
  player.setMix(channels, buses, effectChange);
  automationEditor.refreshValue();
  if (lastMix) refreshTransport();
}

function hasRenderedTrack(arrangement, index) {
  return arrangement?.notes.some(note => note.sample.trackId === index) || arrangement?.clips?.some(clip => clip.trackId === index);
}

function updateMixer() {
  const useSampleSounds = canLoadSampleSounds();
  for (const [index, view] of mixerViews.entries()) {
    const sample = samples[index];
    const settings = channels[index];
    const used = Boolean(sample) || timeline.hasTrack(index) || (useSampleSounds && Boolean(presetSampleName(index)));
    const disabled = busy || Boolean(capture);
    view.panel.dataset.empty = !used;
    view.title.textContent = sample?.name ?? (useSampleSounds ? presetSampleName(index) : null) ?? mixChannelName(index);
    for (const { input, output, property, scale } of view.controls) {
      input.disabled = disabled || !used;
      input.value = settings[property] * scale;
      if (!output) continue;
      if (settings.automation[property]?.length) output.textContent = '自动化';
      else if (property === 'level') output.textContent = `${Math.round(Number(input.value))}%`;
      else if (property === 'pan') output.textContent = Number(input.value) === 0 ? '居中' : `${Number(input.value) < 0 ? '左' : '右'} ${Math.abs(Number(input.value))}`;
    }
    for (const { button, property } of view.toggles) {
      button.disabled = disabled || !used;
      button.setAttribute('aria-pressed', Boolean(settings[property]));
    }
    view.stem.disabled = disabled || exporting || !hasRenderedTrack(lastMix?.arrangement, index);
    for (const control of view.panel.querySelectorAll('.track-effects input, .track-effects select, .track-effects button')) {
      control.disabled = disabled || control.dataset.fixedDisabled === 'true' || (control.classList.contains('add-effect') && settings.effects.length >= 8);
    }
    const fader = faderViews[index];
    fader.title.textContent = view.title.textContent;
    fader.input.value = settings.level * 100;
    fader.input.disabled = disabled || !used;
    fader.level.textContent = settings.automation.level?.length ? '自动化' : `${Math.round(settings.level * 100)}%`;
    for (const { button, property } of fader.toggles) {
      button.disabled = disabled || !used;
      button.setAttribute('aria-pressed', settings[property]);
    }
  }
  for (const [id, view] of Object.entries(busViews)) {
    const settings = buses[id];
    view.fader.value = settings.level * 100;
    view.level.textContent = settings.automation.level?.length ? '自动化' : `${Math.round(settings.level * 100)}%`;
    for (const control of view.panel.querySelectorAll('input, select, button')) {
      control.disabled = busy || Boolean(capture) || control.dataset.fixedDisabled === 'true'
        || (control.classList.contains('add-effect') && settings.effects.length >= 8);
    }
  }
  for (const [index, view] of routeViews.entries()) {
    view.title.textContent = samples[index]?.name ?? (useSampleSounds ? presetSampleName(index) : null) ?? mixChannelName(index);
    for (const route of [view, mixerViews[index].routing]) {
      route.output.value = channels[index].output;
      route.send.value = channels[index].send * 100;
      route.level.textContent = channels[index].automation.send?.length ? '自动化' : `${Math.round(channels[index].send * 100)}%`;
      route.output.disabled = route.send.disabled = busy || Boolean(capture);
    }
  }
  timeline.refreshTrackButtons();
  byId('reset-mix').disabled = busy || Boolean(capture) || (!samples.some(Boolean) && !timeline.getClips().length);
}

byId('reset-mix').addEventListener('click', () => {
  leaveCanonDemo();
  for (const settings of channels) Object.assign(settings, mixDefaults, { automation: {} });
  for (const bus of Object.values(buses)) { bus.level = 1; bus.automation = {}; }
  clearResult();
  updateView();
  status('混音设置已重置。');
});

byId('add-track').addEventListener('click', () => {
  requestedTrackCount = Math.min(MAX_TRACK_COUNT, visibleTrackCount + 1);
  updateView();
});

function updateView() {
  const count = samples.filter(Boolean).length;
  const available = Boolean(scoreChoice.file || scoreChoice.midi);
  const starter = canLoadSampleSounds();
  const presetCount = starter ? presetLibrary(scoreChoice).length : 0;
  visibleTrackCount = Math.max(requestedTrackCount, presetCount, samples.findLastIndex(Boolean) + 1,
    ...timeline.getClips().map(clip => clip.track + 1));
  timeline.showTracks(visibleTrackCount);
  automationEditor.showTracks(visibleTrackCount);
  byId('add-track').disabled = busy || Boolean(capture) || visibleTrackCount === MAX_TRACK_COUNT;
  byId('counter').textContent = starter ? `${presetCount} 轨待播` : `${count} / ${visibleTrackCount} 轨`;
  slotViews.forEach((view, index) => {
    const sample = samples[index];
    const active = capture?.index === index;
    const recording = active && capture.recorder?.state === 'recording';
    view.card.hidden = routeViews[index].row.hidden = faderViews[index].panel.hidden = index >= visibleTrackCount;
    view.card.dataset.state = active ? 'recording' : sample ? 'ready' : 'empty';
    view.name.textContent = sample?.name ?? (starter ? presetSampleName(index) : null) ?? `声音 ${index + 1}`;
    view.description.textContent = active ? (recording ? '录音中 · 最长 6 秒' : '正在准备麦克风或处理录音')
      : sample ? `${sample.buffer.duration.toFixed(2)} 秒 · ${sample.root === null ? '共振音色' : `基准音 ${noteName(sample.root)}`}${sample.origin >= .5 ? ` · 原文件 ${sample.origin.toFixed(1)} 秒处` : ''}`
        : index < presetCount ? '示例采样 · 试听时载入' : '从麦克风录一段，或上传音频';
    view.record.textContent = recording ? '停止' : sample ? '重录' : '录音';
    view.record.dataset.recording = Boolean(recording);
    view.record.disabled = busy || (Boolean(capture) && !recording);
    view.record.setAttribute('aria-label', recording ? '停止录音' : `${sample ? '重录' : '录音'} ${index + 1}`);
    view.importAudio.disabled = view.remove.disabled = view.preview.disabled = busy || Boolean(capture);
    view.importAudio.setAttribute('aria-label', `上传声音 ${index + 1}`);
    view.preview.setAttribute('aria-label', `试听声音 ${index + 1}`);
    view.remove.setAttribute('aria-label', `移除声音 ${index + 1}`);
    view.preview.hidden = view.remove.hidden = view.addClip.hidden = !sample;
    view.addClip.disabled = busy || Boolean(capture) || !sample;
    view.mix.hidden = view.trim.hidden = !sample;
    const separate = byId('include-score').checked && scoreChoice.separateParts;
    view.part.parentElement.hidden = !separate || Boolean(sample?.arrangerRhythm || sample?.arrangerLayer);
    view.role.parentElement.hidden = Boolean(separate && !sample?.arrangerRhythm && !sample?.arrangerLayer);
    if (sample) {
      view.role.value = sample.role;
      view.part.value = channels[index].sourcePart ?? '';
      view.cuts.forEach((slider, end) => {
        slider.value = sample.cuts[end];
        slider.nextElementSibling.textContent = `${(Number(slider.value) * sample.buffer.duration / 100).toFixed(2)} 秒`;
        slider.disabled = busy || Boolean(capture);
      });
      view.part.disabled = view.role.disabled = busy || Boolean(capture);
      showWave(sample.buffer, view.shape, getComputedStyle(view.card).getPropertyValue('--track').trim(), sample.cuts);
    }
  });
  const clipCount = timeline.getClips().length;
  const includeScore = byId('include-score').checked;
  const projectTitle = byId('transport-project');
  projectTitle.textContent = workspaceFile || (includeScore ? scoreChoice.name : '音频工程');
  projectTitle.title = projectTitle.textContent;
  byId('canon-demo').hidden = !canonDemo || !includeScore || scoreChoice.id !== 'canon';
  byId('generate').disabled = (!clipCount && !(includeScore && (count || starter) && available)) || busy || Boolean(capture);
  byId('timeline-play').disabled = byId('generate').disabled;
  byId('timeline-stop').disabled = !lastMix || Boolean(capture);
  byId('download').disabled = !lastMix || exporting;
  byId('include-score').disabled = busy || Boolean(capture);
  byId('export-project').disabled = !lastMix || exporting || busy || Boolean(capture);
  byId('open-project').disabled = busy || Boolean(capture) || Boolean(mixRecording);
  byId('save-project').disabled = busy || Boolean(capture) || (!starter && !count && !clipCount);
  byId('print-arrangement').disabled = !lastMix?.midi?.notes.length || Boolean(mixRecording) || busy || Boolean(capture);
  byId('record-mix').disabled = !mixRecording && (!lastMix || busy || Boolean(capture) || !window.MediaRecorder || !context?.createMediaStreamDestination);
  byId('demo').disabled = byId('import-midi').disabled = busy || Boolean(capture);
  for (const input of document.querySelectorAll('#tracks input, #tracks button, #sample-bank button, .render-options input, .render-options select')) input.disabled = busy || Boolean(capture);
  for (const control of document.querySelectorAll('.segment-tools input, .segment-tools select, .segment-tools button, .note-editor input, .note-editor button, .note-actions button')) control.disabled = busy || Boolean(capture);
  byId('undo-note').disabled = busy || Boolean(capture) || !draftFor().history.length;
  if (!lastMix) {
    byId('output-summary').textContent = starter ? `已选 ${scoreChoice.name}。点顶部「试听」开始。`
      : clipCount ? `时间线有 ${clipCount} 个音频片段${includeScore && count ? ` · 与《${scoreChoice.name}》一同混音` : ''}。`
      : count ? `已选 ${scoreChoice.name} · ${count} 种声音。按「生成演奏」输出音频。` : '加入声音来演奏曲谱，也可以直接剪辑音频。';
  }
  updateMixer();
  timeline.refresh();
  automationEditor.refresh();
  updateArrangerUI();
}

function populateScores() {
  byId('tracks').replaceChildren();
  for (const item of [...builtIn, ...(importedScore ? [importedScore] : [])]) {
    if (item.legacy && scoreChoice.id !== item.id) continue;
    const row = document.createElement('div');
    row.className = 'score-row';
    const track = document.createElement('label');
    track.className = 'track';
    const info = document.createElement('span');
    const title = document.createElement('strong');
    const subtitle = document.createElement('small');
    title.textContent = item.name;
    subtitle.textContent = item.subtitle;
    info.append(title, subtitle);
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'score';
    input.value = item.id;
    input.checked = scoreChoice.id === item.id;
    input.addEventListener('change', () => {
      const fresh = starterCanon && !samples.some(Boolean) && !timeline.getClips().length;
      if (item.sampleSounds && automaticSamples && !timeline.getClips().length
        && samples.every((sample, index) => sample === automaticSamples[index].sample &&
          sample?.role === automaticSamples[index].role &&
          (!sample || sample.cuts[0] === 0 && sample.cuts[1] === 100))) {
        samples.fill(null);
        automaticSamples = null;
      }
      if (item.id !== 'canon') leaveCanonDemo();
      if (fresh && item.id === 'canon-full') [-.36, .06, .36].forEach((pan, index) => { channels[index].pan = pan; });
      scoreChoice = item;
      for (const channel of channels) channel.sourcePart = null;
      selectedNote = null;
      editCursor = 0;
      clearResult();
      status();
      arrangerNotice();
      updateView();
      previewScore();
    });
    track.append(info, input);
    row.append(track);
    byId('tracks').append(row);
  }
}

async function decodeSound(audio, blob) {
  if (blob.size > 32 * 1024 * 1024) throw new Error('每个音频文件最多 32 MB。');
  try { return await audio.decodeAudioData(await blob.arrayBuffer()); }
  catch { throw new Error('无法读取这段音频，可试 WAV、MP3 或其他浏览器支持的格式。'); }
}

async function loadRecording(index, blob, label, uploaded = false) {
  if (busy || capture) return;
  busy = true;
  updateView();
  try {
    const audio = await audioContext();
    const buffer = await decodeSound(audio, blob);
    await addSampleToTrack(index, resetMix(prepareSample(audio, buffer, label, { findTake: uploaded })));
    status(`声音 ${index + 1} 已就绪。`);
  } catch (error) { status(error.message, true); }
  finally { busy = false; updateView(); }
}

function soundFeedback(message, error = false) {
  const output = byId('sound-feedback');
  output.textContent = message;
  output.hidden = !message;
  output.dataset.error = error;
}

async function importSounds(files) {
  if (busy || capture || !files.length) return;
  const vacant = samples.flatMap((sample, index) => sample ? [] : [index]);
  if (!vacant.length) { soundFeedback('素材轨已满。移除一条声音后可以继续上传。', true); return; }
  busy = true;
  updateView();
  soundFeedback('正在识别声音和寻找有效起音…');
  const rejected = [];
  let loaded = 0;
  try {
    const audio = await audioContext();
    for (const file of files) {
      if (loaded >= vacant.length) { rejected.push(`另有 ${files.length - loaded - rejected.length} 个文件超出空轨数量`); break; }
      try {
        const buffer = await decodeSound(audio, file);
        const name = (file.name.replace(/\.[^.]+$/, '').trim() || '上传的声音').slice(0, 100);
        const take = resetMix(prepareSample(audio, buffer, name, { findTake: true }));
        if (!loaded) leaveCanonDemo();
        const index = vacant[loaded++];
        samples[index] = take;
        channels[index].sourcePart = null;
      } catch (error) { rejected.push(`${file.name} · ${error.message}`); }
    }
    if (loaded) {
      clearResult();
      const score = await scoreFor(scoreChoice).catch(() => null);
      if (score) assignArrangement(score, vacant.slice(0, loaded));
    }
    const message = [`已添加 ${loaded} 个音源`, ...rejected].join('。');
    soundFeedback(message, !loaded);
    arrangerNotice(message, !loaded);
  } catch (error) { soundFeedback(error.message, true); }
  finally { busy = false; updateView(); }
}

const soundUpload = byId('sound-upload');
soundUpload.addEventListener('click', () => byId('sound-files').click());
byId('arranger-upload').addEventListener('click', () => byId('sound-files').click());
byId('sound-files').addEventListener('change', event => {
  const files = [...event.target.files];
  event.target.value = '';
  importSounds(files);
});
const soundPanel = soundUpload.closest('.sound-panel');
soundPanel.addEventListener('dragenter', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  soundDropDepth++;
  soundUpload.dataset.drop = 'true';
});
soundPanel.addEventListener('dragleave', () => {
  soundDropDepth = Math.max(0, soundDropDepth - 1);
  soundUpload.dataset.drop = String(soundDropDepth > 0);
});
soundPanel.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = busy || capture ? 'none' : 'copy';
});
soundPanel.addEventListener('drop', event => {
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  soundDropDepth = 0;
  soundUpload.dataset.drop = 'false';
  importSounds([...event.dataTransfer.files]);
});

function releaseCapture(job) {
  clearTimeout(job.timer);
  job.stream?.getTracks().forEach(track => track.stop());
  if (capture === job) capture = null;
}

async function startRecording(index) {
  if (busy || capture) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    status('录音需要 HTTPS 或 localhost，也可以上传已有音频。', true);
    return;
  }
  stopPreview();
  player.pause();
  const job = { index, chunks: [] };
  capture = job;
  updateView();
  status('正在请求麦克风权限。');
  try {
    job.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    job.recorder = new MediaRecorder(job.stream);
    job.recorder.ondataavailable = event => { if (event.data.size) job.chunks.push(event.data); };
    job.recorder.onstop = () => {
      releaseCapture(job);
      if (job.failed) { updateView(); return; }
      if (!job.chunks.length) { status('这次没有录到音频，请再试一次。', true); updateView(); return; }
      loadRecording(index, new Blob(job.chunks, { type: job.recorder.mimeType }), `录音 ${index + 1}`);
    };
    job.recorder.onerror = () => {
      job.failed = true;
      releaseCapture(job);
      status('录音中断，请重新录入。', true);
      updateView();
    };
    job.recorder.start();
    job.timer = setTimeout(endRecording, 6000);
    status('正在录音。录好后点「停止」。');
  } catch (error) {
    releaseCapture(job);
    status(error.name === 'NotAllowedError' ? '麦克风权限已关闭。请在浏览器里允许麦克风，或上传录音。' : '未能连接麦克风，请检查输入设备或上传录音。', true);
  }
  updateView();
}

function endRecording() {
  if (capture?.recorder?.state !== 'recording') return;
  capture.recorder.stop();
  status('正在处理录音。');
  updateView();
}

function showWave(buffer, canvas = byId('waveform'), color = '#7460cb', cuts = [0, 100]) {
  const pcm = buffer.getChannelData(0);
  paintWave(canvas, pcm.length, index => pcm[index], color, cuts);
}

function paintWave(canvas, length, sampleAt, color, cuts) {
  const pen = canvas.getContext('2d');
  const { width, height } = canvas;
  const stride = Math.max(1, Math.floor(length / (width / 4)));
  const interval = Math.max(3, Math.floor(stride / 105));
  pen.clearRect(0, 0, width, height);
  for (let x = 0, at = 0; x < width && at < length; x += 4, at += stride) {
    let peak = 0;
    for (let i = at; i < Math.min(length, at + stride); i += interval) peak = Math.max(peak, Math.abs(sampleAt(i)));
    const amplitude = Math.max(1.6, peak * height * .95);
    const percentage = x / width * 100;
    pen.fillStyle = percentage < cuts[0] || percentage > cuts[1] ? '#d7d6e1' : color;
    pen.fillRect(x, (height - amplitude) / 2, 2.4, amplitude);
  }
}

function showLongMixWave(tracks) {
  const solo = tracks.some(track => track.solo && !track.mute);
  const active = tracks.filter(track => !track.mute && (!solo || track.solo))
    .map(track => ({ pcm: track.buffer.getChannelData(0), level: track.level }));
  const length = Math.max(...tracks.map(track => track.buffer.length));
  paintWave(byId('waveform'), length, index => active.reduce((sum, track) => sum + (track.pcm[index] ?? 0) * track.level, 0),
    '#7460cb', [0, 100]);
}

function paintRoll(score, arranged) {
  const canvas = byId('score-roll');
  const pen = canvas.getContext('2d');
  const { width, height } = canvas;
  const notes = score.notes.map(note => ({ ...note, role: score.parts ? note.drum ? 'drums' : note.track ? 'backing' : 'lead'
    : note.backing ? 'backing' : 'lead' }));
  const duration = score.duration;
  const lowest = notes.length ? Math.min(...notes.map(note => note.pitch)) : 48;
  const highest = notes.length ? Math.max(...notes.map(note => note.pitch)) : 84;
  const margin = 26;
  const xAt = time => margin + time / duration * (width - margin - 5);
  const pitchSpan = Math.max(15, highest - lowest);
  const rowHeight = (height - 39) / pitchSpan;
  const yAt = pitch => 20 + (highest - pitch) * rowHeight;
  const hits = [];
  rollLayout = { hits, margin, rowHeight, highest, duration, width };
  pen.fillStyle = '#f3f4fa'; pen.fillRect(0, 0, width, height);
  pen.fillStyle = '#ebedf5'; pen.fillRect(0, 0, margin, height);
  pen.strokeStyle = '#e1e4ef';
  const step = 60 / score.bpm * 4;
  const labelStep = Math.max(1, Math.ceil(duration / step * 24 / (width - margin)));
  pen.font = '12px system-ui, sans-serif';
  for (let i = 0; i * step < duration; i++) {
    const x = xAt(i * step);
    pen.beginPath(); pen.moveTo(x, 15); pen.lineTo(x, height); pen.stroke();
    if (i % labelStep === 0) { pen.fillStyle = '#696d83'; pen.fillText(String(i + 1), x + 3, 13); }
  }
  for (let pitch = Math.ceil(lowest / 12) * 12; pitch < highest; pitch += 12) {
    const y = yAt(pitch);
    pen.beginPath(); pen.moveTo(margin, y + 2); pen.lineTo(width, y + 2); pen.stroke();
    pen.fillStyle = '#696d83'; pen.fillText(noteName(pitch), 3, y + 1);
  }
  const palette = { lead: '#6550ce', backing: '#298671', drums: '#bb725f' };
  const ordered = [...notes.filter(note => note.id !== selectedNote && note.role !== 'lead'),
    ...notes.filter(note => note.id !== selectedNote && note.role === 'lead'), ...notes.filter(note => note.id === selectedNote)];
  for (const note of ordered) {
    pen.fillStyle = palette[note.role] ?? palette.lead;
    const x = xAt(note.time);
    const y = yAt(note.pitch);
    const w = Math.max(2.5, xAt(note.time + note.duration) - x - .5);
    const h = Math.max(3, Math.min(7, rowHeight));
    pen.globalAlpha = .49 + .5 * note.velocity;
    pen.fillRect(x, y, w, h);
    if (note.id === selectedNote) {
      pen.globalAlpha = 1;
      pen.strokeStyle = '#1e183b';
      pen.lineWidth = 1.5;
      pen.strokeRect(x - .5, y - .5, w + 1, h + 1);
    }
    hits.push({ id: note.id, x, y, w, h });
  }
  pen.globalAlpha = 1;
  pen.fillStyle = palette.drums;
  for (const note of arranged?.notes.filter(note => note.role === 'drums') ?? []) {
    const speed = score.duration / arranged.duration;
    pen.fillRect(xAt(note.time * speed), height - 6, 4, 3);
  }
}

async function previewScore() {
  const token = ++scoreRequest;
  const selection = scoreChoice;
  byId('score-strip').hidden = true;
  try {
    const score = await scoreFor(selection);
    if (!score || token !== scoreRequest) return;
    showScore(score);
  } catch (error) { if (token === scoreRequest) status(error.message, true); }
}

const seconds = value => `${Math.floor(value / 60)}:${String(Math.floor(value) % 60).padStart(2, '0')}`;

function showScore(score) {
  editableScore = score;
  const changed = shownScoreChoice !== scoreChoice;
  shownScoreChoice = scoreChoice;
  if (changed) setArrangerRange(scoreChoice.id === 'canon' ? 4 : score.start,
    Math.min(score.start + score.duration, score.start + (scoreChoice.id === 'canon' ? 20 : 16)));
  if (changed) {
    const demoRangeFits = scoreChoice.id === vocalDemoId && score.start <= vocalDemoRange.start
      && score.start + score.duration >= vocalDemoRange.end;
    setVocalRange(demoRangeFits ? vocalDemoRange : { start: score.start, end: Math.min(score.start + score.duration, score.start + 16) });
  }
  for (const [index, view] of slotViews.entries()) {
    view.part.replaceChildren(new Option('自动分配曲谱声部', ''));
    score.parts?.forEach((part, partIndex) => view.part.add(new Option(
      `${partIndex + 1} · ${presetSampleName(partIndex) ?? part.name ?? '曲谱声部'}`, partIndex)));
    view.part.value = channels[index].sourcePart ?? '';
  }
  editCursor = bounded(editCursor, 0, score.duration);
  byId('score-strip-title').textContent = scoreChoice.name;
  byId('score-meta').textContent = `${Math.round(score.bpm)} BPM · 选段 ${seconds(score.duration)} / ${seconds(score.sourceDuration)}`;
  byId('section-start').value = Number(score.start.toFixed(2));
  byId('section-start').max = Math.max(0, score.sourceDuration - .1);
  byId('section-length').value = Number(score.duration.toFixed(2));
  paintRoll(score, lastMix?.midi);
  updateNoteEditor();
  byId('score-strip').hidden = false;
  timeline.refresh();
  refreshTransport();
  updateArrangerUI();
}

async function setSection(range) {
  if (!editableScore || busy || capture) return;
  try {
    const selection = scoreChoice;
    const score = await scoreFor(selection, range);
    if (!score || selection !== scoreChoice || busy || capture) return;
    draftFor(selection).range = range;
    clearResult();
    selectedNote = null;
    editCursor = 0;
    showScore(score);
    status('选段已更新。生成后可以循环播放这段演奏。');
  } catch (error) { status(error.message, true); }
}

byId('apply-section').addEventListener('click', () => {
  if (!editableScore) return;
  const start = byId('section-start').valueAsNumber;
  const length = byId('section-length').valueAsNumber;
  if (!Number.isFinite(start) || !Number.isFinite(length) || start < 0 || start >= editableScore.sourceDuration || length <= 0) {
    status('请输入有效的选段起点和长度。', true);
    return;
  }
  setSection({ start, seconds: Math.min(MAX_PROJECT_SECONDS, length) });
});
byId('reset-section').addEventListener('click', () => setSection(null));

function selected() {
  return editableScore?.notes.find(note => note.id === selectedNote);
}

function updateNoteEditor() {
  const note = selected();
  byId('note-editor').hidden = !note;
  byId('roll-hint').hidden = Boolean(note);
  byId('note-status').textContent = note ? `${noteName(note.pitch)} · ${note.time.toFixed(2)} 秒` : '钢琴卷帘';
  byId('undo-note').disabled = !draftFor().history.length || busy || Boolean(capture);
  if (note) {
    byId('note-pitch').value = note.pitch;
    byId('note-time').value = Number(note.time.toFixed(3));
    byId('note-length').value = Number(note.duration.toFixed(3));
    byId('note-velocity').value = Math.round(note.velocity * 127);
    byId('note-name').textContent = noteName(note.pitch);
  }
}

function chooseNote(id) {
  selectedNote = id;
  if (!editableScore) return;
  paintRoll(editableScore, lastMix?.midi);
  updateNoteEditor();
}

async function editNote(id, change) {
  if (!editableScore || busy || capture) return;
  const draft = draftFor();
  draft.history.push({ id, before: draft.edits.get(id) });
  if (change) {
    const time = bounded(change.time, 0, Math.max(0, editableScore.duration - .027));
    const duration = bounded(change.duration, .025, Math.max(.025, editableScore.duration - time));
    draft.edits.set(id, { ...change, pitch: Math.round(bounded(change.pitch, 0, 127)), time: time + editableScore.start, duration });
  } else draft.edits.set(id, null);
  selectedNote = change ? id : null;
  clearResult();
  status(change ? '音符已更新。' : '音符已删除。');
  await previewScore();
}

function addNote(time = editCursor, pitch = selected()?.pitch ?? 60) {
  const length = Math.min(.5, (editableScore?.duration ?? 1) / 2);
  editNote(`custom:${++noteSequence}`, { pitch, time: snapped(time), duration: length, velocity: .72, track: selected()?.track ?? 0, backing: false, lead: true });
}

function snapped(time) {
  const division = Number(byId('snap').value);
  if (!editableScore || !division) return time;
  const step = 60 / (editableScore.bpm * division);
  return Math.round(time / step) * step;
}

byId('add-note').addEventListener('click', () => addNote());
byId('delete-note').addEventListener('click', () => { if (selected()) editNote(selectedNote, null); });
byId('apply-note').addEventListener('click', () => {
  const note = selected();
  if (!note) return;
  const [pitch, time, duration, velocity] = ['note-pitch', 'note-time', 'note-length', 'note-velocity'].map(id => byId(id).valueAsNumber);
  if (![pitch, time, duration, velocity].every(Number.isFinite) || duration <= 0) { status('请填写有效的音高、位置、时值和力度。', true); return; }
  editNote(selectedNote, { ...note, pitch, time, duration, velocity: bounded(velocity, 1, 127) / 127 });
});
byId('note-pitch').addEventListener('input', event => {
  const pitch = event.target.valueAsNumber;
  byId('note-name').textContent = Number.isFinite(pitch) ? noteName(bounded(pitch, 0, 127)) : '';
});
byId('undo-note').addEventListener('click', () => {
  if (busy || capture) return;
  const draft = draftFor();
  const previous = draft.history.pop();
  if (!previous) return;
  if (previous.before === undefined) draft.edits.delete(previous.id);
  else draft.edits.set(previous.id, previous.before);
  selectedNote = null;
  clearResult();
  status('已撤销上一次音符编辑。');
  previewScore();
});
for (const [id, delta] of [['previous-note', -1], ['next-note', 1]]) {
  byId(id).addEventListener('click', () => {
    const notes = editableScore?.notes ?? [];
    if (!notes.length) return;
    const index = notes.findIndex(note => note.id === selectedNote);
    chooseNote(notes[index === -1 ? 0 : bounded(index + delta, 0, notes.length - 1)].id);
  });
}

byId('import-midi').addEventListener('click', () => byId('midi-file').click());
byId('clip-import').addEventListener('click', () => byId('clip-file').click());
byId('clip-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || busy || capture) return;
  const destination = timeline.currentTrack();
  const cursor = timeline.cursor();
  let buffer;
  busy = true;
  updateView();
  try {
    if (file.size > 32 * 1024 * 1024) throw new Error('请导入不超过 32 MB 的音频。');
    const audio = await audioContext();
    try { buffer = await audio.decodeAudioData(await file.arrayBuffer()); }
    catch { throw new Error('无法读取这个音频文件，请尝试 WAV、MP3 或 M4A。'); }
  } catch (error) { status(error.message, true); }
  finally { busy = false; updateView(); }
  if (buffer) timeline.insert({ name: file.name.replace(/\.[^.]+$/, ''), buffer }, cursor, destination);
});
byId('include-score').addEventListener('change', () => {
  if (!byId('include-score').checked && starterCanon) leaveCanonDemo();
  clearResult();
  updateView();
  status();
});
byId('midi-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  busy = true;
  updateView();
  try {
    if (file.size > 1024 * 1024) throw new Error('请导入不超过 1 MB 的 MIDI。');
    const bytes = await file.arrayBuffer();
    const midi = readMidi(bytes);
    const score = parseScore(midi);
    drafts.delete('imported');
    importedScore = { id: 'imported', name: file.name.replace(/\.[^.]+$/, ''), subtitle: '已导入 MIDI', midi, bytes };
    leaveCanonDemo();
    scoreChoice = importedScore;
    selectedNote = null;
    editCursor = 0;
    clearResult();
    populateScores();
    status(`已导入 ${file.name}${score.truncated ? `，将演奏前 ${MAX_PROJECT_SECONDS / 60} 分钟。` : '。'}`);
    previewScore();
  } catch (error) { status(error.message, true); }
  finally { busy = false; updateView(); }
});

byId('demo').addEventListener('click', async () => {
  if (busy || capture) return;
  busy = true;
  updateView();
  try {
    const empty = presetLibrary(scoreChoice).map((_, index) => index).filter(index => !samples[index]);
    if (!empty.length) { status('这首曲子的示例素材轨已填满。'); return; }
    const examples = await loadPresetSamples(scoreChoice);
    empty.forEach(index => { samples[index] = examples[index]; });
    starterCanon = false;
    clearResult();
    status('已填入真实采样，可以生成演奏。');
  } catch (error) { status(error.message, true); }
  finally { busy = false; updateView(); }
});

for (const asset of [...library, violinLibrary, ...songInstruments]) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = asset.name;
  button.title = asset.description;
  button.addEventListener('click', async () => {
    const reserved = scoreChoice.sampleSounds && canLoadSampleSounds() ? presetLibrary(scoreChoice).length : 0;
    const vacant = samples.findIndex((sample, index) => !sample && index >= reserved);
    if (vacant < 0) { status('请腾出一条素材轨，然后加入新音色。'); return; }
    busy = true;
    updateView();
    try {
      await addSampleToTrack(vacant, await fromLibrary(asset));
      status(`已将${asset.name}加入第 ${vacant + 1} 轨。`);
    } catch (error) { status(error.message, true); }
    finally { busy = false; updateView(); }
  });
  byId('sample-bank').append(button);
}

function refreshTransport() {
  const duration = Number.isFinite(player.duration) ? player.duration : 0;
  const ratio = duration ? player.currentTime / duration : 0;
  byId('elapsed').textContent = `${seconds(player.currentTime)} / ${seconds(duration)}`;
  byId('seek').value = Math.round(ratio * 1000);
  byId('playhead').style.left = `${ratio * 100}%`;
  const scoreRatio = editableScore?.duration ? lastMix?.midi ? player.currentTime / lastMix.midi.duration : editCursor / editableScore.duration : 0;
  byId('score-playhead').style.left = `${Math.min(100, 2.9 + scoreRatio * 96.5)}%`;
  if (duration && lastMix) timeline.setCursor(player.currentTime);
  if (!player.paused) timeline.follow(player.currentTime);
  const levels = channels.map((_, index) => Math.min(1, player.peak(index) * 3));
  timeline.setLevels(levels);
  for (const [index, view] of faderViews.entries()) view.meter.value = levels[index];
  for (const [id, view] of Object.entries(busViews)) view.meter.value = Math.min(1, player.peak(id) * 3);
  automationEditor.tick(lastMix ? player.currentTime : timeline.cursor());
  if (canonDemo) {
    const cue = canonCues.findLastIndex(item => item.time <= player.currentTime);
    if (cue !== displayedCanonCue) {
      const cues = byId('canon-cues').children;
      cues[displayedCanonCue]?.removeAttribute('aria-current');
      cues[cue]?.setAttribute('aria-current', 'true');
      displayedCanonCue = cue;
    }
  }
  byId('master-meter').value = Math.min(1, player.peak());
  byId('timeline-play').textContent = player.paused ? '试听' : '暂停';
  byId('live-monitor').hidden = player.paused;
}

byId('timeline-stop').addEventListener('click', () => {
  player.pause();
  player.currentTime = 0;
  timeline.follow(0);
  refreshTransport();
});
byId('timeline-play').addEventListener('click', () => {
  if (lastMix) {
    if (player.paused) player.play().catch(error => status(error.message, true));
    else player.pause();
    return;
  }
  playWhenReady = true;
  byId('generate').click();
});
document.addEventListener('keydown', event => {
  if (event.code !== 'Space' || event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey
    || (event.target instanceof Element && event.target.closest('input,select,button,textarea,[contenteditable],[tabindex],a,summary'))) return;
  if (byId('timeline-play').disabled) return;
  event.preventDefault();
  byId('timeline-play').click();
});
byId('seek').addEventListener('input', event => {
  if (Number.isFinite(player.duration)) player.currentTime = player.duration * Number(event.target.value) / 1000;
});
const roll = byId('score-roll');
function rollPoint(event) {
  const bounds = roll.getBoundingClientRect();
  return { x: (event.clientX - bounds.left) / bounds.width * roll.width,
    y: (event.clientY - bounds.top) / bounds.height * roll.height };
}
function rollTime(x) {
  return bounded((x - rollLayout.margin) / (rollLayout.width - rollLayout.margin - 5), 0, 1) * rollLayout.duration;
}
roll.addEventListener('pointerdown', event => {
  if (!rollLayout || busy || capture || event.button !== 0) return;
  const point = rollPoint(event);
  const hit = rollLayout.hits.findLast(rect => point.x >= rect.x - 2 && point.x <= rect.x + rect.w + 2 && point.y >= rect.y - 2 && point.y <= rect.y + rect.h + 2);
  const note = editableScore.notes.find(item => item.id === hit?.id);
  editCursor = rollTime(point.x);
  chooseNote(note?.id ?? null);
  if (lastMix) player.currentTime = editCursor / editableScore.duration * lastMix.arrangement.duration;
  refreshTransport();
  if (!note) return;
  rollGesture = { note, point, rowHeight: rollLayout.rowHeight };
  roll.setPointerCapture(event.pointerId);
});
roll.addEventListener('pointerup', event => {
  if (!rollGesture) return;
  const { note, point, rowHeight } = rollGesture;
  rollGesture = null;
  const end = rollPoint(event);
  const distance = Math.hypot(end.x - point.x, end.y - point.y);
  if (distance < 4) return;
  const time = note.time + rollTime(end.x) - rollTime(point.x);
  const pitch = note.pitch + Math.round((point.y - end.y) / rowHeight);
  editNote(note.id, { ...note, time: snapped(time), pitch });
});
roll.addEventListener('pointercancel', () => { rollGesture = null; });
roll.addEventListener('dblclick', event => {
  if (!rollLayout || selected()) return;
  const point = rollPoint(event);
  if (point.x <= rollLayout.margin || point.y < 17) return;
  const pitch = rollLayout.highest - Math.round((point.y - 20) / rollLayout.rowHeight);
  addNote(rollTime(point.x), pitch);
});
roll.addEventListener('keydown', event => {
  if (!selected()) return;
  const changes = { ArrowUp: 1, ArrowDown: -1, ArrowLeft: -.05, ArrowRight: .05 };
  if (!(event.key in changes) && event.key !== 'Delete') return;
  const note = selected();
  event.preventDefault();
  if (event.key === 'Delete') editNote(note.id, null);
  else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') editNote(note.id, { ...note, pitch: note.pitch + changes[event.key] });
  else editNote(note.id, { ...note, time: note.time + changes[event.key] });
});
byId('loop').addEventListener('change', event => { player.loop = event.target.checked; });
for (const event of ['play', 'pause', 'timeupdate', 'loadedmetadata', 'ended']) player.addEventListener(event, refreshTransport);

function transportTick() {
  if (player.paused || !lastMix) return;
  player.tick();
  refreshTransport();
  if (!player.paused) transportFrame = requestAnimationFrame(transportTick);
}
player.addEventListener('play', () => {
  cancelAnimationFrame(transportFrame);
  transportFrame = requestAnimationFrame(transportTick);
});
for (const event of ['pause', 'ended']) player.addEventListener(event, () => cancelAnimationFrame(transportFrame));
for (const input of document.querySelectorAll('.render-options input, .render-options select')) input.addEventListener('input', () => {
  byId('speed-value').textContent = `${byId('render-speed').value}%`;
  clearResult();
  status();
});

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function projectMessage(message, error = false) {
  const output = byId('project-status');
  output.hidden = !message;
  output.textContent = message;
  output.dataset.error = error;
}

function nativeProjectState() {
  const controls = Object.fromEntries(savedControlIds.map(id => {
    const control = byId(id);
    return [id, control.type === 'checkbox' ? control.checked : control.value];
  }));
  return {
    samples: samples.slice(0, visibleTrackCount), clips: timeline.getClips(), channels: channels.slice(0, visibleTrackCount),
    buses, scoreId: scoreChoice.id, importedName: importedScore?.name ?? null,
    drafts: [...drafts].filter(([, draft]) => draft.range || draft.edits.size || draft.arranger.length || draft.vocal.length).map(([id, draft]) => ({
      id, range: draft.range ?? null, edits: [...draft.edits], ...(draft.arranger.length ? { arranger: draft.arranger } : {}),
      ...(draft.vocal.length ? { vocal: draft.vocal } : {}),
    })),
    settings: { controls, canonDemo, noteSequence, cursor: Math.min(MAX_PROJECT_SECONDS, timeline.cursor()), automation: automationEditor.selection(),
      studio: { range: studioRange, markers: studioMarkers } },
  };
}

function projectFingerprint(includeStudio = true) {
  const { settings, ...state } = nativeProjectState();
  return JSON.stringify({ ...state, controls: settings.controls,
    studio: includeStudio ? settings.studio : undefined, midi: importedScore?.midi }, (_, value) => {
    if (value !== importedScore?.midi && !(value instanceof AudioBuffer)) return value;
    if (!value) return value;
    if (!projectRefs.has(value)) projectRefs.set(value, ++projectRefSequence);
    return projectRefs.get(value);
  });
}

function prepareProjectSettings(settings) {
  const mixOptions = settings.controls;
  const cursor = settings.cursor;
  const sequence = settings.noteSequence;
  if (!mixOptions || !Number.isFinite(cursor) || cursor < 0 || cursor > MAX_PROJECT_SECONDS
    || !Number.isSafeInteger(sequence) || sequence < 0 || typeof settings.canonDemo !== 'boolean') {
    throw new Error('工程中的工作区设置不完整。');
  }
  const values = savedControlIds.map(id => {
    const control = byId(id);
    const value = mixOptions[id];
    const valid = control.type === 'checkbox' ? typeof value === 'boolean'
      : typeof value === 'string' && (control.options ? [...control.options].some(option => option.value === value)
        : Number.isFinite(Number(value)) && Number(value) >= Number(control.min) && Number(value) <= Number(control.max));
    if (!valid) throw new Error('工程中的工作区设置不受支持。');
    return [control, value];
  });
  const { range = { start: 0, end: 16 }, markers = [] } = settings.studio ?? {};
  const validStamp = time => Number.isFinite(time) && time >= 0 && time <= MAX_PROJECT_SECONDS;
  if (!validStamp(range?.start) || !validStamp(range?.end) || range.end <= range.start ||
    !Array.isArray(markers) || markers.length > maxStudioMarkers ||
    !markers.every(marker => validStamp(marker?.time) && typeof marker.name === 'string' && marker.name.length > 0 && marker.name.length <= 32)) {
    throw new Error('工程中的时间线标记或选段无效。');
  }
  return { values, cursor, sequence, studio: { range, markers } };
}

byId('save-project').addEventListener('click', async () => {
  if (busy || capture) return;
  const includeDemoAudio = canLoadSampleSounds();
  const state = nativeProjectState();
  busy = true;
  updateView();
  projectMessage('正在打包工程音频和编辑设置…');
  try {
    const starterSamples = includeDemoAudio ? await loadPresetSamples(scoreChoice) : samples;
    const score = scoreChoice.file ? await scoreData(scoreChoice) : null;
    const project = writeTabletopProject({ ...state, samples: starterSamples.slice(0, state.channels.length) }, { score, imported: importedScore?.bytes });
    const name = !byId('include-score').checked ? 'Tabletop Melody-音频工程' : scoreChoice.id === 'canon' ? '卡农-可编辑工程'
      : scoreChoice.id === 'canon-full' ? '卡农-完整版'
      : scoreChoice.kit ? `${scoreChoice.name}-完整版`
      : scoreChoice.profile === 'ballad' ? `${scoreChoice.name}-完整版` : scoreChoice.name;
    const filename = `${name.replace(/[\\/:*?"<>|]/g, '_')}.tabletop`;
    downloadBlob(project, filename);
    workspaceFile = filename.replace(/\.tabletop$/i, '');
    savedProjectFingerprint = projectFingerprint();
    projectMessage(`已保存 ${filename}`);
  } catch (error) { projectMessage(error.message, true); }
  finally { busy = false; updateView(); }
});

byId('open-project').addEventListener('click', () => byId('project-file').click());
byId('project-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || busy || capture || mixRecording) return;
  if (file.size > 520 * 1024 * 1024) { projectMessage('这个工程太大，无法打开。', true); return; }
  busy = true;
  updateView();
  projectMessage('正在读取工程…');
  try {
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!Offline) throw new Error('当前浏览器不支持工程音频，请用 Chrome 或 Edge 打开。');
    const state = readTabletopProject(await file.arrayBuffer(), new Offline(1, 1, 44100));
    const ui = prepareProjectSettings(state.settings);
    const imported = state.importedName && state.importedMidi ? {
      id: 'imported', name: state.importedName, subtitle: '已导入 MIDI', bytes: state.importedMidi, midi: readMidi(state.importedMidi),
    } : undefined;
    const choice = state.scoreId === 'imported' ? imported : builtIn.find(item => item.id === state.scoreId);
    if (!choice || (choice.file && !state.midi)) throw new Error('工程缺少对应的 MIDI 曲谱。');
    const activeMidi = choice.midi ?? readMidi(state.midi);
    const activeDraft = state.drafts.find(draft => draft.id === choice.id);
    parseScore(activeMidi, { ...choice, ...activeDraft?.range });
    if (projectFingerprint() !== savedProjectFingerprint && !window.confirm('当前工程还有未保存的修改。仍要打开另一个工程吗？')) {
      projectMessage('已取消打开。');
      return;
    }
    clearResult();
    stopPreview();
    ++scoreRequest;
    playWhenReady = false;
    workspaceFile = file.name.replace(/\.tabletop$/i, '');
    starterCanon = false;
    canonDemo = state.settings.canonDemo;
    scoreChoice = choice;
    importedScore = imported;
    scoreCache.clear();
    scoreArchive.clear();
    if (choice.file) { scoreArchive.set(choice.id, state.midi); scoreCache.set(choice.id, activeMidi); }
    drafts.clear();
    for (const draft of state.drafts) drafts.set(draft.id, { range: draft.range, edits: new Map(draft.edits), history: [],
      arranger: draft.arranger ?? [], vocal: draft.vocal ?? [] });
    noteSequence = ui.sequence;
    selectedNote = null;
    rollGesture = null;
    editCursor = 0;
    editableScore = undefined;
    requestedTrackCount = state.samples.length;
    automaticSamples = null;
    for (const [index, channel] of channels.entries()) {
      samples[index] = state.samples[index] ?? null;
      Object.assign(channel, mixDefaults, state.channels[index] ?? { effects: [], automation: {} });
    }
    for (const [id, settings] of Object.entries(state.buses)) Object.assign(buses[id], settings);
    restoreEffectSequence([...channels, ...Object.values(buses)].map(strip => strip.effects));
    for (const id of [...channels.keys(), ...Object.keys(buses)]) drawEffects(id);
    for (const [control, value] of ui.values) {
      if (control.type === 'checkbox') control.checked = value;
      else control.value = value;
    }
    player.loop = byId('loop').checked;
    byId('speed-value').textContent = `${byId('render-speed').value}%`;
    timeline.restoreClips(state.clips, ui.cursor);
    studioMarkers = ui.studio.markers;
    setStudioRange(ui.studio.range);
    drawStudioBoard();
    updateView();
    const view = state.settings.automation;
    if (view && (['group', 'aux', 'master'].includes(view.track) ||
      Number.isInteger(view.track) && view.track >= 0 && view.track < state.channels.length) && typeof view.key === 'string') {
      automationEditor.select(view.track, view.key);
    } else automationEditor.select(0, 'level');
    syncAutomationPlacement();
    populateScores();
    status();
    savedProjectFingerprint = projectFingerprint();
    projectMessage(`已打开 ${file.name}`);
    await previewScore();
  } catch (error) { projectMessage(error.message, true); }
  finally { busy = false; updateView(); }
});

function endMixRecording() {
  if (mixRecording?.recorder.state === 'recording') mixRecording.recorder.stop();
}

byId('record-mix').addEventListener('click', async () => {
  if (mixRecording) { endMixRecording(); return; }
  const output = player.captureOutput();
  if (!output || !lastMix) return;
  const name = lastMix.name;
  const chunks = [];
  const button = byId('record-mix');
  try {
    const recorder = new MediaRecorder(output.stream, { audioBitsPerSecond: 192000 });
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = async () => {
      const { timeout } = mixRecording;
      window.clearTimeout(timeout);
      output.dispose();
      mixRecording = null;
      button.textContent = '录制试听';
      button.dataset.recording = false;
      updateView();
      if (!chunks.length) { status('录制太短，请重新录制。', true); return; }
      const captured = new Blob(chunks, { type: recorder.mimeType });
      try {
        const pcm = await context.decodeAudioData(await captured.arrayBuffer());
        downloadBlob(wavFile(pcm, { normalize: false }), `${name}-实时调音.wav`);
      } catch {
        const extension = recorder.mimeType.includes('mp4') ? 'm4a' : recorder.mimeType.includes('ogg') ? 'ogg' : 'webm';
        downloadBlob(captured, `${name}-实时调音.${extension}`);
      }
      status('试听录制已保存，保留播放中调音的变化。');
    };
    recorder.onerror = () => status('录制试听时发生错误。', true);
    recorder.start();
    mixRecording = { recorder, timeout: window.setTimeout(endMixRecording, 120000) };
    button.textContent = '停止并保存录制';
    button.dataset.recording = true;
    updateView();
    if (player.paused) await player.play();
  } catch (error) {
    if (mixRecording) endMixRecording();
    else output.dispose();
    status(error.message, true);
  }
});
player.addEventListener('ended', endMixRecording);
byId('timeline-stop').addEventListener('click', endMixRecording);

byId('export-midi').addEventListener('click', () => {
  if (!editableScore?.notes.length) { status('请保留至少一个音符再导出。', true); return; }
  const Midi = globalThis.Midi ?? globalThis.MidiParser?.Midi;
  const midi = new Midi();
  midi.name = scoreChoice.name;
  const speed = Number(byId('render-speed').value) / 100;
  const transpose = Number(byId('transpose').value);
  midi.header.setTempo(editableScore.bpm * speed);
  const parts = editableScore.parts ?? [{ name: 'Melody', channel: 0 }, { name: 'Accompaniment', channel: 1 }];
  const tracks = parts.map(({ name, program, channel }) => {
    const part = midi.addTrack();
    part.name = name;
    part.channel = channel;
    if (program !== undefined) part.instrument.number = program;
    return part;
  });
  if (editableScore.key) {
    const { key, scale } = editableScore.key;
    const keyNames = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
    const newKey = transpose ? keyNames[(noteNameToPitchClass(key) + transpose + 120) % 12] : key;
    midi.header.keySignatures.push({ ticks: 0, key: newKey, scale });
  }
  if (editableScore.meter) midi.header.timeSignatures.push({ ticks: 0, timeSignature: editableScore.meter });
  if (scoreChoice.id === 'canon-full') {
    midi.header.meta.push({ ticks: 0, type: 'text',
      text: 'Based on Michael Fischer v. Mollard, Mutopia 2047 (CC BY 4.0). Three violin parts; bass omitted.' });
  }
  for (const note of editableScore.notes) {
    const track = editableScore.parts ? tracks[note.track] ?? tracks[0] : tracks[note.backing ? 1 : 0];
    track.addNote({ midi: note.drum ? note.pitch : bounded(note.pitch + transpose, 0, 127),
      time: note.time / speed, duration: note.duration / speed, velocity: note.velocity });
  }
  const complete = editableScore.parts && !editableScore.start && editableScore.duration === editableScore.sourceDuration;
  downloadBlob(new Blob([midi.toArray()], { type: 'audio/midi' }), `${scoreChoice.name}-${complete ? '完整版' : '编曲片段'}.mid`);
  status('已导出当前选段的 MIDI。');
});

function noteNameToPitchClass(key) {
  const naturals = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  return naturals[key[0]] + (key[1] === '#' ? 1 : key[1] === 'b' ? -1 : 0);
}

function arrangementForTrack(arrangement, index) {
  return { ...arrangement, notes: arrangement.notes.filter(note => note.sample.trackId === index),
    clips: arrangement.clips.filter(clip => clip.trackId === index) };
}

function scorePlaybackOptions() {
  return { mode: byId('render-mode').value, speed: Number(byId('render-speed').value) / 100,
    transpose: Number(byId('transpose').value), feel: byId('render-feel').checked, soloActive: false, allowEmpty: true };
}

function scoreMixTakes(takes, settings) {
  return takes.flatMap((take, trackId) => take ? [{ ...cutSample(take), ...settings[trackId], trackId }] : []);
}

function compileScore(score, takes, edits, options, vocalSteps = []) {
  const midi = arrangeScore(score, takes.filter(take => !take.arrangerLayer), options);
  return applyVocalRepairs(editArrangement(midi, score, edits, takes, options.speed), score, vocalSteps, options.speed);
}

function assignArrangement(score, ids) {
  const suggestions = suggestArrangement(samples.map(sample => sample && cutSample(sample)), score);
  for (const { track, role, part, rhythm } of suggestions) {
    if (ids && !ids.includes(track)) continue;
    samples[track].role = role;
    samples[track].arrangerRhythm = rhythm;
    channels[track].sourcePart = part;
  }
  return suggestions.filter(item => !ids || ids.includes(item.track));
}

function arrangerNotice(message = '', error = false) {
  const output = byId('arranger-status');
  output.textContent = message;
  output.hidden = !message;
  output.dataset.error = error;
}

function setArrangerRange(start, end) {
  byId('arranger-start').value = Number(start.toFixed(2));
  byId('arranger-end').value = Number(end.toFixed(2));
}

const arrangerExamples = {
  model: [
    ['贴耳再退远', '让主旋律开头像在我耳边轻声唱，后半慢慢退到远处。其他声部保持。'],
    ['由散到紧', '开头的打击随意一点，后半段把强拍立起来，音符短一点。'],
    ['后半再展开', '前半段保留现在的声音，后半慢慢铺进一层大提琴，别盖住主旋律。'],
  ],
  local: [
    ['柔和主奏', '主旋律接顺一点，伴奏轻一点'],
    ['强调重拍', '打击更突出，整体更有律动'],
    ['铺弦乐', '加点弦乐'],
  ],
};

const arrangerConnectionStorage = 'tabletop-melody:arranger-connection';
const activeArrangerProvider = () => arrangerCustomConfig ?? arrangerProvider;
let arrangerConnectionDirty = false;

function showArrangerConnectionStatus(message, error = false) {
  const output = byId('arranger-connection-status');
  output.textContent = message;
  output.dataset.error = error;
  output.hidden = !message;
}

function drawArrangerConnection() {
  const id = byId('arranger-provider').value;
  const preset = arrangerPreset(id);
  const loopback = preset?.address.startsWith('http:');
  byId('arranger-provider-hint').textContent = arrangerProviderHint(id);
  byId('arranger-api-key').placeholder = loopback ? '本机服务未启用认证时可留空' : '粘贴服务商 API 控制台的密钥';
  byId('arranger-connection-route').textContent = arrangerProvider?.relay
    ? '预设地址由本机工作台转发。自定义接口或改过的地址由浏览器直连，需要服务允许网页跨域访问。'
    : '当前为浏览器直连。遇到跨域限制时，可用 tools/启动桌上旋律.cmd 打开本机工作台，再选择服务商的预设地址。';
}

function restoreArrangerConnection() {
  const provider = byId('arranger-provider');
  const protocol = byId('arranger-api-protocol');
  provider.prepend(...arrangerPresets.map(preset => new Option(preset.provider, preset.id)));
  provider.value = 'custom';
  protocol.replaceChildren(...Object.entries(arrangerProtocols).map(([id, label]) => new Option(label, id)));
  try {
    const saved = JSON.parse(localStorage.getItem(arrangerConnectionStorage) || 'null');
    if (typeof saved?.address === 'string' && typeof saved.model === 'string') {
      arrangerCustomConfig = arrangerConnectionSettings(saved.address, '', saved.model, saved.id, saved.protocol);
      provider.value = arrangerCustomConfig.id;
      protocol.value = arrangerCustomConfig.protocol;
      byId('arranger-api-url').value = arrangerCustomConfig.address;
      byId('arranger-api-model').value = arrangerCustomConfig.model;
    }
  } catch { /* The file still works when browser storage is unavailable. */ }
  drawArrangerConnection();
}

function drawArrangerMode() {
  const provider = activeArrangerProvider();
  const mode = byId('arranger-mode');
  const cloud = mode.querySelector('option[value="model"]');
  cloud.disabled = arrangerConnectionDirty || !provider?.enabled;
  mode.value = arrangerMode;
  const output = byId('arranger-model-status');
  output.dataset.live = arrangerMode === 'model';
  output.textContent = arrangerMode === 'model' ? `${provider.provider} · 待生成`
    : arrangerConnectionDirty ? '离线 · 设置待保存' : arrangerCustomConfig ? '离线 · 已保存模型设置'
      : provider?.enabled ? '离线 · 可切换模型' : '离线 · 模型未连接';
  byId('arranger-instruction').placeholder = arrangerMode === 'model'
    ? '例如，让主旋律像贴耳轻唱，最后几个音再慢慢退远。' : '试试「主旋律接顺一点，伴奏轻一点」';
  byId('arranger-examples').replaceChildren(...arrangerExamples[arrangerMode].map(([label, text]) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.textContent = label;
    chip.addEventListener('click', () => {
      const input = byId('arranger-instruction');
      input.value = text;
      input.focus();
    });
    return chip;
  }));
}

async function connectArrangerModel() {
  if (!['http:', 'https:'].includes(location.protocol)) return;
  try {
    const result = await fetch('/api/model', { signal: AbortSignal.timeout(2500) });
    if (!result.ok) return;
    const info = await result.json();
    if (info.app !== 'tabletop-melody') return;
    arrangerProvider = info;
    drawArrangerConnection();
    drawArrangerMode();
    updateArrangerUI();
  } catch { /* The static page remains usable without its companion server. */ }
}

function updateArrangerUI() {
  const locked = busy || Boolean(capture) || Boolean(mixRecording);
  const scoreReady = shownScoreChoice === scoreChoice && editableScore?.notes.length && byId('include-score').checked;
  byId('arranger-upload').disabled = byId('sound-upload').disabled = busy || Boolean(capture);
  byId('arranger-assign').disabled = byId('arranger-render').disabled = locked || !scoreReady;
  byId('arranger-use-range').disabled = !scoreReady || locked;
  byId('arranger-demo').disabled = locked;
  byId('arranger-mode').disabled = locked;
  byId('arranger-instruction').disabled = locked;
  for (const control of document.querySelectorAll('#arranger-examples button, .arranger-range input, #arranger-connection-form input, #arranger-connection-form button, #arranger-connection-form select')) {
    control.disabled = locked;
  }
  byId('arranger-api-protocol').disabled = locked || byId('arranger-provider').value !== 'custom';
  byId('arranger-cancel').hidden = !arrangerPlanning;
  const arrangementPreview = comparison && !comparison.kind;
  byId('arranger-comparison').hidden = !arrangementPreview;
  byId('arranger-preview-placeholder').hidden = Boolean(arrangementPreview);
  byId('arranger-undo').hidden = !draftFor().arranger.length;
  byId('arranger-undo').disabled = locked;
  const edit = scoreReady ? draftFor().arranger.at(-1) : null;
  const speed = Number(byId('render-speed').value) / 100;
  const appliedStart = edit ? Math.max(0, (edit.start - editableScore.start) / speed) : 0;
  const appliedEnd = edit ? Math.min(editableScore.duration, edit.end - editableScore.start) / speed : 0;
  timeline.showArrangerWindow(comparison?.timelineRange ?? (appliedEnd > appliedStart ? { start: appliedStart, end: appliedEnd } : undefined));
  updateVocalControls(Boolean(locked), scoreReady);
  updateStudioControls(Boolean(locked), scoreReady);
  if (!comparison) { timeline.setArrangerPosition(undefined); return; }
  if (!arrangementPreview) { updateComparisonClock(); return; }
  byId('arranger-a').setAttribute('aria-pressed', comparison.active === 0);
  byId('arranger-b').setAttribute('aria-pressed', comparison.active === 1);
  byId('arranger-play').textContent = comparisonRun ? '暂停' : '播放';
  byId('arranger-play').setAttribute('aria-label', comparisonRun ? '暂停对比试听' : '播放对比试听');
  byId('arranger-apply').disabled = locked || !comparison.candidate;
  byId('arranger-apply').hidden = !comparison.candidate;
  updateComparisonClock();
}

function comparisonTime() {
  if (!comparisonRun) return comparison?.cursor ?? 0;
  const now = comparisonRun.offset + Math.max(0, context.currentTime - comparisonRun.when);
  return comparisonRun.loop ? now % comparison.duration : Math.min(comparison.duration, now);
}

function updateComparisonClock() {
  if (!comparison) return;
  const time = comparisonTime();
  const prefix = comparison.kind ?? 'arranger';
  byId(`${prefix}-clock`).textContent = `${seconds(time)} / ${seconds(comparison.duration)}`;
  const seek = byId(`${prefix}-seek`);
  if (seek) {
    seek.value = Math.round(1000 * time / comparison.duration);
    seek.parentElement.style.setProperty('--preview-progress', `${time / comparison.duration * 100}%`);
    if (comparison.shownWave !== comparison.active) {
      comparison.shownWave = comparison.active;
      showWave(comparison.buffers[comparison.active], byId(`${prefix}-wave`), ['#8274a4', '#6152be', '#a15b8f'][comparison.active]);
    }
  }
  timeline.setArrangerPosition(comparison.timelineRange ? time : undefined);
}

function pauseArrangementComparison() {
  if (!comparisonRun) return;
  comparison.cursor = comparisonTime();
  const current = comparisonRun;
  comparisonRun = null;
  cancelAnimationFrame(comparisonFrame);
  for (const { source, gain } of current.nodes) {
    gain.gain.setTargetAtTime(0, context.currentTime, .003);
    source.stop(context.currentTime + .016);
  }
  updateArrangerUI();
}

function clearArrangementComparison() {
  if (!comparison) return;
  pauseArrangementComparison();
  comparison = null;
  updateArrangerUI();
}

function tickComparison() {
  if (!comparisonRun) return;
  if (!comparisonRun.loop && comparisonTime() >= comparison.duration) {
    pauseArrangementComparison();
    return;
  }
  updateComparisonClock();
  comparisonFrame = requestAnimationFrame(tickComparison);
}

async function playArrangementComparison() {
  if (!comparison || comparisonRun) return;
  const current = comparison;
  const audio = await audioContext();
  if (current !== comparison || comparisonRun || mixRecording) return;
  player.pause();
  stopPreview();
  if (current.cursor >= current.duration - .03) current.cursor = 0;
  const when = audio.currentTime + .018;
  const loop = byId(`${current.kind ?? 'arranger'}-loop`).checked;
  const nodes = current.buffers.map((buffer, index) => {
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    source.buffer = buffer;
    source.loop = loop;
    if (loop) source.loopEnd = current.duration;
    gain.gain.value = index === current.active ? comparisonOutputGain(current, index) : 0;
    source.connect(gain).connect(audio.destination);
    if (loop) source.start(when, current.cursor);
    else source.start(when, current.cursor, current.duration - current.cursor);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    return { source, gain };
  });
  comparisonRun = { nodes, when, offset: current.cursor, loop };
  updateArrangerUI();
  tickComparison();
}

function selectComparison(index) {
  if (!comparison) return;
  comparison.active = index;
  comparisonRun?.nodes.forEach(({ gain }, track) => gain.gain.setTargetAtTime(
    track === index ? comparisonOutputGain(comparison, index) : 0, Math.max(comparisonRun.when, context.currentTime), .006));
  updateArrangerUI();
}

function comparisonOutputGain(current, index) {
  if (current.kind === 'range') return current.gains[index];
  return (byId(current.kind === 'vocal' ? 'vocal-match' : 'arranger-match').checked ? current.gains : current.unmatchedGains)[index];
}

function sliceArrangement(arrangement, start, end) {
  const slice = (item, clip) => {
    const head = Math.max(0, start - item.time);
    const time = item.time + head;
    const duration = Math.min(item.time + item.duration, end) - time;
    if (duration <= 0) return [];
    const bounds = { time: time - start, duration };
    return [{ ...item, ...bounds, ...(clip ? { offset: item.offset + head, relativeTime: item.relativeTime + head } : {}) }];
  };
  return { notes: arrangement.notes.flatMap(note => slice(note, false)), clips: arrangement.clips.flatMap(clip => slice(clip, true)), duration: end - start };
}

function comparisonChannel(settings, start, end) {
  const automation = Object.fromEntries(Object.entries(settings.automation).filter(([, points]) => points.length)
    .map(([key, points]) => [key, [{ time: 0, value: valueAtTime(points, points[0].value, start) },
      ...points.filter(point => point.time > start && point.time < end).map(point => ({ ...point, time: point.time - start })),
      { time: end - start, value: valueAtTime(points, points.at(-1).value, end) }]]));
  return { ...settings, automation, fadeIn: 0, fadeOut: 0 };
}

async function renderComparisonBuffer(midi, clips, settings, mixBuses, from, to, space) {
  const preRoll = Math.max(0, from - .8);
  const arrangement = sliceArrangement({ notes: midi.notes, clips }, preRoll, to);
  const ids = [...new Set([...arrangement.notes.map(note => note.sample.trackId), ...arrangement.clips.map(clip => clip.trackId)])];
  if (!ids.length) throw new Error('这个选段没有可试听的声音。');
  const tracks = await Promise.all(ids.map(async id => ({ id, ...comparisonChannel(settings[id], preRoll, to),
    buffer: await renderScore(arrangementForTrack(arrangement, id), { preEffects: true }) })));
  const rendered = await renderStudioAudio(tracks, { duration: arrangement.duration, space,
    buses: Object.fromEntries(Object.entries(mixBuses).map(([id, strip]) => [id, comparisonChannel(strip, preRoll, to)])) });
  const head = Math.round((from - preRoll) * rendered.sampleRate);
  const length = Math.round((to - from) * rendered.sampleRate);
  const buffer = context.createBuffer(rendered.numberOfChannels, length, rendered.sampleRate);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = rendered.getChannelData(channel).subarray(head, head + length).slice();
    const edge = Math.min(Math.round(rendered.sampleRate * .009), Math.floor(samples.length / 2));
    for (let i = 0; i < edge; i++) { samples[i] *= i / edge; samples[samples.length - i - 1] *= i / edge; }
    buffer.copyToChannel(samples, channel);
  }
  return buffer;
}

function studioRangeMessage(message = '', error = false) {
  const output = byId('range-status');
  output.textContent = message;
  output.dataset.error = error;
  output.hidden = !message;
}

function studioCursorTime() {
  return comparisonRun && comparison.timelineRange ? comparison.timelineRange.start + comparisonTime() : timeline.cursor();
}

function drawStudioBoard() {
  const list = byId('marker-list');
  const lastSelection = list.value;
  list.replaceChildren(...(studioMarkers.length ? studioMarkers.map(({ name, time }, index) =>
    new Option(`${name} · ${time.toFixed(2)} 秒`, index)) : [new Option('暂无标记', '')]));
  if (lastSelection !== '' && Number(lastSelection) < studioMarkers.length) list.value = lastSelection;
  timeline.showStudioSelection(studioRange, studioMarkers);
}

function setStudioRange(range) {
  studioRange = range;
  byId('studio-range-start').value = range.start;
  byId('studio-range-end').value = range.end;
  timeline.showStudioSelection(range, studioMarkers);
}

function readStudioRange(audition = false) {
  const start = byId('studio-range-start').valueAsNumber;
  const end = byId('studio-range-end').valueAsNumber;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > MAX_PROJECT_SECONDS || end - start < .099) {
    throw new Error('请填写有效的入点和出点，选段至少 0.1 秒。');
  }
  if (audition && end - start > 30.001) throw new Error('单次选段试听最长 30 秒，请缩短选段。');
  return { start, end };
}

function updateStudioControls(locked, scoreReady) {
  byId('entry-upload').disabled = byId('entry-canon').disabled = byId('entry-vocal').disabled = locked;
  byId('range-to-arranger').disabled = byId('range-to-vocal').disabled = locked || !scoreReady;
  byId('marker-jump').disabled = byId('marker-delete').disabled = locked || !studioMarkers.length;
  byId('marker-add').disabled = locked || studioMarkers.length >= maxStudioMarkers;
  byId('range-play').disabled = locked || (!scoreReady && !timeline.getClips().length);
  const active = comparison?.kind === 'range';
  byId('range-clock').hidden = !active;
  byId('range-play').textContent = active && comparisonRun ? '暂停选段' : '试听选段';
}

function commitStudioRange() {
  try {
    const next = readStudioRange();
    if (next.start !== studioRange.start || next.end !== studioRange.end) {
      if (comparison?.kind === 'range') clearArrangementComparison();
      setStudioRange(next);
    }
    studioRangeMessage();
  } catch (error) { studioRangeMessage(error.message, true); }
}

function shareStudioRange(destination) {
  try {
    const range = readStudioRange(true);
    const speed = scorePlaybackOptions().speed;
    const start = editableScore.start + range.start * speed;
    const end = editableScore.start + range.end * speed;
    if (end > editableScore.start + editableScore.duration + .008 || end - start > 30.001) {
      throw new Error('发送的选段需要在当前曲谱内，且原谱时长不超过 30 秒。');
    }
    setStudioRange(range);
    const source = { start: Number(start.toFixed(2)), end: Number(end.toFixed(2)) };
    if (destination === 'vocal') {
      vocalSession = null;
      vocalPick = [];
      if (comparison?.kind === 'vocal') clearArrangementComparison();
      setVocalRange(source);
      byId('vocal-workbench').open = true;
    } else {
      if (comparison && !comparison.kind) clearArrangementComparison();
      setArrangerRange(source.start, source.end);
    }
    byId(destination === 'vocal' ? 'vocal-workbench' : 'arranger-title').scrollIntoView({ block: 'center' });
    updateArrangerUI();
    studioRangeMessage(`已填入曲谱 ${source.start}–${source.end} 秒。`);
  } catch (error) { studioRangeMessage(error.message, true); }
}

async function auditionStudioRange() {
  if (busy || capture || mixRecording) return;
  if (comparison?.kind === 'range') {
    if (comparisonRun) pauseArrangementComparison();
    else await playArrangementComparison();
    return;
  }
  let range;
  try { range = readStudioRange(true); }
  catch (error) { studioRangeMessage(error.message, true); return; }
  setStudioRange(range);
  clearArrangementComparison();
  busy = true;
  updateView();
  studioRangeMessage('正在准备选段试听…');
  try {
    await audioContext();
    const takes = canLoadSampleSounds() ? await loadPresetSamples(scoreChoice) : samples;
    const score = byId('include-score').checked && takes.some(Boolean) ? await scoreFor(scoreChoice) : null;
    const settings = structuredClone(channels);
    const synth = settings.map(strip => ({ ...strip, level: 1, mute: false, solo: false }));
    const midi = score ? compileScore(score, scoreMixTakes(takes, synth), draftFor().arranger, scorePlaybackOptions(), draftFor().vocal)
      : { notes: [], duration: 0 };
    const clips = arrangeClips(timeline.getClips(), synth, false);
    const end = Math.max(midi.duration, ...clips.map(clip => clip.time + clip.duration));
    if (range.end > end + .015) throw new Error(`当前可试听的内容到 ${end.toFixed(2)} 秒，请将出点设在此范围内。`);
    const buffer = await renderComparisonBuffer(midi, clips, settings, structuredClone(buses),
      range.start, range.end, byId('render-space').value);
    comparison = { kind: 'range', buffers: [buffer], gains: [1], active: 0, cursor: 0, duration: range.end - range.start,
      timelineRange: range };
    studioRangeMessage(`试听范围 ${range.start}–${range.end} 秒。`);
    await playArrangementComparison();
  } catch (error) { studioRangeMessage(error.message, true); }
  finally { busy = false; updateView(); }
}

for (const edge of ['start', 'end']) {
  byId(`studio-range-${edge}`).addEventListener('change', commitStudioRange);
  byId(`range-cursor-${edge}`).addEventListener('click', () => {
    byId(`studio-range-${edge}`).value = Number(studioCursorTime().toFixed(2));
    commitStudioRange();
  });
}
byId('range-play').addEventListener('click', auditionStudioRange);
for (const destination of ['arranger', 'vocal']) {
  byId(`range-to-${destination}`).addEventListener('click', () => shareStudioRange(destination));
}
byId('marker-add').addEventListener('click', () => {
  if (busy || capture || studioMarkers.length >= maxStudioMarkers) return;
  const time = Number(studioCursorTime().toFixed(2));
  const label = byId('marker-label');
  const name = label.value.trim() || `标记 ${studioMarkers.length + 1}`;
  const marker = { time, name };
  studioMarkers = [...studioMarkers, marker].sort((left, right) => left.time - right.time);
  drawStudioBoard();
  byId('marker-list').value = studioMarkers.indexOf(marker);
  label.value = '';
  studioRangeMessage(`已在 ${time.toFixed(2)} 秒添加「${name}」。`);
  updateArrangerUI();
});
byId('marker-jump').addEventListener('click', () => {
  const marker = studioMarkers[byId('marker-list').value];
  if (!marker) return;
  timeline.setCursor(marker.time, true);
  timeline.follow(marker.time);
});
byId('marker-delete').addEventListener('click', () => {
  const index = Number(byId('marker-list').value);
  if (!studioMarkers[index]) return;
  const { name } = studioMarkers[index];
  studioMarkers = studioMarkers.filter((_, position) => position !== index);
  drawStudioBoard();
  studioRangeMessage(`已移除「${name}」。`);
  updateArrangerUI();
});

byId('entry-canon').addEventListener('click', () => {
  byId('arranger-title').scrollIntoView({ block: 'center' });
  byId('arranger-demo').click();
});
byId('entry-vocal').addEventListener('click', () => {
  byId('vocal-workbench').open = true;
  byId('vocal-workbench').querySelector('summary').scrollIntoView({ block: 'center' });
  byId('vocal-demo').click();
});
byId('entry-upload').addEventListener('click', () => byId('sound-files').click());

function describeArrangerActions(edit, takes) {
  const seconds = value => Number(value.toFixed(2));
  const describeRange = ({ from = 0, to = 1 }) => {
    if (!from && to === 1) return '';
    const span = edit.end - edit.start;
    return ` · ${seconds(edit.start + span * from)}–${seconds(edit.start + span * to)} 秒`;
  };
  const actions = edit.changes.map(change => {
    const target = change.tracks.length ? change.tracks.map(track => takes[track]?.name ?? `第 ${track + 1} 轨`).join('、')
      : arrangerRoles[change.role] ?? '整体';
    const endGain = change.gainEnd ?? change.gain;
    const gain = endGain > change.gain ? '渐强' : endGain < change.gain ? '渐弱'
      : change.gain < 1 ? '音量降低' : change.gain > 1 ? '音量提高' : '';
    const adjustment = [gain, change.smooth || change.legato ? '柔和接续' : '', change.gate < 1 ? '缩短音符' : '',
      change.groove || change.accent > 0 ? '加强重拍' : change.accent < 0 ? '减弱强弱差' : '',
      change.tone > 0 ? '音色偏亮' : change.tone < 0 ? '音色偏暖' : '',
      change.pan > 0 ? '声像偏右' : change.pan < 0 ? '声像偏左' : ''].filter(Boolean).join('、');
    return `${target} · ${adjustment}${describeRange(change)}`;
  });
  if (edit.layer !== null) actions.push(`加入${takes[edit.layer]?.name ?? '伴奏'}轨${describeRange(edit.layerShape ?? {})}`);
  return actions;
}

function showArrangerPlan(summary, actions, message) {
  byId('arranger-diff').textContent = summary;
  byId('arranger-changes').replaceChildren(...actions.map(action => {
    const item = document.createElement('li');
    item.textContent = action;
    return item;
  }));
  const note = byId('arranger-model-message');
  note.hidden = !message;
  note.textContent = message;
}

async function requestArrangerPlan(prompt, score, range, takes, original, speed) {
  const from = (range.start - score.start) / speed;
  const to = (range.end - score.start) / speed;
  const roles = new Map();
  for (const note of original.notes) {
    if (note.time < from || note.time >= to) continue;
    const counts = roles.get(note.sample.trackId) ?? {};
    counts[note.role] = (counts[note.role] ?? 0) + 1;
    roles.set(note.sample.trackId, counts);
  }
  const tracks = takes.flatMap((take, index) => {
    if (!take) return [];
    const role = Object.entries(roles.get(index) ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0] ?? take.role;
    return [{ id: index + 1, name: take.name, role: arrangerRoles[role], pitched: Number.isFinite(take.root), active: roles.has(index) }];
  });
  const controller = new AbortController();
  const provider = activeArrangerProvider();
  const useRelay = Boolean(provider.endpoint && provider.relay && arrangerProvider?.relay);
  arrangerPlanning = controller;
  updateArrangerUI();
  arrangerNotice(provider.local ? '本机模型正在理解这段改编…' : '大模型正在理解这段改编…');
  try {
    const input = { instruction: prompt, segment: range, score: { title: scoreChoice.name, bpm: score.bpm }, tracks };
    let planData;
    if (provider.endpoint && !useRelay) {
      const response = await fetch(provider.endpoint, {
        ...arrangerModelRequest(provider, arrangerSystemPrompt, input, true), credentials: 'omit', referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]),
      });
      if (!response.ok) throw new Error(arrangerModelApiError(response.status, provider.provider));
      planData = parseArrangerModelResponse(await response.json(), provider.protocol);
    } else {
      const connection = useRelay ? { id: provider.id, model: provider.model, apiKey: provider.apiKey } : undefined;
      const response = await fetch('/api/arrange', { method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, connection }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? '模型服务暂时不可用。');
      planData = result.plan;
    }
    const plan = validateArrangerModelPlan(planData, tracks.map(track => track.id));
    if (!plan.changes.length && !plan.layer) throw new Error(plan.message || '模型还没有找到这个选段里可执行的改动。');
    return makePlannedArrangement(plan, range.start, range.end);
  } catch (error) {
    if (provider.endpoint && !useRelay && error.name === 'TypeError') {
      throw new Error('浏览器无法访问这个地址。请确认服务已启动并允许网页跨域访问，或用本机工作台配合服务商预设重试。');
    }
    throw error;
  } finally {
    arrangerPlanning = null;
    updateArrangerUI();
  }
}

async function prepareArrangementComparison(demo = false) {
  if (busy || capture || mixRecording) return;
  if (!demo && (shownScoreChoice !== scoreChoice || !byId('include-score').checked)) return;
  if (demo && comparison?.demo) { await playArrangementComparison(); return; }
  clearArrangementComparison();
  const choice = demo ? builtIn[0] : scoreChoice;
  const fingerprint = projectFingerprint(false);
  const editableDemo = demo && choice === scoreChoice && starterCanon && projectFingerprint() === savedProjectFingerprint;
  const useModel = !demo && arrangerMode === 'model' && activeArrangerProvider()?.enabled;
  busy = true;
  updateView();
  arrangerNotice('正在渲染两版选段…');
  try {
    await audioContext();
    const score = demo ? parseScore(await sourceFor(choice), choice) : await scoreFor(choice);
    const takes = demo || !samples.some(Boolean) ? await loadPresetSamples(choice) : [...samples];
    if (!score || !takes.some(Boolean)) throw new Error('请先选择曲谱，并加入录音、上传音频或示例采样。');
    const options = demo ? { mode: 'band', speed: 1, transpose: 0, feel: true, allowEmpty: true } : scorePlaybackOptions();
    const prompt = demo ? '主旋律接顺一点，伴奏轻一点，打击更突出，整体更有律动' : byId('arranger-instruction').value;
    const range = explicitArrangerRange(prompt, demo ? 4 : byId('arranger-start').valueAsNumber,
      demo ? 20 : byId('arranger-end').valueAsNumber);
    if (![range.start, range.end].every(Number.isFinite) || range.start < score.start - .011 || range.end <= range.start + .099 ||
      range.end > score.start + score.duration + .011 || range.end > MAX_PROJECT_SECONDS || range.end - range.start > 30) {
      throw new Error(`请选择曲谱的 ${score.start.toFixed(2)}–${(score.start + score.duration).toFixed(2)} 秒内，0.1 到 30 秒的一段。`);
    }
    const base = demo ? channels.map(() => ({ ...mixDefaults, effects: [], automation: {} })) : structuredClone(channels);
    if (demo) {
      base[0].level = .94;
      base[1].level = 1.03;
      base[1].pan = -.22;
      base[2].level = .85;
      base[2].pan = .18;
    }
    const mixBuses = structuredClone(demo ? defaultBuses : buses);
    const settings = base.map(strip => ({ ...strip, level: 1, mute: false, solo: strip.solo && !strip.mute }));
    const edits = demo ? [] : draftFor(choice).arranger;
    const vocalSteps = demo ? [] : draftFor(choice).vocal;
    const original = compileScore(score, scoreMixTakes(takes, settings), edits, options, vocalSteps);
    const draft = useModel ? await requestArrangerPlan(prompt, score, range, takes, original, options.speed)
      : parseArrangementRequest(prompt, takes, range.start, range.end);
    arrangerNotice('正在渲染两版选段…');
    const nextTakes = [...takes];
    let layer = null;
    if (draft.addLayer) {
      const name = arrangerLayerNames[draft.addLayer];
      layer = takes.findIndex(sample => sample?.arrangerLayer && sample.name === name);
      if (layer < 0) layer = takes.findIndex((sample, index) => !sample && !timeline.hasTrack(index));
      if (layer < 0) throw new Error(`${name}需要一条空轨。可以先使用已有声部改编。`);
      if (!nextTakes[layer]) nextTakes[layer] = { ...await fromLibrary(songInstruments.find(item => item.name === name)), arrangerLayer: true };
    }
    const { start, end, changes, layerShape } = draft;
    const edit = { start, end, changes, layer, ...(layerShape ? { layerShape } : {}) };
    const modified = compileScore(score, scoreMixTakes(nextTakes, settings), [...edits, edit], options, vocalSteps);
    const from = Math.max(0, (start - score.start) / options.speed);
    const to = Math.min(original.duration, (end - score.start) / options.speed);
    const before = original.notes.filter(note => note.time >= from - .008 && note.time < to);
    const after = modified.notes.filter(note => note.time >= from - .008 && note.time < to);
    const compareFields = ['pitch', 'time', 'duration', 'gain', 'softAttack', 'attackTime', 'tone', 'pan'];
    if (before.length === after.length && before.every((note, index) => note.sample.trackId === after[index].sample.trackId &&
      compareFields.every(key => (note[key] ?? 0) === (after[index][key] ?? 0)))) {
      throw new Error('选段里没有匹配的声音可改。可以换一个目标轨道或扩大选段。');
    }
    const clips = demo ? [] : arrangeClips(timeline.getClips(), settings, false);
    const space = demo ? 'room' : byId('render-space').value;
    const duration = to - from;
    let buffers;
    if (demo) {
      buffers = await Promise.all(['a', 'b'].map(async variant =>
        context.decodeAudioData(await assetData(`canon-arranger-${variant}.mp3`)))).catch(() => null);
    }
    buffers ??= await Promise.all([original, modified].map(midi => renderComparisonBuffer(midi, clips, base, mixBuses, from, to, space)));
    const candidate = !demo || editableDemo ? { fingerprint, takes: nextTakes, edit, demoSettings: demo ? base : null } : null;
    comparison = { demo, buffers, duration, gains: compareGains(buffers, duration), cursor: 0, active: 0,
      unmatchedGains: compareGains(buffers, duration, false),
      candidate, timelineRange: !demo || editableDemo ? { start: from, end: to } : undefined };
    const caption = `${Number(start.toFixed(2))}–${Number(end.toFixed(2))} 秒`;
    showArrangerPlan(`${demo ? '卡农 · 人声、玻璃杯、木击 · ' : ''}${caption}${draft.modelSummary ? ` · ${draft.modelSummary}` : ''}`,
      describeArrangerActions(edit, nextTakes), draft.modelMessage);
    if (!demo || editableDemo) setArrangerRange(start, end);
    arrangerNotice('试听就绪，可以在同一位置切换两版。');
    await playArrangementComparison();
  } catch (error) {
    arrangerNotice(error.name === 'AbortError' ? '已取消本次改编。' : error.message, error.name !== 'AbortError');
  } finally { busy = false; updateView(); }
}

function setVocalRange({ start, end }) {
  byId('vocal-start').value = Number(start.toFixed(2));
  byId('vocal-end').value = Number(end.toFixed(2));
}

function vocalNotice(message = '', error = false) {
  const output = byId('vocal-status');
  output.textContent = message;
  output.hidden = !message;
  output.dataset.error = error;
}

function updateVocalControls(locked, scoreReady) {
  const control = byId('vocal-track');
  const selected = control.value;
  const trackOptions = samples.some(Boolean) ? samples.flatMap((take, index) => canTuneVocal(take) && take.role !== 'drums'
    ? [[index, take.name]] : []) : presetLibrary(scoreChoice).flatMap((take, index) => take.role !== 'drums' && take.files.some(([, pitch]) => pitch !== null)
    ? [[index, take.name]] : []);
  const key = JSON.stringify(trackOptions);
  if (control.dataset.tracks !== key) {
    control.replaceChildren(...trackOptions.map(([track, name]) => new Option(`${track + 1} · ${name}`, track)));
    control.dataset.tracks = key;
    if (trackOptions.some(([track]) => String(track) === selected)) control.value = selected;
  }
  control.disabled = locked || !trackOptions.length;
  byId('vocal-demo').disabled = locked;
  byId('vocal-start').disabled = byId('vocal-end').disabled = locked;
  byId('vocal-render').disabled = locked || !scoreReady || !trackOptions.length;
  const session = vocalSession && (vocalSession.choice === scoreChoice || vocalSession.detached) ? vocalSession : null;
  byId('vocal-pair-editor').hidden = !session;
  byId('vocal-pair-play').disabled = locked || !session || vocalPick.length !== 2;
  byId('vocal-pair-previous').disabled = locked || !session || adjacentVocalPair(-1) < 0;
  byId('vocal-pair-next').disabled = locked || !session || adjacentVocalPair(1) < 0;
  const workflow = draftFor().vocal;
  byId('vocal-undo').hidden = byId('vocal-export').hidden = !workflow.length;
  byId('vocal-undo').disabled = byId('vocal-export').disabled = locked;
  const list = byId('vocal-workflow-steps');
  list.replaceChildren(...(workflow.length ? workflow : [null]).map(step => {
    const row = document.createElement('li');
    row.textContent = !step ? '应用一档修音或一处换音后，步骤会保存到工程。'
      : step.kind === 'range' ? `轨道 ${step.track + 1} · ${step.start}–${step.end} 秒 · ${vocalPresets[step.preset].label}`
        : `轨道 ${step.track + 1} · 音符 ${step.first} → ${step.second} · ${step.blendMs} ms · 尾音 ${Math.round(step.carry * 100)}%`;
    return row;
  }));
  const preview = comparison?.kind === 'vocal' ? comparison : null;
  byId('vocal-preview').hidden = !preview;
  if (!preview) return;
  for (const [index, id] of ['vocal-a', 'vocal-b', 'vocal-c'].entries()) {
    byId(id).setAttribute('aria-pressed', preview.active === index);
  }
  byId('vocal-play').textContent = comparisonRun ? '暂停' : '播放';
  byId('vocal-play').setAttribute('aria-label', comparisonRun ? '暂停修音对比' : '播放修音对比');
  byId('vocal-apply').hidden = !preview.vocalCandidate;
  byId('vocal-apply').disabled = locked || !preview.active;
}

function vocalNoteTime(note, session) {
  const original = session.score.notes.find(candidate => candidate.id === note.id);
  return Number((session.score.start + (original?.time ?? note.time * session.options.speed)).toFixed(2));
}

function paintVocalSelection() {
  const container = byId('vocal-notes');
  for (const button of container.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(vocalPick.includes(Number(button.dataset.note))));
  }
  byId('vocal-pair-name').textContent = vocalPick.map(index => {
    const note = vocalSession.voiced[index];
    return `${noteName(note.pitch)} · ${vocalNoteTime(note, vocalSession)} 秒`;
  }).join(' → ');
  byId('vocal-pair-play').disabled = busy || vocalPick.length !== 2;
  byId('vocal-pair-previous').disabled = busy || adjacentVocalPair(-1) < 0;
  byId('vocal-pair-next').disabled = busy || adjacentVocalPair(1) < 0;
}

function adjacentVocalPair(direction) {
  const notes = vocalSession?.voiced ?? [];
  const first = vocalPick[0];
  let index = first === undefined ? (direction > 0 ? 0 : notes.length - 2) : first + direction;
  while (index >= 0 && index < notes.length - 1) {
    if (isVocalPair(notes[index], notes[index + 1])) return index;
    index += direction;
  }
  return -1;
}

for (const [id, direction] of [['vocal-pair-previous', -1], ['vocal-pair-next', 1]]) {
  byId(id).addEventListener('click', () => {
    const index = adjacentVocalPair(direction);
    if (index < 0) return;
    if (comparison?.kind === 'vocal' && comparison.pair) clearArrangementComparison();
    vocalPick = [index, index + 1];
    paintVocalSelection();
    byId('vocal-notes').querySelector(`[data-note="${index}"]`)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  });
}

function drawVocalNotes(session) {
  const container = byId('vocal-notes');
  const pitches = [...new Set(session.voiced.map(note => note.pitch))].sort((a, b) => b - a);
  const scale = 116;
  container.style.width = `${Math.max(300, (session.to - session.from) * scale + 26)}px`;
  container.style.height = `${22 + pitches.length * 22}px`;
  container.replaceChildren();
  for (let time = 0; time < session.to - session.from; time += 2) {
    const marker = document.createElement('span');
    marker.className = 'vocal-time-mark';
    marker.textContent = `${Number((session.range.start + time * session.options.speed).toFixed(2))}s`;
    marker.style.left = `${time * scale + 4}px`;
    container.append(marker);
  }
  for (const [index, note] of session.voiced.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'vocal-note-chip';
    button.dataset.note = index;
    button.textContent = noteName(note.pitch);
    button.setAttribute('aria-label', `第 ${index + 1} 音 ${noteName(note.pitch)}，${vocalNoteTime(note, session)} 秒`);
    button.title = button.getAttribute('aria-label');
    button.style.left = `${Math.max(0, note.time - session.from) * scale}px`;
    button.style.top = `${19 + pitches.indexOf(note.pitch) * 22}px`;
    button.style.width = `${Math.max(22, Math.min(note.duration, session.to - note.time) * scale)}px`;
    button.addEventListener('click', () => {
      if (busy || vocalSession !== session) return;
      if (comparison?.kind === 'vocal' && comparison.pair) clearArrangementComparison();
      const first = vocalPick[0];
      if (vocalPick.length === 1 && Math.abs(first - index) === 1) {
        const ordered = [first, index].sort((a, b) => a - b);
        if (isVocalPair(...ordered.map(position => session.voiced[position]))) vocalPick = ordered;
        else {
          vocalPick = [index];
          vocalNotice('这两个音之间是长换气或重叠声部，请选能直接衔接的相邻音。', true);
        }
      } else vocalPick = first === index && vocalPick.length === 1 ? [] : [index];
      paintVocalSelection();
    });
    container.append(button);
  }
  paintVocalSelection();
}

async function renderVocalVariants(session, pair) {
  const { score, options, baseMidi, from, to, settings, buses: mixBuses, space, clips, track, range, workflow } = session;
  const steps = pair ? [
    null,
    { ...pair, blendMs: Math.max(15, Math.round(pair.blendMs * .58)), carry: Math.max(.2, pair.carry * .76) },
    pair,
  ] : [null, ...['light', 'smooth'].map(preset => ({ kind: 'range', track, preset, ...range }))];
  const pairNotes = pair ? vocalPick.map(index => session.voiced[index]) : [];
  const start = pair ? Math.max(from, pairNotes[0].time - .17) : from;
  const end = pair ? Math.min(to, pairNotes[1].time + pairNotes[1].duration + .24) : to;
  if (end - start < .095) throw new Error('这处换音距离选段边缘太近，请扩大选段。');
  const midiVersions = steps.map(step => applyVocalRepairs(baseMidi, score, step ? [...workflow, step] : workflow, options.speed));
  const buffers = await Promise.all(midiVersions.map(midi => renderComparisonBuffer(midi, clips, settings, mixBuses, start, end, space)));
  const duration = end - start;
  comparison = {
    kind: 'vocal', pair: Boolean(pair), buffers, duration, cursor: 0, active: pair ? 2 : 0,
    gains: compareGains(buffers, duration), unmatchedGains: compareGains(buffers, duration, false),
    vocalCandidate: session.detached ? null : { session, steps },
    timelineRange: session.detached ? undefined : { start, end },
  };
  byId('vocal-note').textContent = pair
    ? `${noteName(pairNotes[0].pitch)} → ${noteName(pairNotes[1].pitch)} · C 用当前衔接参数，B 用较轻的处理`
    : `${session.choice.name} · ${range.start}–${range.end} 秒 · A 为当前版本，B 轻修，C 连贯`;
  vocalNotice(session.detached ? '示例在当前工程之外试听。选择《夏雪冬花》曲谱后，可将修音写入工程。' : '三档已对齐，可在同一位置切换。');
  await playArrangementComparison();
}

async function prepareVocalComparison(demo = false) {
  if (busy || capture || mixRecording) return;
  const choice = demo ? builtIn.find(item => item.id === vocalDemoId) : scoreChoice;
  if (demo && scoreChoice !== choice && !workspaceFile && !samples.some(Boolean) && !timeline.getClips().length
    && projectFingerprint() === savedProjectFingerprint) {
    byId('tracks').querySelector(`input[value="${choice.id}"]`).click();
  }
  const detached = demo && (scoreChoice !== choice || samples.some(Boolean) || timeline.getClips().length > 0);
  const range = demo ? vocalDemoRange : { start: byId('vocal-start').valueAsNumber, end: byId('vocal-end').valueAsNumber };
  const track = demo ? 0 : Number(byId('vocal-track').value);
  const fingerprint = projectFingerprint(false);
  clearArrangementComparison();
  vocalSession = null;
  vocalPick = [];
  busy = true;
  updateView();
  vocalNotice('正在制作人声三档试听…');
  try {
    await audioContext();
    const score = await scoreFor(choice, demo ? null : draftFor(choice).range);
    if (!score || ![range.start, range.end].every(Number.isFinite) || range.start < score.start - .008 ||
      range.end > score.start + score.duration + .008 || range.end - range.start < .1 || range.end - range.start > 30.01) {
      throw new Error('请在曲谱范围内选一段 0.1 到 30 秒的声音。');
    }
    const takes = demo || !samples.some(Boolean) ? await loadPresetSamples(choice) : [...samples];
    if (!canTuneVocal(takes[track])) throw new Error('请选择有清晰音高的声音，或先录制、上传一段哼唱。');
    const settings = detached ? channels.map(() => ({ ...mixDefaults, effects: [], automation: {} })) : structuredClone(channels);
    const synthSettings = settings.map(strip => ({ ...strip, level: 1, mute: false, solo: false }));
    const options = detached ? { mode: 'band', speed: 1, feel: true, transpose: 0, allowEmpty: true } : scorePlaybackOptions();
    const baseMidi = compileScore(score, scoreMixTakes(takes, synthSettings), detached ? [] : draftFor(choice).arranger, options);
    const from = Math.max(0, (range.start - score.start) / options.speed);
    const to = Math.min(baseMidi.duration, (range.end - score.start) / options.speed);
    const voiced = baseMidi.notes.filter(note => note.sample.trackId === track && note.role !== 'drums' && note.id
      && note.time >= from - .008 && note.time < to).sort((left, right) => left.time - right.time || left.pitch - right.pitch);
    if (voiced.length < 2) throw new Error('所选声轨在这段里没有足够的音符。可以扩大选段或换一条轨。');
    const session = { choice, detached, fingerprint, score, takes, track, range, from, to, voiced, options, baseMidi, settings,
      buses: structuredClone(detached ? defaultBuses : buses), space: detached ? 'room' : byId('render-space').value,
      clips: detached ? [] : arrangeClips(timeline.getClips(), synthSettings, false), workflow: detached ? [] : [...draftFor(choice).vocal] };
    vocalSession = session;
    drawVocalNotes(session);
    if (!detached) {
      setVocalRange(range);
      byId('vocal-track').value = track;
    }
    await renderVocalVariants(session);
  } catch (error) { vocalNotice(error.message, true); }
  finally { busy = false; updateView(); }
}

byId('vocal-demo').addEventListener('click', () => prepareVocalComparison(true));
byId('vocal-render').addEventListener('click', () => prepareVocalComparison());
byId('vocal-workbench').addEventListener('toggle', event => {
  if (!event.target.open && comparison?.kind === 'vocal') pauseArrangementComparison();
});
for (const id of ['vocal-track', 'vocal-start', 'vocal-end']) byId(id).addEventListener('change', () => {
  vocalSession = null;
  vocalPick = [];
  if (comparison?.kind === 'vocal') clearArrangementComparison();
  updateArrangerUI();
});
byId('vocal-pair-play').addEventListener('click', async () => {
  if (busy || capture || mixRecording || !vocalSession || vocalPick.length !== 2) return;
  const session = vocalSession;
  if (!session.detached && session.fingerprint !== projectFingerprint(false)) {
    vocalNotice('工程已经更新，请重新生成三档后再选音。', true);
    return;
  }
  const [first, second] = vocalPick.map(index => session.voiced[index]);
  const pair = { kind: 'pair', track: session.track, first: first.id, second: second.id,
    blendMs: byId('vocal-blend').valueAsNumber, carry: byId('vocal-carry').valueAsNumber / 100 };
  if (!validVocalRepair(pair)) return;
  clearArrangementComparison();
  busy = true;
  updateView();
  vocalNotice('正在处理这两个音的衔接…');
  try { await renderVocalVariants(session, pair); }
  catch (error) { vocalNotice(error.message, true); }
  finally { busy = false; updateView(); }
});
for (const [id, unit] of [['vocal-blend', ' ms'], ['vocal-carry', '%']]) {
  byId(id).addEventListener('input', event => { byId(`${id}-label`).textContent = event.target.value + unit; });
  byId(id).addEventListener('change', () => {
    if (comparison?.kind === 'vocal' && comparison.pair) clearArrangementComparison();
  });
}
byId('vocal-play').addEventListener('click', () => comparisonRun ? pauseArrangementComparison() : playArrangementComparison());
for (const [index, id] of ['vocal-a', 'vocal-b', 'vocal-c'].entries()) byId(id).addEventListener('click', () => selectComparison(index));
byId('vocal-match').addEventListener('change', () => { if (comparison?.kind === 'vocal') selectComparison(comparison.active); });
byId('vocal-seek').addEventListener('input', event => seekComparison(event.target.valueAsNumber));
byId('vocal-apply').addEventListener('click', () => {
  const candidate = comparison?.vocalCandidate;
  const step = candidate?.steps[comparison.active];
  if (!step || busy || capture || mixRecording) return;
  const { session } = candidate;
  if (session.choice !== scoreChoice || session.fingerprint !== projectFingerprint(false)) {
    vocalNotice('工程已经更新，请重新生成预览后再应用。', true);
    return;
  }
  const workflow = draftFor().vocal;
  if (workflow.length >= vocalWorkflowLimit) {
    vocalNotice(`每首曲谱可保存 ${vocalWorkflowLimit} 步修音，请先撤销一项。`, true);
    return;
  }
  session.takes.forEach((take, index) => { samples[index] = take; });
  starterCanon = false;
  automaticSamples = null;
  workflow.push(step);
  clearResult();
  session.workflow = [...workflow];
  updateView();
  session.fingerprint = projectFingerprint(false);
  vocalNotice('已写入修音工作流。播放工程或导出混音时会使用这项处理。');
});
byId('vocal-undo').addEventListener('click', () => {
  if (!draftFor().vocal.pop()) return;
  clearResult();
  if (vocalSession?.choice === scoreChoice) {
    vocalSession.workflow = [...draftFor().vocal];
    vocalSession.fingerprint = projectFingerprint(false);
  }
  updateView();
  vocalNotice('已撤销最近一步修音。');
});
byId('vocal-export').addEventListener('click', () => {
  const workflow = { format: 'tabletop-vocal-workflow', version: 1, scoreId: scoreChoice.id,
    scoreName: scoreChoice.name, preserve: ['pitch', 'onset', 'duration'], steps: draftFor().vocal };
  downloadBlob(new Blob([JSON.stringify(workflow, null, 2)], { type: 'application/json' }), '人声修音工作流.json');
});

byId('arranger-assign').addEventListener('click', async () => {
  if (busy || capture || !editableScore) return;
  clearResult();
  busy = true;
  updateView();
  try {
    await audioContext();
    if (!samples.some(Boolean)) {
      const takes = await loadPresetSamples(scoreChoice);
      takes.forEach((sample, index) => { samples[index] = sample; });
      starterCanon = false;
    }
    const plan = assignArrangement(editableScore);
    automaticSamples = null;
    arrangerNotice(plan.map(({ track, role, reason }) => `${samples[track].name} → ${arrangerRoles[role]}（${reason}）`).join('。'));
  } catch (error) { arrangerNotice(error.message, true); }
  finally { busy = false; updateView(); }
});

byId('arranger-use-range').addEventListener('click', () => {
  const start = byId('section-start').valueAsNumber;
  const length = byId('section-length').valueAsNumber;
  if (!Number.isFinite(start) || !Number.isFinite(length) || start < 0 || start >= editableScore.sourceDuration || length <= 0) {
    arrangerNotice('请先在钢琴卷帘填写有效的选段。', true);
    return;
  }
  setArrangerRange(start, Math.min(editableScore.sourceDuration, start + Math.min(30, length)));
  if (length > 30) arrangerNotice('已取曲谱选段的前 30 秒用于对比。');
});
byId('arranger-demo').addEventListener('click', () => prepareArrangementComparison(true));
byId('arranger-mode').addEventListener('change', event => {
  arrangerMode = event.target.value;
  drawArrangerMode();
  updateArrangerUI();
});
byId('arranger-show-key').addEventListener('click', () => {
  const input = byId('arranger-api-key');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  const button = byId('arranger-show-key');
  button.setAttribute('aria-pressed', String(show));
  button.textContent = show ? '隐藏密钥' : '显示密钥';
});
function markArrangerConnectionDirty() {
  if (arrangerConnectionDirty) return;
  arrangerConnectionDirty = true;
  arrangerMode = 'local';
  showArrangerConnectionStatus('设置有改动，保存后可切换到大模型。');
  drawArrangerMode();
  updateArrangerUI();
}
byId('arranger-provider').addEventListener('change', event => {
  const preset = arrangerPreset(event.target.value);
  byId('arranger-api-protocol').value = preset?.protocol ?? 'chat';
  byId('arranger-api-url').value = preset?.address ?? '';
  byId('arranger-api-model').value = preset?.model ?? '';
  byId('arranger-api-key').value = '';
  if (byId('arranger-api-key').type === 'text') byId('arranger-show-key').click();
  drawArrangerConnection();
  markArrangerConnectionDirty();
  updateArrangerUI();
});
for (const id of ['arranger-api-url', 'arranger-api-key', 'arranger-api-model', 'arranger-api-protocol']) {
  byId(id).addEventListener('input', markArrangerConnectionDirty);
}
byId('arranger-connection-form').addEventListener('submit', event => {
  event.preventDefault();
  if (busy || capture || mixRecording) return;
  try {
    const config = arrangerConnectionSettings(byId('arranger-api-url').value, byId('arranger-api-key').value, byId('arranger-api-model').value,
      byId('arranger-provider').value, byId('arranger-api-protocol').value);
    arrangerCustomConfig = config;
    arrangerConnectionDirty = false;
    arrangerMode = 'local';
    let saved = false;
    try {
      const { id, protocol, address, model } = config;
      localStorage.setItem(arrangerConnectionStorage, JSON.stringify({ id, protocol, address, model }));
      saved = true;
    } catch { /* Keep the settings in this page when storage is unavailable. */ }
    byId('arranger-api-url').value = config.address;
    byId('arranger-api-model').value = config.model;
    if (byId('arranger-api-key').type === 'text') byId('arranger-show-key').click();
    drawArrangerMode();
    updateArrangerUI();
    const next = config.enabled ? '想发起请求时，请切到「大模型」，再点「生成对比」。' : '补填 API Key 并保存后，才能切换到「大模型」。';
    showArrangerConnectionStatus(`${saved ? '设置已保存' : '设置已保留在当前页面'}，当前保持离线。${next}`);
  } catch (error) { showArrangerConnectionStatus(error.message, true); }
});
byId('arranger-cancel').addEventListener('click', () => arrangerPlanning?.abort());
byId('arranger-match').addEventListener('change', () => { if (comparison) selectComparison(comparison.active); });
byId('arranger-form').addEventListener('submit', event => {
  event.preventDefault();
  prepareArrangementComparison();
});
byId('arranger-play').addEventListener('click', () => comparisonRun ? pauseArrangementComparison() : playArrangementComparison());
for (const [index, id] of ['arranger-a', 'arranger-b'].entries()) byId(id).addEventListener('click', () => selectComparison(index));
function seekComparison(value) {
  if (!comparison) return;
  const next = value / 1000 * comparison.duration;
  const playing = Boolean(comparisonRun);
  pauseArrangementComparison();
  comparison.cursor = Math.min(next, comparison.duration - .015);
  if (playing) playArrangementComparison();
  else updateComparisonClock();
}
for (const id of ['arranger', 'vocal', 'range']) byId(`${id}-loop`).addEventListener('change', () => {
  if (!comparisonRun || (comparison?.kind ?? 'arranger') !== id) return;
  pauseArrangementComparison();
  playArrangementComparison();
});
byId('arranger-seek').addEventListener('input', event => seekComparison(event.target.valueAsNumber));
for (const id of ['arranger', 'vocal']) byId(`${id}-wave`).addEventListener('pointerdown', event => {
  if (!comparison || (comparison.kind ?? 'arranger') !== id) return;
  const bounds = event.currentTarget.getBoundingClientRect();
  if (bounds.width) seekComparison(bounded((event.clientX - bounds.left) / bounds.width, 0, 1) * 1000);
});
byId('arranger-apply').addEventListener('click', () => {
  const candidate = comparison?.candidate;
  if (!candidate || busy || capture || mixRecording) return;
  if (candidate.fingerprint !== projectFingerprint(false)) {
    clearArrangementComparison();
    arrangerNotice('工程已更新，请重新生成对比后再应用。', true);
    return;
  }
  const draft = draftFor();
  if (draft.arranger.length >= arrangerEditLimit) {
    arrangerNotice('当前曲谱已经应用 32 次编配改动。可先撤销最近的改动。', true);
    return;
  }
  if (candidate.demoSettings) {
    canonDemo = false;
    candidate.demoSettings.forEach((strip, index) => { Object.assign(channels[index], strip); drawEffects(index); });
    for (const [id, strip] of Object.entries(defaultBuses)) { Object.assign(buses[id], structuredClone(strip)); drawEffects(id); }
    automationEditor.select(0, 'level');
    syncAutomationPlacement();
  }
  starterCanon = false;
  automaticSamples = null;
  candidate.takes.forEach((take, index) => { samples[index] = take; });
  draft.arranger.push(candidate.edit);
  clearResult();
  updateView();
  arrangerNotice('已应用 B，可在时间线试听，保存工程后还能继续编辑。');
});
byId('arranger-undo').addEventListener('click', () => {
  const draft = draftFor();
  const removed = draft.arranger.pop();
  if (!removed) return;
  const track = removed.layer;
  if (samples[track]?.arrangerLayer && !timeline.hasTrack(track)
    && ![...drafts.values()].some(other => other.arranger.some(edit => edit.layer === track))) samples[track] = null;
  clearResult();
  updateView();
  arrangerNotice('已撤销最近一次选段改编。');
});

function snapshotMix() {
  const { arrangement, name, space } = lastMix;
  const tracks = lastMix.tracks.map(track => ({ ...track, ...structuredClone(channels[track.id]) }));
  const mixBuses = structuredClone(buses);
  return { tracks, name, options: { duration: arrangement.duration, space, buses: mixBuses,
    tail: studioRenderTail(space, tracks, mixBuses) } };
}

async function exportWav(index = null) {
  if (!lastMix || exporting || busy || capture) return;
  const { tracks, name, options } = snapshotMix();
  const stem = index !== null;
  const track = stem ? tracks.find(item => item.id === index) : null;
  if (stem && !track) return;
  exporting = true;
  updateView();
  status(stem ? `正在导出轨道 ${index + 1}。` : '正在用当前效果设置导出混音。');
  try {
    const buffer = await renderStudioAudio(tracks, { ...options, stem: stem ? index : undefined });
    const suffix = stem ? `-轨道${index + 1}-${track.effects.some(effect => !effect.bypass) ? '效果后' : '干声'}` : '-Tabletop Melody';
    downloadBlob(wavFile(buffer, { normalize: !stem }), `${name}${suffix}.wav`);
    status(stem ? `轨道 ${index + 1} 已导出，时长与混音对齐。` : '已按当前自动化、路由和效果设置生成 WAV。');
  } catch (error) { status(error.message, true); }
  finally { exporting = false; updateView(); }
}

byId('download').addEventListener('click', () => exportWav());
function exportStem(index) { return exportWav(index); }

byId('export-project').addEventListener('click', async () => {
  if (!lastMix || exporting || busy || capture) return;
  const bpm = lastMix.midi?.bpm ?? 120;
  const { tracks: sourceTracks, name, options } = snapshotMix();
  const labels = channels.map((_, index) => samples[index]?.name ?? `轨道 ${index + 1}`);
  exporting = true;
  updateView();
  status('正在导出 openDAW 工程。');
  try {
    const tracks = await Promise.all([...sourceTracks].sort((a, b) => a.id - b.id).map(async ({ id }) => ({ id, label: labels[id],
      buffer: await renderStudioAudio(sourceTracks, { ...options, stem: id }) })));
    downloadBlob(await makeDawProject(tracks, { bpm, name }), `${name}.dawproject`);
    status('工程已导出。在 openDAW 中导入 .dawproject，可继续编辑各轨。');
  } catch (error) { status(error.message, true); }
  finally { exporting = false; updateView(); }
});

byId('print-arrangement').addEventListener('click', async () => {
  if (!lastMix?.midi?.notes.length || busy || capture || mixRecording) return;
  const { name, activeTracks } = lastMix;
  const include = byId('include-score');
  busy = true;
  updateView();
  try {
    const score = await scoreFor(scoreChoice);
    const settings = samples.flatMap((sample, trackId) => sample ? [{ ...cutSample(sample), ...channels[trackId],
      trackId, level: 1, offset: 0, fadeIn: 0, fadeOut: 0 }] : []);
    const midi = arrangeScore(score, settings, { mode: byId('render-mode').value,
      speed: Number(byId('render-speed').value) / 100, transpose: Number(byId('transpose').value),
      feel: byId('render-feel').checked, soloActive: settings.some(track => track.solo && !track.mute) });
    const tracks = await Promise.all(activeTracks.filter(id => midi.notes.some(note => note.sample.trackId === id)).map(async id => {
      const notes = midi.notes.filter(note => note.sample.trackId === id);
      return { id, name: `${name} · ${samples[id].name}`, duration: midi.duration + .11,
        buffer: await renderScore({ notes, duration: midi.duration }, { preEffects: true, tail: .11 }) };
    }));
    include.checked = false;
    timeline.insertTracks(tracks, () => { include.checked = true; });
  } catch (error) { status(error.message, true); }
  finally { busy = false; updateView(); }
});

byId('generate').addEventListener('click', async () => {
  if (busy || capture) return;
  const fillStarter = canLoadSampleSounds();
  busy = true;
  updateView();
  status('正在准备各轨的播放音频。');
  const choice = scoreChoice;
  const cursor = timeline.cursor();
  const autoPlay = playWhenReady;
  playWhenReady = false;
  clearResult();
  stopPreview();
  try {
    const runningContext = await audioContext();
    if (fillStarter) {
      const examples = await loadPresetSamples(choice);
      examples.forEach((sample, index) => { samples[index] = sample; });
      automaticSamples = samples.map(sample => ({ sample, role: sample?.role }));
      starterCanon = false;
    }
    const include = byId('include-score').checked;
    const score = include && samples.some(Boolean) ? await scoreFor(choice) : null;
    const settings = channels.map(channel => ({ ...channel, level: 1, solo: channel.solo && !channel.mute, mute: false }));
    const selectedSamples = score ? scoreMixTakes(samples, settings) : [];
    const options = scorePlaybackOptions();
    const midi = score ? compileScore(score, selectedSamples, draftFor(choice).arranger, options, draftFor(choice).vocal) : null;
    const clips = arrangeClips(timeline.getClips(), settings, false);
    const notes = midi?.notes ?? [];
    if (!notes.length && !clips.length) throw new Error('没有可听的片段或音符，请检查静音和独听设置。');
    const arrangement = { notes, clips, duration: Math.max(notes.length ? midi.duration : 0, ...clips.map(clip => clip.time + clip.duration)) };
    const activeTracks = [...new Set([...notes.map(note => note.sample.trackId), ...clips.map(clip => clip.trackId)])];
    const space = byId('render-space').value;
    const tracks = await Promise.all(activeTracks.map(async id => ({ id, ...structuredClone(channels[id]),
      buffer: await renderScore(arrangementForTrack(arrangement, id), { preEffects: true }) })));
    const mixBuses = structuredClone(buses);
    const result = arrangement.duration <= 90 ? await renderStudioAudio(tracks, { space, duration: arrangement.duration, buses: mixBuses }) : null;
    const name = notes.length ? (choice.separateParts || choice.profile === 'ballad' ? `${choice.name} · 完整版` : choice.name) : '时间线混音';
    lastMix = { arrangement, midi, name, space, activeTracks, tracks };
    timeline.showScore(midi?.notes.length ? { ...midi, name } : null);
    player.load({ context: runningContext, tracks, buses: mixBuses, space, contentDuration: arrangement.duration });
    byId('result').hidden = false;
    if (result) showWave(result);
    else showLongMixWave(tracks);
    if (score) {
      paintRoll(score, midi);
      byId('score-meta').textContent = `${Math.round(midi.bpm)} BPM · 选段 ${seconds(score.duration)} / ${seconds(score.sourceDuration)}`;
      byId('score-strip').hidden = false;
    }
    byId('output-summary').textContent = `${name} · ${options.mode === 'solo' && !clips.length ? '原声独奏' : `${activeTracks.length} 条轨道`} · ${seconds(arrangement.duration)}`;
    status('试听已就绪，播放中可调整每轨效果。');
    if (autoPlay) {
      if (cursor < arrangement.duration) player.currentTime = cursor;
      player.play().catch(() => status('混音已就绪，点击「试听」播放。'));
    }
  } catch (error) { status(error.message, true); }
  finally { busy = false; updateView(); }
});

player.addEventListener('play', () => { stopPreview(); pauseArrangementComparison(); });
const canonCutoff = configureCanonDemo(channels, buses);
for (const id of [...channels.keys(), ...Object.keys(buses)]) drawEffects(id);
for (const cue of canonCues) {
  const item = document.createElement('li');
  const time = document.createElement('strong');
  time.textContent = `${cue.time}s`;
  item.append(time, cue.label);
  item.title = cue.description;
  byId('canon-cues').append(item);
}
automationEditor.select(0, canonCutoff);
syncAutomationPlacement();
refreshTransport();
populateScores();
restoreArrangerConnection();
drawArrangerMode();
if (location.hash === '#model-settings') byId('model-settings').open = true;
if (location.hash === '#vocal-workbench') byId('vocal-workbench').open = true;
drawStudioBoard();
updateView();
savedProjectFingerprint = projectFingerprint();
previewScore();
connectArrangerModel();
