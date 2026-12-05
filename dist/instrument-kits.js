function sampledInstrument(name, source, prefix, roots, role = 'auto') {
  return { name, description: source, role, files: roots.map(root => [`${prefix}-${root}.mp3`, root]) };
}

const fluid = 'FluidR3 GM 实录音色';
const grand = sampledInstrument('三角钢琴', 'Salamander Yamaha C5', 'grand',
  [24, 27, 30, 33, 36, 39, 42, 45, 48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84, 87, 90, 93, 96]);
const nylon = sampledInstrument('尼龙弦吉他', fluid, 'nylon', [43, 48, 53, 57, 62, 67, 72, 77]);
const electricPiano = sampledInstrument('柔和电钢琴', fluid, 'rhodes', [43, 48, 53, 57, 62, 67, 72, 77, 82]);
const fingerBass = sampledInstrument('指弹贝斯', fluid, 'finger-bass', [24, 28, 33, 38, 43, 48, 53]);
const electricGuitar = sampledInstrument('过载电吉他', fluid, 'electric', [42, 47, 52, 57, 62, 67, 72, 77, 82, 87, 92]);
const cello = sampledInstrument('大提琴', fluid, 'cello', [38, 43, 48, 53, 57, 62, 67, 72, 77, 82]);
const strings = sampledInstrument('弦乐合奏', fluid, 'strings', [43, 48, 53, 57, 62, 67, 72, 77, 82]);
const trombone = sampledInstrument('长号', fluid, 'trombone', [40, 45, 50, 55, 60, 65, 70, 75, 80]);
const cleanGuitar = sampledInstrument('清音电吉他', fluid, 'clean-guitar', [40, 45, 50, 55, 60, 65, 70, 75, 80]);
const drumKit = sampledInstrument('原声鼓组', fluid, 'kit', [35, 36, 37, 38, 40, 41, 42, 44, 45, 46, 47, 48, 49, 51, 52, 53, 55, 57], 'drums');
const humming = { name: '闭口哼唱', description: 'Valerie-Vivegnis 闭口哼唱实录', role: 'lead',
  files: [55, 60, 64, 67, 72, 76].map(root => [`hum-${root}.flac`, root]) };

export const songInstruments = [grand, nylon, electricPiano, fingerBass, electricGuitar, cello, strings, trombone, cleanGuitar, drumKit, humming];
export const songKits = {
  winter: [{ ...grand, name: '三角钢琴 · 右手' }, { ...grand, name: '三角钢琴 · 左手' }],
  moon: [electricPiano, grand, fingerBass, strings],
  wobu: [grand, electricPiano, nylon, cello],
  stardust: [grand, { ...grand, name: '三角钢琴 · 低音' }, cello, strings],
  zankyo: [electricGuitar, fingerBass, drumKit, trombone, cleanGuitar],
  kasetsu: [humming, grand, nylon],
};
export const songLevels = {
  winter: [1, .96], moon: [1, .66, .52, .36], wobu: [1, .77, .49, .39], stardust: [1, .84, .36, .32],
  zankyo: [.95, .76, .52, .38, .34], kasetsu: [1.08, .69, .43],
};
