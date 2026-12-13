#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const base = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const publicBattle = process.argv[3];
const validFrame = fileURLToPath(new URL('../public/fixtures/team-preview-live-latest.jpg', import.meta.url));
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
  const input = await page.waitForSelector('input[type=file]');
  const recognize = 'button[aria-label="辨認敵方隊伍"]';
  const readTeam = () => page.$$eval('.panel--enemy .pkmn-card__species-select', (fields) =>
    fields.map((field) => field.value),
  );
  const statusIncludes = (text) => page.waitForFunction((expected) =>
    document.querySelector('.capture-result')?.textContent.includes(expected), {}, text,
  );
  const expected = ['froslass', 'garchomp', 'basculegion', 'kingambit', 'sneasler', 'golisopod'];
  await input.uploadFile(validFrame);
  await page.waitForSelector(`${recognize}:enabled`);
  await page.click(recognize);
  await statusIncludes('辨認 6/6');
  assert.deepEqual(await readTeam(), expected);
  const field = '.speed-axis__toggles input';
  for (const toggle of await page.$$(field)) await toggle.click();
  async function assertBattlePreserved() {
    assert.deepEqual(await readTeam(), expected);
    assert.deepEqual(await page.$$eval(field, (controls) => controls.map((control) => control.checked)), [true, true, true]);
  }

  async function selectSyntheticFile(name, color) {
    await input.evaluate(async (field, { name, color }) => {
      let blob = new Blob(['corrupt image'], { type: 'image/png' });
      if (color) {
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      }
      const selection = new DataTransfer();
      selection.items.add(new File([blob], name, { type: 'image/png' }));
      field.files = selection.files;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }, { name, color });
  }

  for (const [name, color] of [['blank.png', '#000'], ['solid-red.png', '#701536']]) {
    await selectSyntheticFile(name, color);
    await page.waitForSelector(`${recognize}:enabled`);
    await page.click(recognize);
    await statusIncludes('未找到敵方選隊畫面');
    await assertBattlePreserved();
  }
  if (publicBattle) {
    await input.uploadFile(publicBattle);
    await page.waitForSelector(`${recognize}:enabled`);
    await page.click(recognize);
    await statusIncludes('未找到敵方選隊畫面');
    await assertBattlePreserved();
  }
  await selectSyntheticFile('corrupt.png');
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.panel--capture .error-text'))
    .some((node) => node.textContent.includes('靜態圖載入失敗')));
  await assertBattlePreserved();

  await input.uploadFile(validFrame);
  await page.waitForSelector(`${recognize}:enabled`);
  await page.click(recognize);
  await statusIncludes('辨認 6/6');
  await assertBattlePreserved();
  console.log('Non-preview and corrupt frames preserve the team and field settings; the same valid preview remains usable');

  // Both files are well-formed and the dimensions still match. A size check alone
  // would silently label Froslass as Garchomp and vice versa.
  const atlas = JSON.parse(readFileSync(new URL('../public/sprites/atlas.json', import.meta.url), 'utf8'));
  const [a, b] = expected.slice(0, 2).map(id => atlas.entries.find(entry => entry.speciesId === id));
  [a.x, b.x] = [b.x, a.x];
  [a.y, b.y] = [b.y, a.y];
  const blankSheet = Buffer.from(await page.evaluate(([width, height]) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas.toDataURL().split(',')[1];
  }, atlas.sheetSize), 'base64');
  await page.setCacheEnabled(false);
  await page.setRequestInterception(true);
  let indexes = 0;
  let sheets = 0;
  let failSheet = false;
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/sprites/atlas.json') && ++indexes === 1) {
      return request.respond({ contentType: 'application/json', body: JSON.stringify(atlas) });
    }
    if (path.endsWith('/sprites/sprite_poke.png')) {
      sheets++;
      if (failSheet) return request.respond({ contentType: 'image/png', body: blankSheet });
    }
    return request.continue();
  });
  async function rescan(message) {
    await (await page.waitForSelector('input[type=file]')).uploadFile(validFrame);
    await page.waitForSelector(`${recognize}:enabled`);
    await page.click(recognize);
    await statusIncludes(message);
    await assertBattlePreserved();
  }
  await page.reload({ waitUntil: 'networkidle0' });
  await rescan('辨認 6/6');
  assert.deepEqual([indexes, sheets], [2, 1], 'Retry only the mismatched index');
  failSheet = true;
  await page.evaluateOnNewDocument(() => {
    const native = window.fetch;
    window.stalledFallbacks = 0;
    window.fetch = (url, options) => {
      if (!new URL(url, document.baseURI).pathname.includes('/templates/')) return native(url, options);
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
        window.stalledFallbacks++;
        reject(options.signal.reason);
      }, { once: true }));
    };
  });
  await page.reload({ waitUntil: 'networkidle0' });
  const started = Date.now();
  await rescan('辨認素材載入失敗');
  assert.equal(await page.evaluate(() => window.stalledFallbacks), 6);
  assert(Date.now() - started < 5000, 'Stalled legacy templates must share one timeout');
  assert.equal(await page.$('.panel--enemy .pkmn-card__sprite img'), null);
  failSheet = false;
  await rescan('辨認 6/6');
  await page.waitForFunction(() => document.querySelectorAll('.panel--enemy .pkmn-card__sprite img').length === 6 &&
    document.querySelectorAll('.ally-icon-strip__img').length === 6);
  const recovered = [indexes, sheets];
  await page.click(recognize);
  await page.waitForSelector(`${recognize}:enabled`);
  await statusIncludes('辨認 6/6');
  await assertBattlePreserved();
  assert.deepEqual([indexes, sheets], recovered);
  console.log('Swapped atlas coordinates and a same-size wrong sheet recover with the team, field and avatars intact');
} finally {
  await browser.close();
}
