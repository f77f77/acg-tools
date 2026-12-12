#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const base = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const existingBrowser = process.env.CHAMPIONS_BROWSER_URL;
const browser = existingBrowser
  ? await puppeteer.connect({ browserURL: existingBrowser })
  : await puppeteer.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ['--disable-gpu'] });

try {
  const page = existingBrowser
    ? await (await browser.waitForTarget((target) => target.type() === 'page' && target.url() === base)).page()
    : await browser.newPage();
  assert(page);
  page.setDefaultTimeout(10000);
  await page.setViewport({ width: 1280, height: 720 });
  await page.evaluateOnNewDocument(() => localStorage.setItem('pkmn-ally-panel-open', '1'));
  const response = await page.goto(base, { waitUntil: existingBrowser ? 'domcontentloaded' : 'networkidle0' });
  assert(response?.ok() || (existingBrowser && page.url() === base));

  const ally = '#ally-team-panel .pkmn-card:first-child';
  const allySpeed = `${ally} .pkmn-card__speed-input input`;
  const allyForm = `${ally} .pkmn-card__form-select`;
  const input = '#ally-team-panel textarea';
  const enemy = '.panel--enemy .pkmn-card:first-child';
  const allyPanelToggle = '.team-dock-toggle';
  const enemyRange = '.speed-chart__range';
  const room = '.speed-axis__room input';
  const readSpeed = () => page.$eval(allySpeed, (field) => Number(field.value));
  const readComparison = () => page.$eval('.speed-context', (node) => node.textContent);
  const readEnemyRange = () => page.$eval(enemyRange, (node) => node.getAttribute('aria-label'));
  const waitSpeed = (expected) => page.waitForFunction((selector, expected) =>
    Number(document.querySelector(selector)?.value) === expected, { polling: 100 }, allySpeed, expected);
  const click = async (selector) => {
    if (existingBrowser) await (await page.waitForSelector(selector)).evaluate((button) => button.click());
    else await page.click(selector);
  };
  const setPanelSpeed = (speed) => page.$eval(allySpeed, (field, speed) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, String(speed));
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }, speed);
  async function importTeam(text) {
    if (!await page.$(input)) await click('#ally-team-panel button::-p-text(Showdown / JSON)');
    await page.$eval(input, (area, text) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, text);
      area.dispatchEvent(new Event('input', { bubbles: true }));
    }, text);
    await click('#ally-team-panel .import-box button.btn--primary:enabled');
  }

  await importTeam('Garchomp @ Choice Scarf\nEVs: 252 Spe\nJolly Nature\n- Protect');
  await waitSpeed(169);
  if (existingBrowser) await click(ally);
  else {
    await page.focus(ally);
    await page.keyboard.press('Enter');
  }
  assert.match(await readComparison(), /253/, 'Imported Choice Scarf must boost 169 to 253');
  assert.match(await page.$eval('.speed-chart__ally', (node) => node.getAttribute('aria-label')), /講究圍巾/);
  assert.equal(await page.$eval(allySpeed, (field) => field.labels[0].textContent), '面板 Spe');
  console.log('Showdown Choice Scarf changes the speed axis from 169 to 253 while the stat field stays at 169');

  const teamKey = 'pkmn-ally-team-v1';
  const readSavedSpeed = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.[0]?.speed, teamKey);
  const waitSavedSpeed = (expected) => page.waitForFunction((key, expected) =>
    JSON.parse(localStorage.getItem(key))?.[0]?.speed === expected, { polling: 50 }, teamKey, expected);
  await waitSavedSpeed(169);
  await page.focus(allySpeed);
  for (const value of ['301', '-1', '12.5', '1e308']) {
    await setPanelSpeed(value);
    assert(await page.$eval(allySpeed, (field) => field.getAttribute('aria-invalid') === 'true' &&
      /0 至 300 的整數/.test(document.getElementById(field.getAttribute('aria-describedby'))?.textContent ?? '')));
    assert.equal(await readSavedSpeed(), 169);
    assert.match(await readComparison(), /253/);
  }
  await page.$eval(allySpeed, (field) => field.blur());
  await waitSpeed(169);
  assert.equal(await page.$eval(allySpeed, (field) => field.getAttribute('aria-invalid')), 'false');
  await setPanelSpeed(300);
  await waitSavedSpeed(300);
  assert.match(await readComparison(), /450/);
  await setPanelSpeed('');
  await waitSavedSpeed(0);
  assert.equal(await page.$('.speed-context'), null);
  await setPanelSpeed(169);
  await waitSavedSpeed(169);
  console.log('Out-of-range manual drafts retain the chart and saved value; 300 and clearing still work');

  await page.select(allyForm, 'garchomp-mega');
  await waitSpeed(158);
  assert.match(await readComparison(), /158/);
  assert.doesNotMatch(await readComparison(), /圍巾/);
  await page.select(allyForm, 'garchomp');
  await waitSpeed(169);
  assert.match(await readComparison(), /253/);
  console.log('Selecting Mega suspends the scarf boost and switching back resumes it without losing the held item');

  await importTeam(JSON.stringify([{ species: 'Garchomp', item: '講究圍巾', speed: 143 }]));
  await waitSpeed(143);
  await click(allyPanelToggle);
  await page.select(`${enemy} .pkmn-card__species-select`, 'basculegion');
  await page.waitForSelector(`${enemy} .scarf-toggle`);
  await click(`${enemy} .scarf-toggle`);
  assert.match(await readComparison(), /214/);
  assert.match(await readEnemyRange(), /加速32 214 端點可同速/);
  for (const key of [1, 2]) await click(`.speed-axis__tw:nth-child(${key}) input`);
  assert.match(await readComparison(), /429/);
  assert.match(await readEnemyRange(), /加速32 429 端點可同速/);
  const alignment = await page.$eval(enemyRange, (range) => {
    const guide = document.querySelector('.speed-chart__guide');
    return Math.abs(guide.getBoundingClientRect().left - range.getBoundingClientRect().right);
  });
  assert(alignment < 2, `Tied speeds should align on the chart: ${alignment}px apart`);

  await click(allyPanelToggle);
  assert.equal(await readSpeed(), 143);
  for (const [speed, label] of [[142, '範圍重疊'], [144, '敵方全段較慢']]) {
    await setPanelSpeed(speed);
    assert((await readEnemyRange()).endsWith(label));
  }
  console.log('Both sides combine Scarf and Tailwind before rounding, including the 429 tie and adjacent speeds');

  await click(allyPanelToggle);
  assert(await page.$(room), 'The speed axis must offer a Trick Room control');
  if (existingBrowser) await click(room);
  else {
    await page.focus(room);
    await page.keyboard.press('Space');
  }
  assert(await page.$eval(room, (control) => control.checked && control.labels[0].textContent.includes('戲法空間')));
  assert.match(await readEnemyRange(), /加速32 429 敵方全段先手/);
  await click(allyPanelToggle);
  for (const [speed, label] of [[86, '敵方全段後手'], [88, '端點可同速'], [142, '範圍重疊'], [143, '端點可同速']]) {
    await setPanelSpeed(speed);
    assert((await readEnemyRange()).endsWith(label), `Wrong Trick Room comparison for ${speed * 3}`);
  }
  assert.match(await readComparison(), /429/);
  await setPanelSpeed(144);
  await click(allyPanelToggle);
  await click(room);
  assert.match(await readEnemyRange(), /加速32 429 敵方全段較慢/);
  console.log('Trick Room reverses both strict matchups, preserves the 264 and 429 ties and leaves the axis numeric');

  await click(allyPanelToggle);
  await importTeam(JSON.stringify([{ species: 'Garchomp', item: 'Choice Specs', speed: 143 }]));
  assert.match(await readComparison(), /286/);
  assert.doesNotMatch(await readComparison(), /圍巾/);
  await click(allyPanelToggle);
  await page.select(`${enemy} .pkmn-card__species-select`, 'garchomp');
  await page.waitForSelector(`${enemy} .scarf-toggle`);
  if (await page.$eval(`${enemy} .scarf-toggle`, (button) => button.getAttribute('aria-pressed')) === 'false') {
    await click(`${enemy} .scarf-toggle`);
  }
  assert.match(await readEnemyRange(), /加速32 507/);
  await page.select(`${enemy} .pkmn-card__form-select`, 'garchomp-mega');
  assert.match(await readEnemyRange(), /加速32 316/);
  assert.equal(await page.$(`${enemyRange} .scarf-mark`), null);
  console.log('Choice Specs leave ally speed unchanged and enemy Mega ignores a prior Scarf assumption');

  for (const key of [1, 2]) {
    const toggle = `.speed-axis__tw:nth-child(${key}) input`;
    if (await page.$eval(toggle, (control) => control.checked)) await click(toggle);
  }
  await page.select(`${enemy} .pkmn-card__species-select`, 'incineroar');
  await page.waitForFunction((selector) => /熾焰咆哮虎.*加速32 123/.test(
    document.querySelector(selector)?.getAttribute('aria-label') ?? ''), { polling: 50 }, enemyRange);
  await click(allyPanelToggle);
  const importInvestment = (fields) => importTeam(JSON.stringify([{ species: 'Garchomp', ...fields }]));
  const waitSavedInvestment = (speed, points) => page.waitForFunction((key, speed, points) => {
    const slot = JSON.parse(localStorage.getItem(key))?.[0];
    return slot?.speed === speed && slot.evsArePts === points && slot.evs?.spe === 4;
  }, { polling: 50 }, teamKey, speed, points);
  await importInvestment({ evs: { spe: 4 }, evsArePts: false });
  await waitSpeed(123);
  await waitSavedInvestment(123, false);
  assert.match(await readEnemyRange(), /加速32 123 端點可同速/);
  await page.select(allyForm, 'garchomp-mega');
  await waitSpeed(113);
  await waitSavedInvestment(113, false);
  await page.reload({ waitUntil: existingBrowser ? 'domcontentloaded' : 'networkidle0' });
  await waitSpeed(113);
  await page.waitForSelector(allyForm);
  await page.select(allyForm, 'garchomp');
  await waitSpeed(123);
  await waitSavedInvestment(123, false);
  assert.match(await readEnemyRange(), /加速32 123 端點可同速/);
  await importInvestment({ EVs: { speed: '4' }, evsArePts: false });
  await waitSavedInvestment(123, false);
  for (const fields of [{ evs: { spe: 4 }, evsArePts: true }, { evPts: { spe: 4 } }, { evs: { spe: 4 } }]) {
    await importInvestment(fields);
    await waitSpeed(126);
    await waitSavedInvestment(126, true);
    assert.match(await readEnemyRange(), /加速32 123 敵方全段較慢/);
  }
  console.log('Explicit EV units preserve a 123 tie through Mega and reload; four stat points give 126');

  for (const [width, height] of [[1280, 720], [1600, 900]]) {
    await page.setViewport({ width, height });
    assert(await page.evaluate(() => {
      const panel = document.querySelector('.panel--speed').getBoundingClientRect();
      return document.documentElement.scrollWidth <= window.innerWidth &&
        [...document.querySelectorAll('.speed-axis__toggles input')].every((control) => {
          const target = control.labels[0].getBoundingClientRect();
          return target.left >= panel.left && target.right <= panel.right;
        });
    }));
  }
  console.log('The corrected speed axis fits both supported desktop viewports');
  if (!existingBrowser) {
    await page.setViewport({ width: 1280, height: 720, hasTouch: true });
    assert(await page.evaluate(() => matchMedia('(pointer: coarse)').matches));
    const target = await page.$eval(room, (control) => {
      const { width, height } = control.labels[0].getBoundingClientRect();
      return { width, height };
    });
    assert(target.width >= 44 && target.height >= 44);
    console.log('The Trick Room touch target measures at least 44×44 CSS pixels');
  }
} finally {
  if (existingBrowser) browser.disconnect();
  else await browser.close();
}
