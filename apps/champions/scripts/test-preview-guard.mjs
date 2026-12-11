#!/usr/bin/env node
import assert from 'node:assert/strict';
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
} finally {
  await browser.close();
}
