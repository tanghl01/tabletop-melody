import { effectCatalog, isAutomatableEffect } from './effects.js';
import { mixChannelName, valueAtTime } from './mix-engine.js';
import { DEFAULT_TRACK_COUNT, MAX_PROJECT_SECONDS, MAX_TRACK_COUNT } from './project-limits.js';

const automationTracks = [0, 1, 2, 'group', 'aux', 'master',
  ...Array.from({ length: MAX_TRACK_COUNT - DEFAULT_TRACK_COUNT }, (_, index) => index + DEFAULT_TRACK_COUNT)];
const clampAutomation = (value, min, max) => Math.max(min, Math.min(max, value));

function targetsFor(settings, track) {
  const targets = [{ key: 'level', label: '音量 %', min: 0, max: 125, step: 1, value: settings.level * 100 }];
  if (typeof track === 'number') {
    targets.push({ key: 'pan', label: '声像', min: -100, max: 100, step: 1, value: settings.pan * 100 });
    targets.push({ key: 'send', label: '发送量 %', min: 0, max: 100, step: 1, value: settings.send * 100 });
  }
  settings.effects.forEach((effect, index) => {
    const spec = effectCatalog[effect.type];
    for (const [parameter, label, min, max, step] of spec.params) {
      if (!isAutomatableEffect(effect.type, parameter)) continue;
      targets.push({ key: `fx:${effect.id}:${parameter}`, label: `${index + 1} · ${spec.name} · ${label}`,
        min, max, step, value: effect.values[parameter], bypass: effect.bypass });
    }
  });
  return targets;
}

export function createAutomationEditor({ settingsFor, getDuration, getInlineDuration, getCursor, isLocked, onEdit, onChannel }) {
  const el = id => document.getElementById(id);
  const channel = el('automation-channel');
  const param = el('automation-target');
  const canvas = el('automation-curve');
  const context = canvas.getContext('2d');
  const timeField = el('automation-time');
  timeField.max = MAX_PROJECT_SECONDS;
  const valueField = el('automation-value');
  const marker = el('automation-cursor');
  let active;
  let settings;
  let selected;
  let drag;
  let displayedDuration = 30;
  let currentTime = 0;
  let inline = false;
  const length = () => inline ? getInlineDuration() : Math.max(.1, getDuration() || 30);
  const points = () => settings.automation[active.key] ?? [];
  const x = (time, width) => time / displayedDuration * width;
  const displayPadding = () => inline ? 15 : 30;
  const y = (value, height) => 7 + (1 - (value - active.min) / (active.max - active.min)) * (height - displayPadding());

  for (const [index, track] of automationTracks.entries()) {
    const option = new Option(mixChannelName(track), index);
    option.hidden = typeof track === 'number' && track >= DEFAULT_TRACK_COUNT;
    channel.add(option);
  }

  function controls() {
    const locked = isLocked();
    el('automation-delete').disabled = locked || !selected;
    el('automation-clear').disabled = locked || !points().length;
    for (const control of [channel, param, valueField, timeField, el('automation-write'), el('automation-at-cursor')]) control.disabled = locked;
  }

  function paint() {
    if (!active) return;
    displayedDuration = length();
    const width = Math.min(8192, Math.max(1, Math.round(canvas.clientWidth || 720)));
    const height = Math.max(1, Math.round(canvas.clientHeight || 130));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    context.clearRect(0, 0, width, height);
    const curve = points();
    const grid = [1, 2, 5, 10, 15, 30, 60, 120].find(step => step * width / displayedDuration >= 58) ?? 180;
    context.font = '11px system-ui';
    for (let time = 0; !inline && time <= displayedDuration; time += grid) {
      const column = x(time, width);
      context.fillStyle = '#e5e1ef';
      context.fillRect(column, 0, 1, height - 19);
      context.fillStyle = '#625b78';
      context.fillText(`${time}s`, column + 4, height - 4);
    }
    for (const percent of [0, .5, 1]) {
      context.fillStyle = '#e9e4f2';
      context.fillRect(0, y(active.min + percent * (active.max - active.min), height), width, 1);
    }
    const timeValues = [0, ...curve.filter(point => point.time > 0 && point.time < displayedDuration).map(point => point.time), displayedDuration];
    context.beginPath();
    timeValues.forEach((time, index) => {
      const px = x(time, width);
      const py = y(valueAtTime(curve, active.value, time), height);
      if (index === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    const bottom = height - (inline ? 0 : 19);
    context.lineTo(width, bottom);
    context.lineTo(0, bottom);
    context.closePath();
    context.fillStyle = '#eee6fb';
    context.globalAlpha = .72;
    context.fill();
    context.globalAlpha = 1;
    context.beginPath();
    timeValues.forEach((time, index) => {
      const px = x(time, width);
      const py = y(valueAtTime(curve, active.value, time), height);
      if (index === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    context.strokeStyle = curve.length ? '#6745ae' : '#aaa1bf';
    context.lineWidth = 2;
    context.stroke();
    for (const point of curve) {
      if (point.time > displayedDuration) continue;
      context.beginPath();
      context.arc(x(point.time, width), y(point.value, height), selected === point ? 5.5 : 4, 0, 2 * Math.PI);
      context.fillStyle = selected === point ? '#503090' : '#fff';
      context.fill();
      context.strokeStyle = '#6745ae';
      context.stroke();
    }
  }

  function tick(time) {
    if (!active) return;
    currentTime = time;
    const offset = Math.min(100, time / displayedDuration * 100);
    marker.style.left = `${offset}%`;
    const readout = el('automation-current');
    const text = active.bypass ? '效果已旁路' : `${time.toFixed(2)} 秒 · ${Number(valueAtTime(points(), active.value, time).toFixed(2))}`;
    if (readout.textContent !== text) readout.textContent = text;
  }

  function refresh() {
    const lastKey = param.value;
    const track = automationTracks[Number(channel.value)];
    const keep = settings === settingsFor(track) && active?.key === lastKey;
    settings = settingsFor(track);
    const choices = targetsFor(settings, track);
    param.replaceChildren(...choices.map(item => new Option(item.label, item.key)));
    if (choices.some(item => item.key === lastKey)) param.value = lastKey;
    active = choices.find(item => item.key === param.value);
    if (!keep || !points().includes(selected)) selected = undefined;
    valueField.min = active.min; valueField.max = active.max; valueField.step = active.step;
    displayedDuration = length();
    if (!selected) valueField.value = active.value;
    controls();
    paint();
    tick(currentTime);
  }

  function refreshValue() {
    const track = automationTracks[Number(channel.value)];
    const target = targetsFor(settingsFor(track), track).find(item => item.key === active.key);
    if (!target || target.value === active.value) return;
    active.value = target.value;
    if (!selected && !points().length) valueField.value = active.value;
    paint();
    tick(currentTime);
  }

  function drawChange() {
    controls();
    paint();
    tick(currentTime);
    onEdit();
  }

  function write(time, value, point) {
    const cleanTime = Number(clampAutomation(time, 0, MAX_PROJECT_SECONDS).toFixed(2));
    const cleanValue = Number(clampAutomation(value, active.min, active.max).toFixed(2));
    const existing = points().filter(item => item !== point && Math.abs(item.time - cleanTime) > .001);
    if (existing.length >= 128) return;
    selected = { time: cleanTime, value: cleanValue };
    settings.automation[active.key] = [...existing, selected].sort((a, b) => a.time - b.time);
    timeField.value = cleanTime;
    valueField.value = cleanValue;
    drawChange();
  }

  channel.addEventListener('change', () => { selected = undefined; refresh(); onChannel(); });
  param.addEventListener('change', () => { selected = undefined; refresh(); });
  el('automation-at-cursor').addEventListener('click', () => {
    selected = undefined;
    timeField.value = getCursor().toFixed(2);
    valueField.value = Number(valueAtTime(points(), active.value, getCursor()).toFixed(2));
    controls();
    paint();
  });
  el('automation-write').addEventListener('click', () => {
    if (Number.isFinite(timeField.valueAsNumber) && Number.isFinite(valueField.valueAsNumber)) {
      write(timeField.valueAsNumber, valueField.valueAsNumber);
    }
  });
  el('automation-delete').addEventListener('click', () => {
    settings.automation[active.key] = points().filter(point => point !== selected);
    selected = undefined;
    drawChange();
  });
  el('automation-clear').addEventListener('click', () => {
    delete settings.automation[active.key];
    selected = undefined;
    drawChange();
  });

  function cursorAt(event) {
    const bounds = canvas.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top, w: bounds.width, h: bounds.height };
  }

  function editAt(cursor, previous) {
    const time = clampAutomation(cursor.x / cursor.w, 0, 1) * displayedDuration;
    const ratio = clampAutomation(1 - (cursor.y - 7) / (cursor.h - displayPadding()), 0, 1);
    const value = Math.round((active.min + (active.max - active.min) * ratio) / active.step) * active.step;
    write(time, value, previous);
  }

  canvas.addEventListener('pointerdown', event => {
    if (isLocked() || event.button !== 0) return;
    const cursor = cursorAt(event);
    const hit = points().find(point => Math.hypot(x(point.time, cursor.w) - cursor.x, y(point.value, cursor.h) - cursor.y) < 10);
    if (hit) {
      selected = hit;
      timeField.value = hit.time;
      valueField.value = hit.value;
      controls();
      paint();
    } else editAt(cursor);
    if (!selected) return;
    drag = event.pointerId;
    canvas.setPointerCapture(drag);
  });
  canvas.addEventListener('pointermove', event => { if (drag === event.pointerId && selected && !isLocked()) editAt(cursorAt(event), selected); });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(event, () => { drag = undefined; });
  new ResizeObserver(paint).observe(canvas);
  return {
    refresh, refreshValue, tick,
    showTracks(count) {
      for (const [index, track] of automationTracks.entries()) channel.options[index].hidden = typeof track === 'number' && track >= count;
      if (channel.selectedOptions[0].hidden) {
        channel.value = 0;
        refresh();
        onChannel();
      }
    },
    setInline(value) { inline = value; paint(); tick(currentTime); },
    selection: () => ({ track: automationTracks[Number(channel.value)], key: param.value }),
    select(track, key) {
      channel.value = automationTracks.indexOf(track);
      refresh();
      if ([...param.options].some(option => option.value === key)) {
        param.value = key;
        refresh();
      }
    },
  };
}
