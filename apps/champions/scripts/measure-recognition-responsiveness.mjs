#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const url = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const warmCount = Number(process.argv[3] || 20);
const baselineUrl = process.argv[4];
const fixture = fileURLToPath(new URL('../public/fixtures/team-preview-live-latest.jpg', import.meta.url));
const expected = ['froslass', 'garchomp', 'basculegion', 'kingambit', 'sneasler', 'golisopod'];
const useTimerFallback = process.env.CHAMPIONS_TIMER_YIELD === '1';
const buttonSelector = 'button[aria-label="辨認敵方隊伍"]';
assert(Number.isInteger(warmCount) && warmCount > 0, 'Pass a positive warm sample count');

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ['--disable-gpu'],
});

const p95 = (values) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];

async function prepare(label, pageUrl) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument((timerFallback) => {
    localStorage.setItem('pkmn-champions-auto-recognize', '0');
    if (timerFallback) Object.defineProperty(window, 'scheduler', { value: undefined });
  }, useTimerFallback);
  const response = await page.goto(pageUrl, { waitUntil: 'networkidle0' });
  assert(response?.ok(), `${label} returned HTTP ${response?.status()}`);
  await (await page.waitForSelector('input[type=file]')).uploadFile(fixture);
  await page.waitForSelector(`${buttonSelector}:enabled`);
  return { label, page, samples: [] };
}

async function measureSample({ page, samples }) {
  await page.bringToFront();
  const { species, ...sample } = await page.evaluate(async (buttonSelector) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (!PerformanceObserver.supportedEntryTypes.includes('longtask')) throw new Error('Long Tasks API is required');
    if (document.hidden) throw new Error('Measure recognition in the foreground');
    const status = document.querySelector('.capture-result');
    const entries = [];
    const tasks = new PerformanceObserver((list) => entries.push(...list.getEntries()));
    tasks.observe({ type: 'longtask' });
    const start = performance.now();
    const end = await new Promise((resolve, reject) => {
      let wasBusy = false;
      const observer = new MutationObserver(() => {
        const text = status.textContent;
        if (text.includes('辨認中')) wasBusy = true;
        if (!wasBusy || text.includes('辨認中')) return;
        clearTimeout(timeout);
        observer.disconnect();
        if (!text.includes('辨認 6/6')) reject(new Error(text));
        else resolve(performance.now());
      });
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error('Recognition did not finish within 15 seconds'));
      }, 15_000);
      observer.observe(status, { childList: true, characterData: true, subtree: true });
      document.querySelector(buttonSelector).click();
    });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    entries.push(...tasks.takeRecords());
    tasks.disconnect();
    const durations = entries.filter((entry) => entry.startTime < end && entry.startTime + entry.duration > start)
      .map((entry) => entry.duration);
    return {
      elapsed: end - start,
      longestTask: Math.max(0, ...durations),
      blocking: durations.reduce((sum, time) => sum + Math.max(0, time - 50), 0),
      species: [...document.querySelectorAll('.panel--enemy .pkmn-card__species-select')].map((field) => field.value),
    };
  }, buttonSelector);
  assert.deepEqual(species, expected);
  samples.push(sample);
}

function summarize({ label, samples }) {
  const [cold, ...warm] = samples;
  const result = {
    cold,
    warmP95: {
      elapsed: p95(warm.map((sample) => sample.elapsed)),
      longestTask: p95(warm.map((sample) => sample.longestTask)),
      blocking: p95(warm.map((sample) => sample.blocking)),
    },
    warmCount,
  };
  console.log(`${label}: ${JSON.stringify(result)}`);
  return result;
}

try {
  const baselineRun = baselineUrl ? await prepare('baseline', baselineUrl) : null;
  const currentRun = await prepare('current', url);
  const runs = baselineRun ? [baselineRun, currentRun] : [currentRun];
  const reversed = [...runs].reverse();
  // Alternate which build goes first so the comparison shares changes in machine load.
  for (let i = 0; i <= warmCount; i++) {
    for (const run of (i % 2 === 0 ? runs : reversed)) await measureSample(run);
  }
  const baseline = baselineRun ? summarize(baselineRun) : null;
  const current = summarize(currentRun);
  assert(current.cold.longestTask <= 75, 'Cold recognition produced a task longer than 75 ms');
  assert(current.warmP95.longestTask <= 65, 'Warm longest-task p95 exceeded 65 ms');
  assert(current.warmP95.blocking <= 100, 'Warm main-thread blocking p95 exceeded 100 ms');
  if (baseline) {
    assert(current.warmP95.elapsed <= baseline.warmP95.elapsed * 1.1, 'Warm completion p95 regressed by more than 10%');
  }
} finally {
  await browser.close();
}
