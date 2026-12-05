export const effectCatalog = {
  filter: { name: '低通滤波', params: [['cutoff', '截止 Hz', 180, 14000, 10, 2900], ['q', '共振', .1, 12, .1, .7]] },
  eq: { name: '三段均衡', params: [['low', '低频 dB', -18, 18, 1, 3], ['mid', '中频 dB', -18, 18, 1, 0], ['high', '高频 dB', -18, 18, 1, -2]] },
  compressor: { name: '压缩', params: [['threshold', '阈值 dB', -55, 0, 1, -21], ['ratio', '压缩比', 1, 16, .1, 4]] },
  delay: { name: '延迟', params: [['milliseconds', '延迟 ms', 40, 800, 5, 240], ['feedback', '反馈 %', 0, 70, 1, 32], ['mix', '湿声 %', 5, 100, 1, 26]] },
  reverb: { name: '混响', params: [['seconds', '尾音 秒', .25, 4, .05, 1.55], ['mix', '湿声 %', 5, 100, 1, 30]] },
  drive: { name: '过载', params: [['amount', '驱动', 1, 15, .1, 3.5], ['mix', '湿声 %', 5, 100, 1, 32]] },
};

let effectSequence = 0;

export function restoreEffectSequence(chains) {
  for (const chain of chains) for (const effect of chain) effectSequence = Math.max(effectSequence, effect.id);
}

export function createEffect(type) {
  return { id: ++effectSequence, type, bypass: false, values: Object.fromEntries(effectCatalog[type].params.map(([id, , , , , value]) => [id, value])) };
}

export function isAutomatableEffect(type, key) {
  return !(type === 'reverb' && key === 'seconds') && !(type === 'drive' && key === 'amount');
}

export function effectTail(chain) {
  let tail = 0;
  for (const effect of chain.filter(item => !item.bypass)) {
    if (effect.type === 'reverb') tail += effect.values.seconds;
    if (effect.type === 'delay') {
      const feedback = effect.values.feedback / 100;
      const taps = feedback ? 1 + Math.ceil(Math.log(.012) / Math.log(feedback)) : 1;
      tail += taps * effect.values.milliseconds / 1000;
    }
  }
  return Math.min(10, tail);
}

function wetStage(context, input, end, mix, nodes) {
  const out = context.createGain();
  const dry = context.createGain();
  const wet = context.createGain();
  nodes.push(out, dry, wet);
  dry.gain.value = 1 - mix;
  wet.gain.value = mix;
  input.connect(dry).connect(out);
  end.connect(wet).connect(out);
  return { out, targets: [[dry.gain, value => 1 - value / 100], [wet.gain, value => value / 100]] };
}

function impulseResponse(context, seconds) {
  const frames = Math.round(seconds * context.sampleRate);
  const impulse = context.createBuffer(2, frames, context.sampleRate);
  let seed = 271;
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    let softened = 0;
    for (let frame = 0; frame < frames; frame++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      softened = softened * .55 + (seed / 2147483648 - 1) * .45;
      data[frame] = softened * (1 - frame / frames) ** 3.2 * Math.min(1, frame / (.009 * context.sampleRate));
    }
  }
  return impulse;
}

export function makeEffectRack(context, effects = []) {
  const input = context.createGain();
  const nodes = [input];
  const parameters = new Map();
  let out = input;
  function bind(index, name, param, transform = value => value) {
    const key = `${index}:${name}`;
    if (!parameters.has(key)) parameters.set(key, []);
    parameters.get(key).push([param, transform]);
  }
  for (const [index, { type, bypass, values }] of effects.entries()) {
    if (bypass) continue;
    if (type === 'filter') {
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = values.cutoff;
      filter.Q.value = values.q;
      nodes.push(filter);
      bind(index, 'cutoff', filter.frequency);
      bind(index, 'q', filter.Q);
      out = out.connect(filter);
    }
    if (type === 'eq') {
      for (const [kind, frequency, key] of [['lowshelf', 220, 'low'], ['peaking', 1300, 'mid'], ['highshelf', 5200, 'high']]) {
        const filter = context.createBiquadFilter();
        filter.type = kind;
        filter.frequency.value = frequency;
        filter.gain.value = values[key];
        nodes.push(filter);
        bind(index, key, filter.gain);
        out = out.connect(filter);
      }
    }
    if (type === 'compressor') {
      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = values.threshold;
      compressor.ratio.value = values.ratio;
      compressor.attack.value = .012;
      compressor.release.value = .13;
      nodes.push(compressor);
      bind(index, 'threshold', compressor.threshold);
      bind(index, 'ratio', compressor.ratio);
      out = out.connect(compressor);
    }
    if (type === 'delay') {
      const delay = context.createDelay(1);
      const feedback = context.createGain();
      delay.delayTime.value = values.milliseconds / 1000;
      feedback.gain.value = values.feedback / 100;
      nodes.push(delay, feedback);
      bind(index, 'milliseconds', delay.delayTime, value => value / 1000);
      bind(index, 'feedback', feedback.gain, value => value / 100);
      out.connect(delay);
      delay.connect(feedback).connect(delay);
      const stage = wetStage(context, out, delay, values.mix / 100, nodes);
      for (const [param, transform] of stage.targets) bind(index, 'mix', param, transform);
      out = stage.out;
    }
    if (type === 'reverb') {
      const convolver = context.createConvolver();
      convolver.buffer = impulseResponse(context, values.seconds);
      nodes.push(convolver);
      out.connect(convolver);
      const stage = wetStage(context, out, convolver, values.mix / 100, nodes);
      for (const [param, transform] of stage.targets) bind(index, 'mix', param, transform);
      out = stage.out;
    }
    if (type === 'drive') {
      const drive = context.createWaveShaper();
      const curve = Float32Array.from({ length: 1024 }, (_, index) => Math.tanh((index * 2 / 1023 - 1) * values.amount) / Math.tanh(values.amount));
      drive.curve = curve;
      drive.oversample = '2x';
      nodes.push(drive);
      out.connect(drive);
      const stage = wetStage(context, out, drive, values.mix / 100, nodes);
      for (const [param, transform] of stage.targets) bind(index, 'mix', param, transform);
      out = stage.out;
    }
  }
  return {
    input, output: out,
    targets(index, key) { return parameters.get(`${index}:${key}`) ?? []; },
    dispose() { for (const node of nodes) node.disconnect(); },
  };
}

export function connectEffects(context, input, effects = []) {
  const rack = makeEffectRack(context, effects);
  input.connect(rack.input);
  return rack.output;
}
