import { makeMasterBus } from './audio.js';
import { createStudioGraph, studioEffectTail } from './mix-engine.js';

export function createLiveTransport() {
  const events = new EventTarget();
  let session;
  let run;
  let cursor = 0;
  let repeat = false;
  let request = 0;
  let monitor;
  const emit = type => events.dispatchEvent(new Event(type));

  function duration() {
    if (!session) return 0;
    const inserts = studioEffectTail(session.tracks, session.buses);
    return session.contentDuration + (session.space === 'hall' ? 1.25 : .64) + inserts;
  }

  function time() {
    if (!run) return cursor;
    const position = run.offset + Math.max(0, session.context.currentTime - run.when);
    return repeat ? position % session.contentDuration : Math.min(duration(), position);
  }

  function timing() {
    return { when: Math.max(run.when, run.context.currentTime), offset: time(), loop: repeat,
      length: session.contentDuration, smooth: true };
  }

  function applyMix() {
    run.graph.apply(session.tracks, session.buses, timing());
    run.nextRefresh = run.context.currentTime + 6;
  }

  function start(offset) {
    const { context } = session;
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    const output = context.createGain();
    const master = makeMasterBus(context, analyser, session.space);
    analyser.connect(output).connect(context.destination);
    if (monitor) output.connect(monitor);
    const when = context.currentTime + .014;
    const graph = createStudioGraph(context, master.input, session.tracks, session.buses, { meters: true });
    graph.apply(session.tracks, session.buses, { when, offset, loop: repeat, length: session.contentDuration });
    const sources = [];
    for (const track of session.tracks) {
      if (offset >= track.buffer.duration) continue;
      const source = context.createBufferSource();
      source.buffer = track.buffer;
      source.loop = repeat;
      source.loopEnd = session.contentDuration;
      source.connect(graph.input(track.id));
      source.start(when, offset);
      sources.push(source);
    }
    run = { context, master, analyser, output, graph, sources, when, offset,
      nextRefresh: when + 6, meter: new Float32Array(analyser.fftSize) };
    if (repeat) run.automationTimer = setInterval(() => {
      if (run && run.context.currentTime >= run.nextRefresh) applyMix();
    }, 500);
  }

  function releaseRun() {
    const previous = run;
    run = null;
    if (!previous) return;
    clearInterval(previous.automationTimer);
    const end = previous.context.currentTime + .024;
    previous.output.gain.setTargetAtTime(0, previous.context.currentTime, .004);
    for (const source of previous.sources) source.stop(end);
    setTimeout(() => {
      previous.graph.dispose();
      for (const source of previous.sources) source.disconnect();
      previous.master.dispose();
      previous.analyser.disconnect();
      previous.output.disconnect();
    }, 44);
  }

  function pause() {
    request++;
    if (!run) return;
    cursor = time();
    releaseRun();
    emit('pause');
  }

  function seek(value) {
    if (!session || !Number.isFinite(value)) return;
    cursor = Math.max(0, Math.min(repeat ? session.contentDuration : duration(), value));
    if (repeat && cursor >= session.contentDuration) cursor = 0;
    if (run) { releaseRun(); start(cursor); }
    emit('timeupdate');
  }

  return {
    addEventListener(...args) { events.addEventListener(...args); },
    load(value) {
      pause();
      session = value;
      cursor = 0;
      emit('loadedmetadata');
    },
    async play() {
      if (!session || run) return;
      const id = ++request;
      if (session.context.state === 'suspended') await session.context.resume();
      if (id !== request || run) return;
      if (cursor >= duration() || (repeat && cursor >= session.contentDuration)) cursor = 0;
      start(cursor);
      emit('play');
    },
    pause,
    captureOutput() {
      if (!session || monitor) return null;
      const destination = session.context.createMediaStreamDestination();
      monitor = destination;
      run?.output.connect(destination);
      return {
        stream: destination.stream,
        dispose() {
          run?.output.disconnect(destination);
          monitor = null;
          for (const track of destination.stream.getTracks()) track.stop();
        },
      };
    },
    tick() {
      if (run && !repeat && time() >= duration()) {
        cursor = duration();
        releaseRun();
        emit('ended');
      }
    },
    setMix(channels, buses, effectChange) {
      if (!session) return;
      session.tracks = session.tracks.map(track => ({ ...track, ...structuredClone(channels[track.id]) }));
      session.buses = structuredClone(buses);
      if (!run) return;
      if (effectChange) {
        const { id, parameter } = effectChange;
        const getSettings = () => typeof id === 'number' ? session?.tracks.find(track => track.id === id) : session?.buses[id];
        const settings = getSettings();
        if (!settings) return;
        const activeRun = run;
        activeRun.graph.updateEffects(id, () => run === activeRun ? getSettings() : settings, () => {
          if (run === activeRun) return timing();
          return { when: activeRun.context.currentTime, offset: 0, loop: false, length: 0 };
        }, parameter);
      } else applyMix();
    },
    peak(trackId) {
      if (!run) return 0;
      if (trackId !== undefined) return run.graph.peak(trackId);
      const values = run.meter;
      run.analyser.getFloatTimeDomainData(values);
      let peak = 0;
      for (const value of values) peak = Math.max(peak, Math.abs(value));
      return peak;
    },
    get paused() { return !run; },
    get currentTime() { return time(); },
    set currentTime(value) { seek(value); },
    get duration() { return duration(); },
    get loop() { return repeat; },
    set loop(value) {
      const was = time();
      repeat = value;
      seek(was);
    },
  };
}
