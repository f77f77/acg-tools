#!/usr/bin/env node
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';

const [image, slots, base = 'http://127.0.0.1:4182/acg-tools/champions/'] = process.argv.slice(2);
const expected = slots?.split(',').map((species) => species.trim()) ?? [];
if (!image || expected.length !== 6 || expected.some((species) => !species)) {
  console.error('Usage: node scripts/test-capture-image.mjs IMAGE SPECIES1,SPECIES2,SPECIES3,SPECIES4,SPECIES5,SPECIES6 [URL]');
  process.exit(1);
}
await access(image);

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const existingBrowser = process.env.CHAMPIONS_BROWSER_URL;
const browser = existingBrowser
  ? await puppeteer.connect({ browserURL: existingBrowser, protocolTimeout: 15000 })
  : await puppeteer.launch({
    executablePath: process.env.CHROME_PATH,
    headless: true,
    args: ['--disable-gpu'],
  });

try {
  let page;
  if (existingBrowser) {
    const target = await browser.waitForTarget((target) => target.type() === 'page' && target.url() === base);
    page = await target.page();
  } else {
    page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    assert((await page.goto(base, { waitUntil: 'networkidle0' })).ok());
  }
  assert(page, `Could not open ${base}`);
  const input = await page.waitForSelector('input[type=file]');
  await input.uploadFile(image);

  const recognize = 'button[aria-label="辨認敵方隊伍"]';
  await page.waitForSelector(`${recognize}:enabled`);
  await page.$eval(recognize, (button) => button.click());
  await page.waitForFunction(
    () => /辨認 \d+\/6/.test(document.querySelector('.capture-result')?.textContent ?? ''),
    { polling: 200 },
  );
  const actual = await page.$$eval('.panel--enemy .pkmn-card__species-select', (elements) =>
    elements.map((element) => element.value),
  );
  console.table(expected.map((species, index) => ({
    slot: index + 1,
    expected: species,
    actual: actual[index] || '（未辨認）',
  })));
  assert.deepEqual(actual, expected);
  console.log('App image recognition: 6/6');
} finally {
  if (existingBrowser) browser.disconnect();
  else await browser.close();
}
