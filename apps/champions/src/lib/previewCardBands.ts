export const PREVIEW_SAMPLE_WIDTH = 40;
export const PREVIEW_ROWS_PER_CARD = 32;
export const PREVIEW_CARD_COUNT = 6;
export const PREVIEW_SAMPLE_HEIGHT = PREVIEW_CARD_COUNT * PREVIEW_ROWS_PER_CARD;

/** The enemy panel has red card bodies separated by darker gutters. */
export function hasPreviewCardBands(rgba: Uint8ClampedArray): boolean {
  if (rgba.length !== PREVIEW_SAMPLE_WIDTH * PREVIEW_SAMPLE_HEIGHT * 4) return false;
  const redByRow = new Float32Array(PREVIEW_SAMPLE_HEIGHT);
  for (let row = 0; row < redByRow.length; row++) {
    let red = 0;
    const start = row * PREVIEW_SAMPLE_WIDTH * 4;
    const end = start + PREVIEW_SAMPLE_WIDTH * 4;
    for (let offset = start; offset < end; offset += 4) {
      const r = rgba[offset];
      const g = rgba[offset + 1];
      const b = rgba[offset + 2];
      if (r > 59 && r > g + 23 && b > g + 4) red++;
    }
    redByRow[row] = red / PREVIEW_SAMPLE_WIDTH;
  }

  const bodies = Array.from({ length: PREVIEW_CARD_COUNT }, (_, slot) => {
    const start = slot * PREVIEW_ROWS_PER_CARD + 7;
    const center = redByRow.subarray(start, start + 18);
    return center.reduce((sum, row) => sum + row, 0) / center.length;
  });
  if (bodies.filter((body) => body >= 0.32).length < 5) return false;

  let gutters = 0;
  for (let slot = 1; slot < PREVIEW_CARD_COUNT; slot++) {
    const boundary = slot * PREVIEW_ROWS_PER_CARD;
    let lowest = 1;
    // The actual gap can be a few samples away from the nominal card pitch.
    for (let y = boundary - 4; y <= boundary + 4; y++) {
      lowest = Math.min(lowest, (redByRow[y - 1] + redByRow[y] + redByRow[y + 1]) / 3);
    }
    if (Math.min(bodies[slot - 1], bodies[slot]) - lowest >= 0.22) gutters++;
  }
  return gutters >= 3;
}
