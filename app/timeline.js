import { extractPeaksFromBuffer } from './vendor/waveform-peaks.js';
import { DEFAULT_TRACK_COUNT, MAX_PROJECT_SECONDS, MAX_TRACK_COUNT } from './project-limits.js';

const projectEnd = MAX_PROJECT_SECONDS;
const minimumClip = .03;
const sourceDragType = 'application/x-tabletop-sample';
const clampTime = (time, low, high) => Math.min(high, Math.max(low, time));
const displayTime = time => `${time.toFixed(2)} 秒`;

function clipEnd(clip) {
  return clip.start + clip.duration;
}

function sourceEdges(clip) {
  const [part] = clip.parts;
  if (clip.parts.length !== 1 || part.at > .001 || Math.abs(part.length - clip.duration) > .001) return [0, clip.duration];
  return [-Math.min(clip.start, part.offset), Math.min(projectEnd - clip.start, part.buffer.duration - part.offset)];
}

function cutTimelineClip(clip, left, right) {
  const [part] = clip.parts;
  const parts = (left < 0 || right > clip.duration) && clip.parts.length === 1
    ? [{ ...part, at: 0, offset: part.offset + left, length: right - left }]
    : clip.parts.flatMap(source => {
      const start = Math.max(left, source.at);
      const end = Math.min(right, source.at + source.length);
      return end > start ? [{ ...source, at: start - left, offset: source.offset + start - source.at, length: end - start }] : [];
    });
  const duration = right - left;
  const fadeIn = clampTime((clip.fadeIn ?? 0) - Math.max(0, left), 0, duration);
  const fadeOut = clampTime((clip.fadeOut ?? 0) - Math.max(0, clip.duration - right), 0, duration - fadeIn);
  return { ...clip, start: clip.start + left, duration, fadeIn, fadeOut,
    parts: parts.map(part => ({ ...part, envelopes: part.envelopes?.map(envelope => ({ ...envelope, at: envelope.at - left })) })) };
}

const clipPeakCache = new WeakMap();

function plotClip(canvas, clip) {
  const width = canvas.width;
  const height = canvas.height;
  const pen = canvas.getContext('2d');
  pen.clearRect(0, 0, width, height);
  pen.fillStyle = getComputedStyle(canvas.parentElement).getPropertyValue('--clip-color').trim();
  let cached = clipPeakCache.get(clip.parts);
  if (cached?.width !== width || cached?.duration !== clip.duration) {
    const data = clip.parts.map(({ at, length, offset, buffer }) => {
      const samplesPerPixel = Math.max(1, Math.ceil(buffer.sampleRate * clip.duration / width));
      const peaks = extractPeaksFromBuffer(buffer, samplesPerPixel, false, Math.floor(offset * buffer.sampleRate),
        Math.min(buffer.length, Math.ceil((offset + length) * buffer.sampleRate)));
      return { left: width * at / clip.duration, span: width * length / clip.duration, peaks };
    });
    let strongest = 0;
    for (const { peaks } of data) {
      for (const channel of peaks.data) {
        for (const value of channel) strongest = Math.max(strongest, Math.abs(value));
      }
    }
    cached = { width, duration: clip.duration, data, gain: Math.max(1, Math.min(12, 24576 / Math.max(1, strongest))) };
    clipPeakCache.set(clip.parts, cached);
  }
  for (const { left, span, peaks } of cached.data) {
    const bands = Math.min(peaks.data.length, 2);
    const band = height / bands;
    for (let channel = 0; channel < bands; channel++) {
      const center = band * (channel + .5);
      pen.globalAlpha = .2;
      pen.fillRect(left, center, span, 1);
      pen.globalAlpha = .86;
      const values = peaks.data[channel];
      const step = span / peaks.length;
      for (let i = 0; i < peaks.length; i++) {
        const amplitude = band * .49 * cached.gain / 32768;
        const top = values[i * 2 + 1] * amplitude;
        const bottom = values[i * 2] * amplitude;
        pen.fillRect(left + i * step, center - top, Math.max(1, step), Math.max(1, top - bottom));
      }
    }
  }
}

function drawMidiRegions(lane, notes, track, scale, beatsPerSecond, label) {
  if (!notes.length) return;
  const groupDuration = 8 / beatsPerSecond;
  const bass = Math.min(...notes.map(note => note.pitch));
  const range = Math.max(8, Math.max(...notes.map(note => note.pitch)) - bass);
  const groups = new Map();
  for (const note of notes) {
    const start = Math.floor(note.time / groupDuration) * groupDuration;
    if (!groups.has(start)) groups.set(start, []);
    groups.get(start).push(note);
  }
  for (const [start, group] of groups) {
    const duration = Math.max(.06, Math.max(...group.map(note => note.time + note.duration)) - start);
    const region = document.createElement('div');
    region.className = 'midi-region';
    region.dataset.track = track;
    region.style.left = `${start * scale}px`;
    region.style.width = `${duration * scale}px`;
    const title = document.createElement('strong');
    title.textContent = label;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(3, Math.min(1800, Math.ceil(duration * scale * 2)));
    canvas.height = 64;
    const context = canvas.getContext('2d');
    const palette = ['#7853ba', '#297e66', '#ac6453', '#37698c', '#9a641f', '#854969'];
    context.fillStyle = palette[track];
    for (const note of group) {
      const x = (note.time - start) / duration * canvas.width;
      const y = 55 - (note.pitch - bass) / range * 47;
      context.globalAlpha = .45 + note.velocity * .5;
      context.fillRect(x, y, Math.max(2, note.duration / duration * canvas.width), 4);
    }
    region.append(title, canvas);
    lane.append(region);
  }
}

export function createTimeline({ onEdit, onSeek, onEffects, onAutomation, onSelection, onToggle, onMarker, getTrackState,
  message, getTrackName, getSample, isLocked, getSongLength }) {
  const el = id => document.getElementById(id);
  const sheet = el('clip-sheet');
  const ruler = el('clip-ruler');
  const lanes = [];
  const names = [];
  const playhead = el('clip-playhead');
  const arrangerMarker = el('arranger-marker');
  const studioRangeMarker = el('studio-range-marker');
  const picker = el('clip-lane-picker');
  let trackCount = DEFAULT_TRACK_COUNT;
  for (let index = 0; index < MAX_TRACK_COUNT; index++) {
    const rail = document.createElement('div');
    rail.className = 'clip-rail clip-track-name';
    const lane = document.createElement('div');
    lane.className = 'clip-lane';
    lane.dataset.track = index;
    lane.setAttribute('aria-label', `第 ${index + 1} 轨`);
    lane.hidden = rail.hidden = index >= trackCount;
    names.push(rail);
    lanes.push(lane);
    playhead.before(rail, lane);
    const option = new Option(`第 ${index + 1} 轨`, index);
    option.hidden = lane.hidden;
    picker.add(option);
  }
  const viewport = el('clip-viewport');
  const headers = names.map((rail, index) => {
    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'rail-track';
    name.setAttribute('aria-label', `选择轨道 ${index + 1}`);
    name.addEventListener('click', () => activateTrack(index));
    const actions = document.createElement('div');
    actions.className = 'rail-actions';
    const railButton = (text, label, action) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'rail-effects';
      button.textContent = text;
      button.setAttribute('aria-label', label);
      button.title = label;
      button.addEventListener('click', action);
      actions.append(button);
      return button;
    };
    const mute = railButton('M', `时间线轨道 ${index + 1} 静音`, () => onToggle(index, 'mute'));
    const solo = railButton('S', `时间线轨道 ${index + 1} 独听`, () => onToggle(index, 'solo'));
    railButton('FX', `打开轨道 ${index + 1} 效果链`, () => { activateTrack(index); onEffects(index); });
    const automation = railButton('A', `轨道 ${index + 1} 自动化`, () => { activateTrack(index); onAutomation(index); });
    const meter = document.createElement('meter');
    meter.min = 0;
    meter.max = 1;
    meter.setAttribute('aria-label', `轨道 ${index + 1} 电平`);
    rail.append(name, actions, meter);
    const curveName = document.createElement('div');
    curveName.className = 'clip-rail curve-rail';
    curveName.hidden = true;
    curveName.textContent = '自动化';
    const curve = document.createElement('div');
    curve.className = 'clip-curve';
    curve.dataset.track = index;
    curve.hidden = true;
    lanes[index].after(curveName, curve);
    return { name, meter, mute, solo, automation, curve, curveName };
  });
  const history = [];
  let clips = [];
  let selection = new Set();
  let clipboard = [];
  let nextId = 1;
  let position = 0;
  let track = 0;
  let gesture;
  let scoreRegions;
  let timelineDuration = 15;
  let shownCurve;
  let shownClip;
  let arrangerWindow;
  let studioRange;
  let studioMarkers = [];
  let arrangerPosition;
  let ready = false;
  const px = () => Number(el('clip-zoom').value);
  const picked = () => clips.filter(clip => selection.has(clip.id));
  const snap = value => {
    const interval = Number(el('clip-snap').value);
    return interval > 0 ? Math.round(value / interval) * interval : value;
  };
  const fromPointer = (event, lane) => (event.clientX - lane.getBoundingClientRect().left) / px();
  function updateArrangerMarker() {
    arrangerMarker.hidden = !arrangerWindow;
    if (!arrangerWindow) return;
    arrangerMarker.style.left = `calc(var(--track-rail) + ${arrangerWindow.start * px()}px)`;
    arrangerMarker.style.width = `${(arrangerWindow.end - arrangerWindow.start) * px()}px`;
    arrangerMarker.dataset.preview = Number.isFinite(arrangerPosition);
    if (Number.isFinite(arrangerPosition)) arrangerMarker.style.setProperty('--arranger-position', `${arrangerPosition * px()}px`);
  }

  function drawStudioSelection() {
    const start = Math.min(studioRange?.start ?? 0, timelineDuration);
    const end = Math.min(studioRange?.end ?? 0, timelineDuration);
    studioRangeMarker.hidden = end <= start;
    studioRangeMarker.style.left = `calc(var(--track-rail) + ${start * px()}px)`;
    studioRangeMarker.style.width = `${Math.max(0, end - start) * px()}px`;
    for (const pin of ruler.querySelectorAll('.studio-timeline-pin')) pin.remove();
    for (const [index, marker] of studioMarkers.entries()) {
      if (marker.time > timelineDuration) continue;
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'studio-timeline-pin';
      pin.textContent = marker.name;
      pin.title = `${marker.name} · ${displayTime(marker.time)}`;
      pin.style.left = `${Math.min(marker.time * px(), Math.max(0, timelineDuration * px() - 24))}px`;
      pin.addEventListener('click', event => {
        event.stopPropagation();
        if (isLocked()) return;
        keepCursor(marker.time, true);
        onMarker?.(index);
      });
      ruler.append(pin);
    }
  }

  function activateTrack(index) {
    track = index;
    selection = new Set();
    updateSelection();
  }

  function refreshTrackButtons() {
    for (const [index, header] of headers.entries()) {
      const settings = getTrackState(index);
      header.name.setAttribute('aria-pressed', index === track);
      header.mute.setAttribute('aria-pressed', settings.mute);
      header.solo.setAttribute('aria-pressed', settings.solo);
      header.mute.disabled = header.solo.disabled = settings.disabled;
      header.automation.setAttribute('aria-expanded', index === shownCurve);
    }
  }

  function updateWaveCursor() {
    const marker = el('wave-clip-cursor');
    const relative = shownClip ? position - shownClip.start : -1;
    marker.hidden = !shownClip || relative < 0 || relative > shownClip.duration;
    if (!marker.hidden) marker.style.left = `${100 * relative / shownClip.duration}%`;
    const canTrim = !isLocked() && shownClip && relative >= minimumClip && relative <= shownClip.duration - minimumClip;
    el('trim-at-start').disabled = el('trim-at-end').disabled = !canTrim;
  }

  function updateWaveClip(clip) {
    if (shownClip !== clip) {
      shownClip = clip;
      el('wave-empty').hidden = Boolean(clip);
      el('wave-clip').hidden = !clip;
      if (clip) {
        el('wave-clip-name').textContent = clip.name;
        el('wave-clip-time').textContent = `${displayTime(clip.start)} – ${displayTime(clipEnd(clip))}`;
        const shape = el('wave-clip-shape');
        shape.dataset.track = clip.track;
        shape.style.setProperty('--fade-in-width', `${100 * (clip.fadeIn ?? 0) / clip.duration}%`);
        shape.style.setProperty('--fade-out-width', `${100 * (clip.fadeOut ?? 0) / clip.duration}%`);
        plotClip(el('clip-detail-wave'), clip);
      }
    }
    updateWaveCursor();
  }

  function refreshControls() {
    const locked = isLocked();
    const selected = picked();
    const one = selected[0];
    el('clip-import').disabled = locked;
    el('clip-split').disabled = locked || selected.length !== 1 || position - one.start < minimumClip || clipEnd(one) - position < minimumClip;
    el('clip-glue').disabled = locked || selected.length < 2 || selected.some(item => item.track !== one.track);
    el('clip-copy').disabled = locked || !selected.length;
    el('clip-paste').disabled = locked || !clipboard.length;
    el('clip-delete').disabled = locked || !selected.length;
    el('clip-undo').disabled = locked || !history.length;
    el('clip-inspector').hidden = selected.length !== 1;
    if (selected.length === 1) {
      el('clip-inspector-name').textContent = one.name;
      el('clip-start').value = Number(one.start.toFixed(3));
      el('clip-length').value = Number(one.duration.toFixed(3));
      el('clip-fade-in').value = Number((one.fadeIn ?? 0).toFixed(3));
      el('clip-fade-out').value = Number((one.fadeOut ?? 0).toFixed(3));
      el('clip-lane-picker').value = one.track;
    }
    for (const control of el('clip-inspector').querySelectorAll('input,select,button')) control.disabled = locked;
    el('clip-count').textContent = `${clips.length} 个片段`;
    el('clip-selection').textContent = selected.length === 1 ? `${one.name} · ${displayTime(one.duration)}` : selected.length ? `已选 ${selected.length} 个片段` : '';
    updateWaveClip(selected.length === 1 ? one : undefined);
  }

  function keepCursor(time, seek = false) {
    position = clampTime(time, 0, projectEnd);
    el('clip-playhead').style.left = `calc(var(--track-rail) + ${position * px()}px)`;
    el('clip-position').textContent = displayTime(position);
    if (seek) onSeek(position);
    const selected = picked();
    el('clip-split').disabled = isLocked() || selected.length !== 1 || position - selected[0].start < minimumClip || clipEnd(selected[0]) - position < minimumClip;
    updateWaveCursor();
  }

  function updateSelection() {
    for (const node of sheet.querySelectorAll('.audio-clip')) node.setAttribute('aria-pressed', selection.has(Number(node.dataset.clip)));
    for (let i = 0; i < trackCount; i++) lanes[i].classList.toggle('active-lane', i === track);
    refreshControls();
    if (ready) {
      refreshTrackButtons();
      onSelection(track, picked());
    }
  }

  function renderClips() {
    const furthest = Math.max(15, getSongLength() + 3, (scoreRegions?.duration ?? 0) + 3, ...clips.map(clip => clipEnd(clip) + 3));
    const length = Math.min(projectEnd, Math.ceil(furthest / 5) * 5);
    timelineDuration = length;
    sheet.style.setProperty('--timeline-length', `${length * px()}px`);
    updateArrangerMarker();
    const beat = scoreRegions ? 60 / scoreRegions.bpm : 1;
    sheet.style.setProperty('--timeline-grid', `${beat * px()}px`);
    sheet.style.setProperty('--timeline-major', `${beat * (scoreRegions ? 4 : 5) * px()}px`);
    ruler.replaceChildren();
    const step = scoreRegions ? beat * 4 * (beat * 4 * px() < 52 ? 2 : 1) : px() >= 65 ? 1 : px() > 32 ? 2 : 5;
    for (let time = 0; time < length; time += step) {
      const marker = document.createElement('span');
      marker.textContent = scoreRegions ? `小节 ${1 + Math.round(time / (beat * 4))}` : `${time}s`;
      marker.style.left = `${time * px()}px`;
      ruler.append(marker);
    }
    drawStudioSelection();
    lanes.forEach((lane, index) => {
      headers[index].name.textContent = getTrackName(index);
      lane.replaceChildren();
      if (scoreRegions) drawMidiRegions(lane, scoreRegions.notes.filter(note => note.sample.trackId === index), index, px(), 1 / beat, scoreRegions.name);
      for (const clip of clips.filter(item => item.track === index)) {
        const node = document.createElement('div');
        node.className = 'audio-clip';
        node.classList.toggle('short', clip.duration * px() < 18);
        node.dataset.clip = clip.id;
        node.dataset.track = clip.track;
        node.tabIndex = 0;
        node.setAttribute('role', 'button');
        node.setAttribute('aria-label', `${clip.name}，第 ${clip.track + 1} 轨，起点 ${displayTime(clip.start)}，时长 ${displayTime(clip.duration)}`);
        node.style.left = `${clip.start * px()}px`;
        node.style.width = `${Math.max(4, clip.duration * px())}px`;
        const title = document.createElement('strong');
        title.textContent = clip.name;
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(1800, Math.max(12, Math.round(clip.duration * px() * 2)));
        canvas.height = 64;
        canvas.setAttribute('aria-hidden', 'true');
        node.append(title, canvas);
        for (const mode of ['left', 'right']) {
          const handle = document.createElement('span');
          handle.className = `clip-handle ${mode}`;
          handle.dataset.trim = mode;
          handle.title = mode === 'left' ? '拖动裁剪起点' : '拖动裁剪终点';
          handle.setAttribute('aria-hidden', 'true');
          node.append(handle);
        }
        lane.append(node);
        plotClip(canvas, clip);
      }
    });
    keepCursor(position);
    updateSelection();
  }

  function commit(next, ids, text, restore) {
    history.push({ clips, selection, track, restore });
    if (history.length > 40) history.shift();
    clips = next;
    selection = new Set(ids);
    renderClips();
    onEdit();
    if (text) message(text);
  }

  function insert(sample, start = position, destination = track) {
    if (!sample || isLocked()) return;
    const buffer = sample.buffer;
    const length = Math.min(buffer.duration, projectEnd);
    if (length < minimumClip) { message('至少需要 0.03 秒的音频。', true); return; }
    const clip = { id: nextId++, name: sample.name, track: destination, start: clampTime(snap(start), 0, projectEnd - length),
      duration: length, parts: [{ at: 0, length, offset: 0, buffer }] };
    track = destination;
    commit([...clips, clip], [clip.id], `已将「${clip.name}」加入第 ${destination + 1} 轨。`);
  }

  function replaceClip(clip) {
    track = clip.track;
    commit(clips.map(item => item.id === clip.id ? clip : item), [clip.id]);
  }

  const commands = {
    split() {
      const [clip] = picked();
      const at = position - clip.start;
      const left = cutTimelineClip(clip, 0, at);
      const right = { ...cutTimelineClip(clip, at, clip.duration), id: nextId++ };
      commit(clips.flatMap(item => item === clip ? [left, right] : [item]), [left.id, right.id], `已在 ${displayTime(position)} 分割。`);
    },
    glue() {
      const selected = picked().sort((a, b) => a.start - b.start);
      const first = selected[0];
      const end = Math.max(...selected.map(clipEnd));
      const parts = selected.flatMap(clip => {
        const delta = clip.start - first.start;
        return clip.parts.map(part => {
          const envelopes = (part.envelopes ?? []).map(envelope => ({ ...envelope, at: envelope.at + delta }));
          if (clip.fadeIn || clip.fadeOut) envelopes.push({ at: delta, duration: clip.duration, fadeIn: clip.fadeIn ?? 0, fadeOut: clip.fadeOut ?? 0 });
          return { ...part, at: part.at + delta, envelopes };
        });
      });
      const glued = { ...first, name: `${first.name} · 拼接`, duration: end - first.start, fadeIn: 0, fadeOut: 0, parts };
      commit([...clips.filter(clip => !selection.has(clip.id)), glued], [glued.id], '已拼接同一轨的片段，保留原来的位置和间隔。');
    },
    copy() {
      clipboard = picked().sort((a, b) => a.start - b.start);
      refreshControls();
      message(`已复制 ${clipboard.length} 个片段。`);
    },
    paste() {
      const first = clipboard[0];
      const span = Math.max(...clipboard.map(clipEnd)) - first.start;
      const start = clampTime(snap(position), 0, projectEnd - span);
      const pasted = clipboard.map(clip => ({ ...clip, id: nextId++, start: start + clip.start - first.start,
        track: clampTime(track + clip.track - first.track, 0, trackCount - 1) }));
      commit([...clips, ...pasted], pasted.map(clip => clip.id), `已粘贴 ${pasted.length} 个片段。`);
    },
    delete() { commit(clips.filter(clip => !selection.has(clip.id)), [], '已删除所选片段。'); },
    undo() {
      const previous = history.pop();
      ({ clips, selection, track } = previous);
      previous.restore?.();
      renderClips();
      onEdit();
      message('已撤销上次时间线编辑。');
    },
  };
  for (const [key, action] of Object.entries(commands)) el(`clip-${key}`).addEventListener('click', action);
  el('clip-zoom').addEventListener('change', renderClips);
  el('clip-apply').addEventListener('click', () => {
    const [clip] = picked();
    const time = el('clip-start').valueAsNumber;
    const length = el('clip-length').valueAsNumber;
    const inTime = el('clip-fade-in').valueAsNumber;
    const outTime = el('clip-fade-out').valueAsNumber;
    if (!clip || ![time, length, inTime, outTime].every(Number.isFinite)) return;
    const [, available] = sourceEdges({ ...clip, start: 0 });
    const duration = clampTime(length, minimumClip, available);
    const fadeIn = clampTime(inTime, 0, duration);
    const fadeOut = clampTime(outTime, 0, duration - fadeIn);
    const changed = cutTimelineClip(clip, 0, duration);
    replaceClip({ ...changed, start: clampTime(time, 0, projectEnd - duration),
      track: Number(el('clip-lane-picker').value), fadeIn, fadeOut });
  });
  el('clip-detail-wave').addEventListener('click', event => {
    if (!shownClip || isLocked()) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    keepCursor(shownClip.start + (event.clientX - bounds.left) / bounds.width * shownClip.duration, true);
  });
  el('trim-at-start').addEventListener('click', () => {
    if (shownClip) replaceClip(cutTimelineClip(shownClip, position - shownClip.start, shownClip.duration));
  });
  el('trim-at-end').addEventListener('click', () => {
    if (shownClip) replaceClip(cutTimelineClip(shownClip, 0, position - shownClip.start));
  });

  function selectClip(clip, multiple) {
    track = clip.track;
    selection = multiple ? new Set(selection) : new Set([clip.id]);
    if (multiple) selection.has(clip.id) ? selection.delete(clip.id) : selection.add(clip.id);
    updateSelection();
  }

  sheet.addEventListener('pointerdown', event => {
    if (event.button !== 0 || isLocked()) return;
    const node = event.target.closest('.audio-clip');
    const lane = event.target.closest('.clip-lane');
    if (!node) {
      if (!lane && !ruler.contains(event.target)) return;
      if (lane) {
        track = Number(lane.dataset.track);
        selection = new Set();
      }
      keepCursor(clampTime(snap(fromPointer(event, lane ?? ruler)), 0, projectEnd), true);
      updateSelection();
      return;
    }
    const clip = clips.find(item => item.id === Number(node.dataset.clip));
    selectClip(clip, event.shiftKey);
    if (event.shiftKey) return;
    gesture = { clip, node, mode: event.target.dataset.trim, x0: event.clientX, y0: event.clientY, next: clip };
    sheet.setPointerCapture(event.pointerId);
    if (event.pointerType === 'mouse') event.preventDefault();
  });

  sheet.addEventListener('pointermove', event => {
    if (!gesture) return;
    const { clip, node, mode, x0, y0 } = gesture;
    if (!gesture.dragging && Math.hypot(event.clientX - x0, event.clientY - y0) < 4) return;
    gesture.dragging = true;
    const delta = (event.clientX - x0) / px();
    const [minimum, maximum] = sourceEdges(clip);
    if (mode === 'left') {
      const left = clampTime(snap(clip.start + delta) - clip.start, minimum, clip.duration - minimumClip);
      gesture.next = cutTimelineClip(clip, left, clip.duration);
    } else if (mode === 'right') {
      const right = clampTime(snap(clipEnd(clip) + delta) - clip.start, minimumClip, maximum);
      gesture.next = cutTimelineClip(clip, 0, right);
    } else {
      const destination = lanes.findIndex(lane => {
        const bounds = lane.getBoundingClientRect();
        return event.clientY >= bounds.top && event.clientY < bounds.bottom;
      });
      gesture.next = { ...clip, start: clampTime(snap(clip.start + delta), 0, projectEnd - clip.duration), track: destination < 0 ? clip.track : destination };
      node.style.transform = `translateY(${lanes[gesture.next.track].offsetTop - lanes[clip.track].offsetTop}px)`;
    }
    node.classList.add('dragging');
    node.style.left = `${gesture.next.start * px()}px`;
    node.style.width = `${Math.max(4, gesture.next.duration * px())}px`;
  });

  sheet.addEventListener('pointerup', event => {
    if (!gesture) return;
    const { next, dragging, mode } = gesture;
    gesture = null;
    if (dragging) replaceClip(next);
    else if (!mode) keepCursor(snap(fromPointer(event, lanes[next.track])), true);
  });
  sheet.addEventListener('pointercancel', () => { gesture = null; renderClips(); });

  sheet.addEventListener('keydown', event => {
    const key = event.key.toLowerCase();
    const shortcut = event.ctrlKey || event.metaKey;
    const action = shortcut ? { c: 'copy', v: 'paste', z: 'undo' }[key] : { delete: 'delete', backspace: 'delete', s: 'split' }[key];
    if (action && !el(`clip-${action}`).disabled) { event.preventDefault(); commands[action](); return; }
    const focused = event.target.closest('.audio-clip');
    if (!focused || isLocked()) return;
    const clip = clips.find(item => item.id === Number(focused.dataset.clip));
    if (key === 'enter' || key === ' ') { event.preventDefault(); selectClip(clip, event.shiftKey); return; }
    const direction = { arrowleft: -1, arrowright: 1, arrowup: -1, arrowdown: 1 }[key];
    if (!direction) return;
    event.preventDefault();
    const horizontal = key === 'arrowleft' || key === 'arrowright';
    replaceClip({ ...clip, start: horizontal ? clampTime(clip.start + direction * (Number(el('clip-snap').value) || .1), 0, projectEnd - clip.duration) : clip.start,
      track: horizontal ? clip.track : clampTime(clip.track + direction, 0, trackCount - 1) });
    sheet.querySelector(`[data-clip="${clip.id}"]`)?.focus();
  });

  for (const lane of lanes) {
    lane.addEventListener('dragover', event => { if (!isLocked() && event.dataTransfer.types.includes(sourceDragType)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } });
    lane.addEventListener('drop', event => {
      if (isLocked() || !event.dataTransfer.types.includes(sourceDragType)) return;
      event.preventDefault();
      insert(getSample(Number(event.dataTransfer.getData(sourceDragType))), fromPointer(event, lane), Number(lane.dataset.track));
    });
  }
  renderClips();
  ready = true;
  return {
    insert, setCursor: keepCursor, refresh: renderClips, currentTrack: () => track, cursor: () => position,
    selectTrack: activateTrack, refreshTrackButtons,
    showArrangerWindow(range) { arrangerWindow = range; updateArrangerMarker(); },
    setArrangerPosition(time) { arrangerPosition = time; updateArrangerMarker(); },
    showStudioSelection(range, markers) { studioRange = range; studioMarkers = markers; drawStudioSelection(); },
    showTracks(count) {
      if (trackCount === count) return;
      trackCount = count;
      lanes.forEach((lane, index) => {
        lane.hidden = names[index].hidden = picker.options[index].hidden = index >= count;
      });
      if (track >= count) activateTrack(count - 1);
    },
    duration: () => timelineDuration,
    showAutomation(index, graph) {
      shownCurve = index;
      for (const [i, header] of headers.entries()) header.curve.hidden = header.curveName.hidden = i !== index;
      if (index !== undefined && graph.parentElement !== headers[index].curve) headers[index].curve.append(graph);
      refreshTrackButtons();
    },
    restoreClips(restored, cursor) {
      history.length = 0;
      clipboard = [];
      gesture = null;
      selection = new Set();
      track = 0;
      clips = restored.map(clip => ({ ...clip, id: nextId++ }));
      position = cursor;
      renderClips();
      viewport.scrollLeft = Math.max(0, position * px() - 24);
    },
    follow(time) {
      const left = time * px();
      const available = viewport.clientWidth - names[0].offsetWidth;
      if (left < viewport.scrollLeft || left > viewport.scrollLeft + available - 18) viewport.scrollLeft = Math.max(0, left - available * .16);
    },
    setLevels(levels) { headers.forEach(({ meter }, index) => { meter.value = levels[index]; }); },
    showScore(value) { scoreRegions = value; renderClips(); },
    insertTracks(tracks, restore) {
      const added = tracks.map(({ id, buffer, name, duration }) => {
        const length = Math.min(duration, projectEnd, buffer.duration);
        return { id: nextId++, name, track: id, start: 0, duration: length, parts: [{ at: 0, length, offset: 0, buffer }] };
      });
      commit([...clips, ...added], added.map(clip => clip.id), `已加入 ${added.length} 条曲谱音频片段。`, restore);
    },
    getClips: () => clips, hasTrack: index => clips.some(clip => clip.track === index),
    setSourceDrag(event, index) { event.dataTransfer.setData(sourceDragType, String(index)); event.dataTransfer.effectAllowed = 'copy'; },
  };
}
