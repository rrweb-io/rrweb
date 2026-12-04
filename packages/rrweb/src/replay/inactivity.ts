/**
 * Target one second for a ten-second gap. Each doubling adds 250 ms before playback-speed
 * adjustment and clamping.
 */
export function adaptiveSkipSpeed(
  gap: number,
  tempo: number,
  maxSpeed: number,
) {
  const target =
    Math.min(3000, Math.max(250, 1000 + 250 * Math.log2(gap / 10000))) / tempo;
  return Math.min(maxSpeed, Math.max(10 * tempo, gap / target));
}
