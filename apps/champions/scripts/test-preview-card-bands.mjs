import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  hasPreviewCardBands,
  PREVIEW_ROWS_PER_CARD,
  PREVIEW_SAMPLE_HEIGHT,
  PREVIEW_SAMPLE_WIDTH,
} from '../src/lib/previewCardBands.ts';

function sample(colorAt) {
  const pixels = new Uint8ClampedArray(PREVIEW_SAMPLE_WIDTH * PREVIEW_SAMPLE_HEIGHT * 4);
  for (let row = 0; row < PREVIEW_SAMPLE_HEIGHT; row++) {
    const rgb = colorAt(row);
    for (let col = 0; col < PREVIEW_SAMPLE_WIDTH; col++) {
      pixels.set([...rgb, 255], (row * PREVIEW_SAMPLE_WIDTH + col) * 4);
    }
  }
  return pixels;
}

const maroon = [104, 25, 52];
const black = [3, 4, 3];
test('six cards and separated gutters pass even with one obscured gap', () => {
  const cards = sample((row) => {
    const pitchOffset = row % PREVIEW_ROWS_PER_CARD;
    const obscured = row >= 126 && row <= 130;
    return !obscured && (pitchOffset >= 30 || pitchOffset <= 1) ? black : maroon;
  });
  assert.equal(hasPreviewCardBands(cards), true);
});

test('blank, uniform red and three wide bands are not team previews', () => {
  for (const image of [
    sample(() => black),
    sample(() => maroon),
    sample((row) => Math.floor(row / PREVIEW_ROWS_PER_CARD) % 2 ? black : maroon),
    new Uint8ClampedArray(12),
  ]) {
    assert.equal(hasPreviewCardBands(image), false);
  }
});
