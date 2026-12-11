#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const base = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ['--disable-gpu'],
});
const panel = '#ally-team-panel';
const firstSpecies = `${panel} .pkmn-card:first-child .pkmn-card__species-select`;
const speed = `${panel} .pkmn-card:first-child .pkmn-card__speed-input input`;
const recognize = 'button[aria-label="辨認敵方隊伍"]';
const fixture = fileURLToPath(new URL('../public/fixtures/team-preview-live-latest.jpg', import.meta.url));
const countSpecies = (page) => page.$$eval(`${firstSpecies} option`, (options) =>
  options.filter((option) => option.value).length,
);

const editSpeed = (page, value) => page.$eval(speed, (field, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}, value);

async function testPage(failures, saveTeam = false) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.setCacheEnabled(false);
  await page.evaluateOnNewDocument((saveTeam) => {
    localStorage.setItem('pkmn-ally-panel-open', '1');
    localStorage.setItem('pkmn-champions-auto-recognize', '0');
    if (saveTeam) localStorage.setItem('pkmn-ally-team-v1', JSON.stringify([{
      species: '席多藍恩', speciesKey: 'heatran', formKey: 'heatran-mega', speed: 179, identified: true,
    }]));
  }, saveTeam);
  const requests = new Map();
  let heldPokemon;
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const file = new URL(request.url()).pathname.match(/\/data\/(pokemon|moves|meta)\.json$/)?.[1];
    if (!file) return request.continue();
    const count = (requests.get(file) ?? 0) + 1;
    requests.set(file, count);
    if (file === 'pokemon' && count <= failures.length) {
      const failure = failures[count - 1];
      if (failure === 'hang') return;
      if (failure === 'hold') { heldPokemon = request; return; }
      if (failure === 'bad-row') {
        return request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([{ showdownId: 'garchomp' }]),
        });
      }
      return request.respond({ status: 503, body: 'Injected data outage' });
    }
    return request.continue();
  });
  const waitUntil = failures.some((mode) => mode === 'hold' || mode === 'hang') ? 'domcontentloaded' : 'networkidle0';
  assert((await page.goto(base, { waitUntil })).ok());
  await page.waitForSelector(firstSpecies, { timeout: 2000 });
  return { context, page, requests, releasePokemon: () => heldPokemon.continue() };
}

try {
  const healthy = await testPage([]);
  await healthy.page.waitForSelector('.data-notice', { hidden: true });
  assert.equal(await countSpecies(healthy.page), 288);
  assert.deepEqual(Object.fromEntries(healthy.requests), { pokemon: 1, moves: 1, meta: 1 });
  await healthy.context.close();
  console.log('Healthy boot makes one request per data file for all 288 legal forms');

  for (const failure of ['outage', 'bad-row']) {
    const retry = await testPage([failure]);
    await retry.page.waitForSelector('.data-notice', { hidden: true });
    assert.equal(await countSpecies(retry.page), 288);
    assert.deepEqual(Object.fromEntries(retry.requests), { pokemon: 2, moves: 1, meta: 1 });
    assert.equal(await retry.page.$('.data-notice'), null);
    await retry.context.close();
  }
  console.log('A transient HTTP failure or malformed row triggers one Pokémon-only retry');

  const delayed = await testPage(['hold'], true);
  try {
    const { page, requests, releasePokemon } = delayed;
    const shellMs = await page.evaluate(() => performance.now());
    assert(shellMs < 2000, `The shell took ${shellMs.toFixed(1)} ms before the roster was released`);
    assert.match(await page.$eval('.data-notice', (notice) => notice.textContent), /正在載入/);
    assert.equal(await page.$eval(speed, (field) => field.value), '179');
    await editSpeed(page, '199');
    await page.waitForFunction((selector) => document.querySelector(selector)?.value === '199', {}, speed);
    await page.click(`${panel} button::-p-text(Showdown / JSON)`);
    const importButton = `${panel} button::-p-text(匯入隊伍)`;
    assert(await page.$eval(importButton, (button) => button.disabled));
    assert(await page.$eval(`${panel} textarea`, (field) => !field.disabled));
    await (await page.waitForSelector('input[type=file]')).uploadFile(fixture);
    await page.waitForFunction(() => document.querySelector('.capture-bar .status-pill')?.textContent === '靜態圖');
    assert(await page.$eval(recognize, (button) => button.disabled));
    await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', {
      key: ' ', code: 'Space', bubbles: true,
    })));
    assert.match(await page.$eval('.capture-result', (result) => result.textContent), /來源已切換/);
    assert.equal(requests.get('pokemon'), 1);
    await releasePokemon();
    await page.waitForSelector('.data-notice', { hidden: true });
    assert.equal(await countSpecies(page), 288);
    assert.equal(await page.$eval(speed, (field) => field.value), '199');
    assert.equal(await page.$eval(firstSpecies, (field) => field.value), 'heatran');
    assert.equal(await page.$eval(`${panel} .pkmn-card:first-child .pkmn-card__form-select`, (field) => field.value), 'heatran-mega');
    assert(await page.$eval(importButton, (button) => !button.disabled));
    await page.click('.team-dock-toggle');
    await page.waitForSelector(`${recognize}:enabled`);
    await page.click(recognize);
    await page.waitForFunction(() => document.querySelector('.capture-result')?.textContent.includes('辨認 6/6'));
    assert.deepEqual(Object.fromEntries(requests), { pokemon: 1, moves: 1, meta: 1 });
    console.log(`Held roster: interactive shell in ${shellMs.toFixed(1)} ms, saved Mega and edited speed retained, staged image recognized 6/6`);
  } finally {
    await delayed.context.close();
  }

  const started = Date.now();
  const stalled = await testPage(['hang', 'hang']);
  await stalled.page.waitForSelector('.data-notice button', { timeout: 11000 });
  assert.equal(stalled.requests.get('pokemon'), 1);
  assert(Date.now() - started < 12000, 'Startup should open the fallback view within one timeout');
  assert(await stalled.page.$('.data-notice button'));
  await stalled.context.close();
  console.log('A stalled first response opens the fallback UI within one startup timeout');

  const offline = await testPage(['outage', 'outage', 'outage']);
  try {
    const { page, requests } = offline;
    assert(await countSpecies(page) < 288);
    assert.deepEqual(Object.fromEntries(requests), { pokemon: 2, moves: 1, meta: 1 });
    const retry = '.data-notice button';
    await page.waitForSelector(retry);
    await editSpeed(page, '199');
    await page.waitForFunction((selector) => document.querySelector(selector)?.value === '199', {}, speed);
    await page.click(retry);
    await page.waitForSelector(`${retry}:enabled`);
    assert.equal(await page.$eval(speed, (field) => field.value), '199');
    assert.deepEqual(Object.fromEntries(requests), { pokemon: 3, moves: 1, meta: 1 });
    await page.click(retry);
    await page.waitForFunction((selector) => !document.querySelector(selector), {}, retry);
    assert.equal(await countSpecies(page), 288);
    assert.equal(await page.$eval(speed, (field) => field.value), '199');
    assert.deepEqual(Object.fromEntries(requests), { pokemon: 4, moves: 1, meta: 1 });

    await page.click('.team-dock-toggle');
    await page.waitForSelector(panel, { hidden: true });
    await (await page.waitForSelector('input[type=file]')).uploadFile(fixture);
    await page.waitForSelector(`${recognize}:enabled`);
    await page.click(recognize);
    await page.waitForFunction(() => document.querySelector('.capture-result')?.textContent.includes('辨認 6/6'));
    const enemies = await page.$$eval('.panel--enemy .pkmn-card__species-select', (fields) => fields.map((field) => field.value));
    assert.deepEqual(enemies, ['froslass', 'garchomp', 'basculegion', 'kingambit', 'sneasler', 'golisopod']);
    console.log('Manual retry restores all legal forms and recognition without discarding the current team');
  } finally {
    await offline.context.close();
  }
} finally {
  await browser.close();
}
