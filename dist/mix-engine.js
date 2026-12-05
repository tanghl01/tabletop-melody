import { createEffect, effectTail, makeEffectRack } from './effects.js';

const busNames = { group: '编组总线', aux: '发送返回', master: '主输出' };

export function createMixerBuses() {
  const reverb = createEffect('reverb');
  reverb.values.mix = 100;
  return { group: { level: 1, effects: [], automation: {} }, aux: { level: 1, effects: [reverb], automation: {} },
    master: { level: 1, effects: [], automation: {} } };
}

export function mixChannelName(id) {
  return busNames[id] ?? `轨道 ${id + 1}`;
}

export function valueAtTime(points, fallback, time) {
  if (!points?.length) return fallback;
  const next = points.findIndex(point => point.time >= time);
  if (next < 0) return points.at(-1).value;
  if (next === 0) return points[0].value;
  const before = points[next - 1];
  const after = points[next];
  return before.value + (after.value - before.value) * (time - before.time) / (after.time - before.time);
}

function programMixParam(param, fallback, points, timing, transform = value => value) {
  const { when, offset, loop, length, smooth } = timing;
  param.cancelScheduledValues(when);
  const initial = transform(valueAtTime(points, fallback, offset));
  if (!points?.length && smooth) param.setTargetAtTime(initial, when, .014);
  else param.setValueAtTime(initial, when);
  if (!points?.length) return;
  const laps = loop ? Math.max(2, Math.ceil(12 / length)) : 1;
  let at = when - offset;
  for (let lap = 0; lap < laps; lap++, at += length) {
    if (lap) param.setValueAtTime(transform(valueAtTime(points, fallback, 0)), at);
    for (const point of points) {
      if ((!lap && point.time <= offset) || (loop && point.time >= length)) continue;
      param.linearRampToValueAtTime(transform(point.value), at + point.time);
    }
    if (loop) param.linearRampToValueAtTime(transform(valueAtTime(points, fallback, length)), at + length - .000001);
  }
}

export function studioEffectTail(tracks, buses) {
  function longest(chain = [], automation = {}) {
    return effectTail(chain.map(effect => {
      if (effect.type !== 'delay') return effect;
      const values = { ...effect.values };
      for (const key of ['milliseconds', 'feedback']) {
        const points = automation[`fx:${effect.id}:${key}`];
        if (points?.length) values[key] = Math.max(values[key], ...points.map(point => point.value));
      }
      return { ...effect, values };
    }));
  }
  const inserts = Math.max(0, ...tracks.map(track => longest(track.effects, track.automation)));
  if (!buses) return inserts;
  const group = tracks.some(track => track.output === 'group') ? longest(buses.group.effects, buses.group.automation) : 0;
  const aux = tracks.some(track => track.send > 0 || track.automation?.send?.some(point => point.value > 0))
    ? longest(buses.aux.effects, buses.aux.automation) : 0;
  return inserts + Math.max(group, aux) + longest(buses.master.effects, buses.master.automation);
}

// Each channel is a stereo insert rack, fader, pan and mute gate. Audio sources
// stay connected to the channel input when routing, automation or inserts change.
export function createStudioGraph(context, destination, tracks, buses, { stem = false, meters = false } = {}) {
  const strips = new Map();
  const owns = [];

  function makeStrip(id, settings) {
    const input = context.createGain();
    input.channelCount = 2;
    input.channelCountMode = 'explicit';
    const fader = context.createGain();
    const panner = context.createStereoPanner();
    const gate = context.createGain();
    fader.connect(panner).connect(gate);
    const strip = { input, fader, panner, gate, output: gate, pending: 0, retiring: new Map() };
    owns.push(input, fader, panner, gate);
    if (meters) {
      strip.meter = context.createAnalyser();
      strip.meter.fftSize = 256;
      strip.samples = new Float32Array(strip.meter.fftSize);
      gate.connect(strip.meter);
      strip.output = strip.meter;
      owns.push(strip.meter);
    }
    strip.active = makeRack(strip, settings.effects, 1);
    strips.set(id, strip);
    return strip;
  }

  function makeRack(strip, effects, amount) {
    const rack = makeEffectRack(context, effects);
    const blend = context.createGain();
    blend.gain.value = amount;
    strip.input.connect(rack.input);
    rack.output.connect(blend).connect(strip.fader);
    return { rack, blend };
  }

  const head = !stem && buses ? makeStrip('master', buses.master) : null;
  const master = head?.input ?? destination;
  head?.output.connect(destination);
  const group = head ? makeStrip('group', buses.group) : null;
  const aux = head ? makeStrip('aux', buses.aux) : null;
  group?.output.connect(master);
  aux?.output.connect(master);
  for (const track of tracks) {
    const strip = makeStrip(track.id, track);
    if (!group) { strip.output.connect(master); continue; }
    strip.direct = context.createGain();
    strip.group = context.createGain();
    strip.send = context.createGain();
    strip.output.connect(strip.direct).connect(master);
    strip.output.connect(strip.group).connect(group.input);
    strip.output.connect(strip.send).connect(aux.input);
    owns.push(strip.direct, strip.group, strip.send);
  }

  function configureEffects(strip, settings, timing) {
    (settings.effects ?? []).forEach((effect, index) => {
      for (const [key, value] of Object.entries(effect.values)) {
        for (const [param, transform] of strip.active.rack.targets(index, key)) {
          programMixParam(param, value, settings.automation?.[`fx:${effect.id}:${key}`], timing, transform);
        }
      }
    });
  }

  function configure(strip, settings, timing, audible = true) {
    if (!strip) return;
    const { automation = {} } = settings;
    programMixParam(strip.fader.gain, settings.level ?? 1, automation.level, timing,
      value => value * (automation.level?.length ? .01 : 1));
    programMixParam(strip.panner.pan, settings.pan ?? 0, automation.pan, timing,
      value => value * (automation.pan?.length ? .01 : 1));
    programMixParam(strip.gate.gain, audible ? 1 : 0, null, timing);
    if (strip.direct) {
      programMixParam(strip.direct.gain, settings.output === 'group' ? 0 : 1, null, timing);
      programMixParam(strip.group.gain, settings.output === 'group' ? 1 : 0, null, timing);
      programMixParam(strip.send.gain, settings.send ?? 0, automation.send, timing,
        value => value * (automation.send?.length ? .01 : 1));
    }
    configureEffects(strip, settings, timing);
  }

  function apply(nextTracks, nextBuses, timing) {
    const solo = nextTracks.some(track => track.solo && !track.mute);
    for (const track of nextTracks) configure(strips.get(track.id), track, timing, !track.mute && (!solo || track.solo));
    if (head) {
      configure(head, nextBuses.master, timing);
      configure(group, nextBuses.group, timing);
      configure(aux, nextBuses.aux, timing);
    }
  }

  function discard(strip, entry) {
    strip.input.disconnect(entry.rack.input);
    entry.rack.dispose();
    entry.blend.disconnect();
  }

  function replaceEffects(id, settings, timing) {
    const strip = strips.get(id);
    if (!strip) return;
    const previous = strip.active;
    const next = makeRack(strip, settings.effects, 0);
    previous.blend.gain.setTargetAtTime(0, timing.when, .008);
    next.blend.gain.setTargetAtTime(1, timing.when, .008);
    strip.active = next;
    configureEffects(strip, settings, timing);
    strip.retiring.set(previous, setTimeout(() => {
      strip.retiring.delete(previous);
      discard(strip, previous);
    }, 64));
  }

  return {
    input(id) { return strips.get(id).input; },
    apply,
    updateEffects(id, getSettings, timing, parameter) {
      const strip = strips.get(id);
      if (!strip) return;
      const rebuilding = Boolean(strip.pending);
      clearTimeout(strip.pending);
      strip.pending = 0;
      if (!parameter) { replaceEffects(id, getSettings(), timing()); return; }
      if (!rebuilding && strip.active.rack.targets(parameter.index, parameter.key).length) { configureEffects(strip, getSettings(), timing()); return; }
      strip.pending = setTimeout(() => { strip.pending = 0; replaceEffects(id, getSettings(), timing()); }, 70);
    },
    peak(id) {
      const strip = strips.get(id);
      if (!strip?.meter) return 0;
      strip.meter.getFloatTimeDomainData(strip.samples);
      let peak = 0;
      for (const value of strip.samples) peak = Math.max(peak, Math.abs(value));
      return peak;
    },
    dispose() {
      for (const strip of strips.values()) {
        clearTimeout(strip.pending);
        for (const [entry, timeout] of strip.retiring) { clearTimeout(timeout); discard(strip, entry); }
        discard(strip, strip.active);
      }
      for (const node of owns) node.disconnect();
    },
  };
}
