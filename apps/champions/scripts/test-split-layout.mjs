import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const base = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const existing = process.env.CHAMPIONS_BROWSER_URL;
const browser = existing
  ? await puppeteer.connect({ browserURL: existing })
  : await puppeteer.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ['--disable-gpu'] });
const fixture = fileURLToPath(new URL('../public/fixtures/team-preview-live-latest.jpg', import.meta.url));
const recognize = 'button[aria-label="辨認敵方隊伍"]';
const source = '.capture-sources summary';
const settings = '.settings summary';
const lastEdit = '.panel--enemy .pkmn-card:last-child .enemy-edit';

try {
  const page = existing ? (await browser.pages()).find((tab) => tab.url() === base) : await browser.newPage();
  assert(page, 'The app page must be open');
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('pkmn-champions-auto-recognize', '0');
    localStorage.setItem('pkmn-ally-panel-open', '0');
  });
  await page.setViewport({ width: 960, height: 720 });
  assert((await page.goto(base, { waitUntil: 'networkidle0' })).ok());
  await (await page.waitForSelector('input[type=file]')).uploadFile(fixture);
  await page.waitForSelector(`${recognize}:enabled`);
  await page.click(recognize);
  await page.waitForFunction(() => document.querySelector('.capture-result')?.textContent.includes('辨認 6/6'));

  async function layoutAt(width, height) {
    await page.setViewport({ width, height });
    return page.evaluate(async () => {
      document.querySelector('.layout').scrollTo(0, 0);
      document.querySelector('.layout__center').scrollTo(0, 0);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
      return {
        horizontalOverflow: Math.max(
          document.documentElement.scrollWidth - innerWidth,
          document.querySelector('.layout').scrollWidth - document.querySelector('.layout').clientWidth,
        ),
        frame: box('.capture-preview__frame'),
        capture: box('.panel--capture'),
        speed: box('.panel--speed'),
        speedControls: box('.speed-axis__toggles'),
        enemy: box('.panel--enemy'),
        grid: box('.panel__cards--enemy-grid'),
        cards: Array.from(document.querySelectorAll('.panel--enemy .pkmn-card'),
          (card) => card.getBoundingClientRect().toJSON()),
      };
    });
  }

  for (const [width, height] of [[960, 720], [1100, 700]]) {
    const layout = await layoutAt(width, height);
    assert.equal(layout.horizontalOverflow, 0, `${width}px split view must fit horizontally`);
    assert(layout.enemy.left >= layout.capture.right, `${width}px enemy panel must sit alongside capture`);
    assert(layout.speedControls.bottom <= height, `${width}px field controls must be visible on load`);
    assert(Math.abs(layout.frame.width / layout.frame.height - 16 / 9) < 0.02);
    assert.equal(layout.cards.length, 6);
    if (width === 960) {
      assert(layout.cards.every((card) => card.height > 0 && card.bottom <= layout.grid.bottom + 1),
        'All six test lineup cards must be visible in the 960×720 split view');
    }
  }
  console.log('960×720 and 1100×700 show capture, field controls, and the enemy panel side by side');

  for (const [width, height] of [[840, 720], [390, 844], [320, 640]]) {
    const layout = await layoutAt(width, height);
    assert.equal(layout.horizontalOverflow, 0, `${width}px stacked view must fit horizontally`);
    assert(layout.enemy.top >= layout.speed.bottom, `${width}px enemy panel must follow the speed chart`);
    assert.equal(layout.cards.length, 6);
    assert(layout.cards.every((card) => card.height > 0 && card.bottom <= layout.enemy.bottom + 1),
      `${width}px must lay out all enemy cards inside the panel`);
  }

  for (const [trigger, content] of [[source, '.capture-sources__menu'], [settings, '.settings__body']]) {
    await page.click(trigger);
    const inside = await page.$eval(content, (element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.left >= 0 && box.right <= innerWidth;
    });
    assert(inside, `The ${content} must fit within a 320px viewport`);
  }
  await page.click(settings);
  await layoutAt(390, 844);
  await page.$eval(`${lastEdit} summary`, (summary) => summary.scrollIntoView({ block: 'center' }));
  await page.focus(`${lastEdit} summary`);
  await page.keyboard.press('Enter');
  assert(await page.$eval(lastEdit, (element) => element.open), 'The last enemy card must be editable by keyboard');
  const lastSpecies = `${lastEdit} .pkmn-card__species-select`;
  assert.equal(await page.$eval(lastSpecies, (select) => select.value), 'golisopod');
  await page.select(lastSpecies, 'heatran');
  await page.waitForFunction((selector) => document.querySelector(selector)?.value === 'heatran', {}, lastSpecies);
  console.log('Stacked views show all six cards, keep both menus in view, and allow editing the last card');
} finally {
  if (existing) browser.disconnect();
  else await browser.close();
}
