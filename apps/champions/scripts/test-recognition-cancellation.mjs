#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const base = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const first = fileURLToPath(new URL('../public/fixtures/team-preview-live-latest.jpg', import.meta.url));
const second = fileURLToPath(new URL('../public/fixtures/team-preview-test-2.jpg', import.meta.url));
const firstTeam = ['froslass', 'garchomp', 'basculegion', 'kingambit', 'sneasler', 'golisopod'];
const secondTeam = ['chesnaught', 'mimikyu', 'ninetalesalola', 'swampert', 'typhlosionhisui', 'greninja'];
const emptyTeam = Array(6).fill('');
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ['--disable-gpu'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.setDefaultTimeout(12000);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('pkmn-champions-auto-recognize', '0');
    const nativeYield = window.scheduler?.yield?.bind(window.scheduler);
    const nativeRead = CanvasRenderingContext2D.prototype.getImageData;
    const trace = { holdNextYield: false, yields: 0, reads: 0 };
    window.recognitionTrace = trace;
    Object.defineProperty(window, 'scheduler', {
      value: { yield: () => {
        trace.yields++;
        if (trace.holdNextYield) {
          trace.holdNextYield = false;
          return new Promise((resolve) => { trace.resume = resolve; });
        }
        return nativeYield ? nativeYield() : new Promise((resolve) => setTimeout(resolve, 0));
      } },
    });
    CanvasRenderingContext2D.prototype.getImageData = function (...args) {
      if (this.canvas.width === 1920 && this.canvas.height === 1080) trace.reads++;
      return nativeRead.apply(this, args);
    };
  });
  assert((await page.goto(base, { waitUntil: 'networkidle0' })).ok());

  const input = await page.waitForSelector('input[type=file]');
  const recognize = 'button[aria-label="辨認敵方隊伍"]';
  const nextRound = '.panel--enemy button::-p-text(下一局)';
  const teamFields = '.panel--enemy .pkmn-card__species-select';
  const readTeam = () => page.$$eval(teamFields, (fields) => fields.map((field) => field.value));
  const readWork = () => page.evaluate(() => {
    const { reads, yields } = window.recognitionTrace;
    return { reads, yields };
  });
  const clickRecognize = async () => {
    await page.waitForSelector(`${recognize}:enabled`);
    await page.$eval(recognize, (button) => button.click());
  };
  const expectRecognized = async (team) => {
    await page.waitForFunction(() => document.querySelector('.capture-result').textContent.includes('辨認 6/6'));
    assert.deepEqual(await readTeam(), team);
  };
  const waitAfterYield = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 150)));

  await input.uploadFile(first);
  await page.setRequestInterception(true);
  let heldRequest;
  const typeRequests = new Map();
  const onRequest = (request) => {
    const path = new URL(request.url()).pathname;
    if (request.resourceType() === 'fetch' && path.includes('/types/')) {
      typeRequests.set(path, (typeRequests.get(path) ?? 0) + 1);
      if (!heldRequest) {
        heldRequest = request;
        return;
      }
    }
    void request.continue();
  };
  page.on('request', onRequest);
  await clickRecognize();
  for (let attempt = 0; attempt < 50 && !heldRequest; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  assert(heldRequest, 'The first recognition must be waiting for a shared type icon');
  assert(await page.$eval(recognize, (button) => button.disabled));
  await page.click(nextRound);
  await clickRecognize();
  await heldRequest.continue();
  await expectRecognized(firstTeam);
  await waitAfterYield();
  assert.equal(await page.evaluate(() => window.recognitionTrace.reads), 12, 'Only the replacement should scan six slots');
  assert.equal(typeRequests.get(new URL(heldRequest.url()).pathname), 1, 'Replacement must reuse the shared asset request');
  page.off('request', onRequest);
  await page.setRequestInterception(false);
  console.log('Cancelling while waiting for shared assets leaves one fetch and one six-slot scan');

  async function holdRecognition() {
    await page.evaluate(() => {
      Object.assign(window.recognitionTrace, { holdNextYield: true, yields: 0, reads: 0, resume: null });
    });
    await clickRecognize();
    await page.waitForFunction(() => Boolean(window.recognitionTrace.resume));
    assert(await page.$eval(recognize, (button) => button.disabled));
    return page.evaluate(() => window.recognitionTrace.reads);
  }

  async function expectCancelled(readsAtCancel) {
    await page.evaluate(() => window.recognitionTrace.resume());
    await waitAfterYield();
    assert.deepEqual(await readWork(), { reads: readsAtCancel, yields: 1 }, 'Cancelled work must stop at the suspended yield');
  }

  const beforeNext = await holdRecognition();
  await page.click(nextRound);
  await page.waitForSelector(`${recognize}:enabled`);
  await expectCancelled(beforeNext);
  assert.deepEqual(await readTeam(), emptyTeam);
  await clickRecognize();
  await expectRecognized(firstTeam);
  console.log('Next round stops a running scan and starts with an empty team');

  await holdRecognition();
  await page.click('.capture-sources summary');
  await page.waitForSelector('.capture-sources button:enabled::-p-text(載入測試圖)', { visible: true });
  const [chooser] = await Promise.all([
    page.waitForFileChooser(),
    page.click('.capture-sources button:enabled::-p-text(載入靜態選隊圖)'),
  ]);
  await chooser.accept([second]);
  await page.waitForSelector(`${recognize}:enabled`);
  assert.deepEqual(await readTeam(), firstTeam);
  await page.evaluate(() => {
    const trace = window.recognitionTrace;
    trace.resumeOldSource = trace.resume;
    trace.resume = null;
    trace.holdNextYield = true;
  });
  await clickRecognize();
  await page.waitForFunction(() => Boolean(window.recognitionTrace.resume));
  const suspendedWork = await readWork();
  await page.evaluate(() => window.recognitionTrace.resumeOldSource());
  await waitAfterYield();
  assert.deepEqual(await readWork(), suspendedWork, 'The old scan must stay stopped while the replacement is pending');
  assert(await page.$eval(recognize, (button) => button.disabled), 'The cancelled scan must not clear the replacement spinner');
  await page.evaluate(() => window.recognitionTrace.resume());
  await expectRecognized(secondTeam);
  console.log('Switching screenshots stops the old scan and recognizes the new team 6/6');

  await page.reload({ waitUntil: 'networkidle0' });
  await page.evaluate(() => {
    const original = window.fetch;
    const counts = window.iconRequests = {};
    window.fetch = (url, options) => {
      const path = new URL(url, document.baseURI).pathname;
      if (path.includes('/types/')) {
        const name = path.split('/').pop();
        const count = counts[name] = (counts[name] ?? 0) + 1;
        if (name === 'ghost.png' && count === 1) return Promise.resolve(new Response('broken PNG'));
        if (name === 'fairy.png' && count <= 2) return Promise.resolve(new Response('', { status: 503 }));
        if (name === 'bug.png' && count === 1) {
          return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
            window.iconAborted = true;
            reject(options.signal.reason);
          }, { once: true }));
        }
      }
      return original(url, options);
    };
  });
  await (await page.waitForSelector('input[type=file]')).uploadFile(second);
  const start = Date.now();
  await clickRecognize();
  await page.waitForFunction(() => document.querySelector('.capture-result').textContent.includes('屬性圖示未齊'));
  assert(Date.now() - start < 8000, 'A stalled icon must not hold the scan indefinitely');
  assert(await page.evaluate(() => window.iconAborted));
  const counts = () => page.evaluate(() => window.iconRequests);
  const initial = await counts();
  assert.equal(Object.keys(initial).length, 18);
  for (const [name, count] of Object.entries(initial)) {
    assert.equal(count, ['ghost.png', 'fairy.png'].includes(name) ? 2 : 1, name);
  }
  await clickRecognize();
  await expectRecognized(secondTeam);
  assert.doesNotMatch(await page.$eval('.capture-result', (el) => el.textContent), /圖示未齊/);
  const recovered = { ...initial, 'fairy.png': 3, 'bug.png': 2 };
  assert.deepEqual(await counts(), recovered);
  await clickRecognize();
  await expectRecognized(secondTeam);
  assert.deepEqual(await counts(), recovered);
  console.log('Failed, corrupt and stalled type icons recover without refetching successful assets');
} finally {
  await browser.close();
}
