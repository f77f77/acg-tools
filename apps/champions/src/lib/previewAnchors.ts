/**
 * Team Preview auto-recognize — ROI color anchors, not per-frame OCR.
 *
 * Every ~500ms, sample two tiny fixed boxes (relative to 16:9 contentRect):
 *   1. Top-center 「級別對戰／雙打對戰」 HUD (dark bar + bright magenta/cyan glyphs)
 *   2. Enemy panel slot-0 card body (maroon / magenta Champions cards)
 * When the title is absent or uses a different palette, confirm the whole
 * enemy card stack before starting recognition.
 *
 * State machine: IDLE → (anchors hold) TRIGGERED (full recognize once) → LOCK
 * until the preview HUD disappears → IDLE. Never re-fire while locked on the
 * same preview screen.
 *
 * Calibrated on public/fixtures/team-preview-test-1.jpg～test-4.jpg @ 1920×1080.
 */

import {
  computeContentRect,
  resolveEnemyPanel,
  type ContentRect,
  type RoiFineTune,
} from './roi';
import { hasPreviewCardBands, PREVIEW_SAMPLE_HEIGHT, PREVIEW_SAMPLE_WIDTH } from './previewCardBands';

export type AutoRecognizePhase = 'idle' | 'triggered' | 'lock';

export interface AutoRecognizeState {
  phase: AutoRecognizePhase;
  hitStreak: number;
  missStreak: number;
}

export const AUTO_RECOGNIZE_TICK_MS = 500;
/** Consecutive IDLE hits before firing (≈1s). */
export const AUTO_RECOGNIZE_HIT_NEEDED = 2;
/** Consecutive misses before confirming the preview has left (≈1.5s). */
export const AUTO_RECOGNIZE_MISS_NEEDED = 3;

/** Top-center mode labels: 「級別對戰」「雙打對戰」 */
export const TITLE_HUD_BOX = { left: 0.445, top: 0.018, right: 0.555, bottom: 0.06 } as const;
/** Enemy panel first-card body (maroon / magenta). */
export const ENEMY_CARD0_BOX = { left: 0.86, top: 0.16, right: 0.94, bottom: 0.22 } as const;

export function initialAutoRecognizeState(): AutoRecognizeState {
  return { phase: 'idle', hitStreak: 0, missStreak: 0 };
}

/**
 * Pure state step. `fire` is true only on the IDLE → TRIGGERED edge.
 * Caller runs full recognize once, then keeps ticking; TRIGGERED → LOCK when `busy` clears.
 */
export function stepAutoRecognize(
  state: AutoRecognizeState,
  previewVisible: boolean,
  busy: boolean,
): { next: AutoRecognizeState; fire: boolean; previewEnded?: boolean } {
  if (!previewVisible) {
    const missStreak = Math.min(state.missStreak + 1, AUTO_RECOGNIZE_MISS_NEEDED);
    const absent = missStreak === AUTO_RECOGNIZE_MISS_NEEDED;
    const phase = state.phase === 'triggered' && !busy ? 'lock' : state.phase;
    return {
      next: { phase: absent ? 'idle' : phase, hitStreak: 0, missStreak },
      fire: false,
      previewEnded: absent && state.missStreak < missStreak,
    };
  }
  if (state.phase === 'triggered' && !busy) {
    return { next: { phase: 'lock', hitStreak: 0, missStreak: 0 }, fire: false };
  }
  if (state.phase === 'lock' || busy) return { next: { ...state, missStreak: 0 }, fire: false };
  const hit = state.hitStreak + 1;
  if (hit >= AUTO_RECOGNIZE_HIT_NEEDED) {
    return { next: { phase: 'triggered', hitStreak: 0, missStreak: 0 }, fire: true };
  }
  return { next: { phase: 'idle', hitStreak: hit, missStreak: 0 }, fire: false };
}

export function autoRecognizePhaseLabel(phase: AutoRecognizePhase): string {
  if (phase === 'triggered') return '辨認中';
  if (phase === 'lock') return '已鎖定';
  return '待命';
}

interface BoxStats {
  dark: number;
  bright: number;
  cyan: number;
  mag: number;
  reddish: number;
}

let sampleCanvas: HTMLCanvasElement | null = null;

function getSampleCanvas(): HTMLCanvasElement {
  if (!sampleCanvas) sampleCanvas = document.createElement('canvas');
  return sampleCanvas;
}

function sampleBox(
  source: CanvasImageSource,
  content: ContentRect,
  box: { left: number; top: number; right: number; bottom: number },
  outW: number,
  outH: number,
): BoxStats | null {
  const sx = content.x + box.left * content.width;
  const sy = content.y + box.top * content.height;
  const sw = Math.max(1, (box.right - box.left) * content.width);
  const sh = Math.max(1, (box.bottom - box.top) * content.height);
  const canvas = getSampleCanvas();
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.clearRect(0, 0, outW, outH);
  try {
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, outW, outH);
  } catch {
    return null;
  }
  let data: ImageData;
  try {
    data = ctx.getImageData(0, 0, outW, outH);
  } catch {
    return null;
  }
  const px = data.data;
  const n = outW * outH;
  if (n <= 0) return null;
  let dark = 0;
  let bright = 0;
  let cyan = 0;
  let mag = 0;
  let reddish = 0;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i];
    const g = px[i + 1];
    const b = px[i + 2];
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    if (mx < 40) dark += 1;
    if (mx > 210) bright += 1;
    if (b > 140 && g > 140 && r < g * 0.85 && r < b * 0.85) cyan += 1;
    if (r > 120 && b > 100 && g < r * 0.7 && b > g) mag += 1;
    if (r > 80 && r > g + 15) reddish += 1;
  }
  return {
    dark: dark / n,
    bright: bright / n,
    cyan: cyan / n,
    mag: mag / n,
    reddish: reddish / n,
  };
}

function isTitleHud(s: BoxStats): boolean {
  // Fixtures: dark ≈ 0.54, bright ≈ 0.26, cyan ≈ 0.086, mag ≈ 0.023
  return s.dark >= 0.3 && s.bright >= 0.12 && (s.cyan >= 0.04 || s.mag >= 0.015);
}

function isEnemyPreviewCards(s: BoxStats): boolean {
  // Fixtures slot-0 reddish ≈ 0.53–0.74
  return s.reddish >= 0.35;
}

function hasEnemyPreviewCardLayout(source: CanvasImageSource, content: ContentRect, tune?: RoiFineTune): boolean {
  const panel = resolveEnemyPanel(tune);
  const width = (panel.right - panel.left) * content.width;
  const sample = getSampleCanvas();
  sample.width = PREVIEW_SAMPLE_WIDTH;
  sample.height = PREVIEW_SAMPLE_HEIGHT;
  const ctx = sample.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  const bounds = {
    x: content.x + panel.left * content.width + width * 0.07,
    y: content.y + panel.top * content.height,
    width: width * 0.86,
    height: (panel.bottom - panel.top) * content.height,
  };
  try {
    ctx.drawImage(source, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, sample.width, sample.height);
    return hasPreviewCardBands(ctx.getImageData(0, 0, sample.width, sample.height).data);
  } catch {
    return false;
  }
}

/** Check the card layout independently of the language and title HUD. */
export function detectTeamPreviewCards(canvas: HTMLCanvasElement, tune?: RoiFineTune): boolean {
  if (canvas.width < 64 || canvas.height < 64) return false;
  return hasEnemyPreviewCardLayout(canvas, computeContentRect(canvas.width, canvas.height), tune);
}

/** A colored title or a confirmed card layout can corroborate the maroon card anchor. */
export function detectTeamPreviewAnchors(
  source: CanvasImageSource,
  frameW: number,
  frameH: number,
): boolean | null {
  if (frameW < 16 || frameH < 16) return null;
  const content = computeContentRect(frameW, frameH);
  const title = sampleBox(source, content, TITLE_HUD_BOX, 32, 16);
  const enemy = sampleBox(source, content, ENEMY_CARD0_BOX, 24, 16);
  if (!title || !enemy || (title.dark === 1 && enemy.dark === 1)) return null;
  return isEnemyPreviewCards(enemy) && (isTitleHud(title) || (
    frameW >= 64 && frameH >= 64 && hasEnemyPreviewCardLayout(source, content)
  ));
}
