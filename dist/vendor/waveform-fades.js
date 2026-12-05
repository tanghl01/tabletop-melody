// Waveform Playlist, packages/core/src/fades.ts, commit d4c6683a16f5.
// MIT license. See waveform-playlist.LICENSE. TypeScript annotations removed.
export function sCurveCurve(length, fadeIn) {
  const curve = new Float32Array(length);
  const phase = fadeIn ? Math.PI / 2 : -Math.PI / 2;
  for (let i = 0; i < length; i++) {
    curve[i] = Math.sin((Math.PI * i) / length - phase) / 2 + 0.5;
  }
  return curve;
}
