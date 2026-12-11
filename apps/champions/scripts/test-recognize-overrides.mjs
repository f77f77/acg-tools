#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const base = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const fixture = fileURLToPath(new URL('../public/fixtures/team-preview-live-latest.jpg', import.meta.url));
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ['--disable-gpu'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument(() => localStorage.setItem('pkmn-champions-auto-recognize', '0'));
  assert((await page.goto(base, { waitUntil: 'networkidle0' })).ok());

  const cards = '.panel--enemy .pkmn-card';
  const species = (slot) => `${cards}:nth-child(${slot}) .pkmn-card__species-select`;
  const form = `${cards}:nth-child(1) .pkmn-card__form-select`;
  await (await page.waitForSelector('input[type=file]')).uploadFile(fixture);
  await page.waitForSelector(`${species(1)} option[value="garchomp"]`);
  await page.select(species(1), 'garchomp');
  await page.select(species(3), 'rillaboom');
  await page.waitForSelector(`${form} option[value="garchomp-mega"]`);

  await page.setCacheEnabled(false);
  await page.setRequestInterception(true);
  let heldRequest;
  page.on('request', (request) => {
    if (!heldRequest && request.resourceType() === 'fetch' && new URL(request.url()).pathname.includes('/types/')) {
      heldRequest = request;
      return;
    }
    return request.continue();
  });
  const recognize = 'button[aria-label="辨認敵方隊伍"]';
  await page.waitForSelector(`${recognize}:enabled`);
  await page.click(recognize);
  for (let attempt = 0; attempt < 50 && !heldRequest; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(heldRequest, 'A required detection asset should be in flight during manual edits');
  assert(await page.$eval(recognize, (button) => button.disabled));

  await page.select(form, 'garchomp-mega');
  await page.select(species(2), 'heatran');
  await page.select(species(3), '');
  await heldRequest.continue();
  await page.waitForSelector(`${recognize}:enabled`);

  const currentTeam = () => page.$$eval(`${cards} .pkmn-card__species-select`, (fields) =>
    fields.map((field) => field.value),
  );
  assert.deepEqual(await currentTeam(), ['garchomp', 'heatran', '', 'kingambit', 'sneasler', 'golisopod']);
  assert.equal(await page.$eval(form, (field) => field.value), 'garchomp-mega');
  const status = await page.$eval('.capture-result', (element) => element.textContent);
  assert.match(status, /辨認 3\/6.+保留 3 個手動欄位/);
  console.log('Species, Mega form and cleared slot survive in-flight recognition; untouched slots update');

  await page.click(recognize);
  await page.waitForFunction(() => document.querySelector('.capture-result')?.textContent.includes('辨認 6/6'));
  assert.deepEqual(await currentTeam(), ['froslass', 'garchomp', 'basculegion', 'kingambit', 'sneasler', 'golisopod']);
  console.log('A later explicit recognition can replace the team as usual');
} finally {
  await browser.close();
}
