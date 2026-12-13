#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const base = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const fixture = fileURLToPath(new URL('../public/fixtures/team-preview-live-latest.jpg', import.meta.url));
const otherFixture = fileURLToPath(new URL('../public/fixtures/team-preview-test-2.jpg', import.meta.url));
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ['--disable-gpu'],
});

const card = '.panel--enemy .pkmn-card';
const species = '.pkmn-card__species-select';
const team = `${card} ${species}`;
const form = `${card}:nth-child(2) .pkmn-card__form-select`;
const scarf = `${card}:nth-child(3) button.scarf-toggle`;
const winds = '.speed-axis__tw input';
const room = '.speed-axis__room input';
const recognize = 'button[aria-label="辨認敵方隊伍"]';
const storageKey = 'pkmn-battle-session-v1';

const readTeam = (page) => page.$$eval(team, (fields) => fields.map((field) => field.value));
const readWinds = (page) => page.$$eval(winds, (fields) => fields.map((field) => field.checked));
const readRoom = (page) => page.$eval(room, (field) => field.checked);
const readComparison = (page) => page.$eval('.speed-context', (node) => node.textContent);
const readEnemyRanges = (page) => page.$$eval('.speed-chart__range', (buttons) =>
  buttons.map((button) => button.getAttribute('aria-label')),
);

async function initialize(page) {
  await page.setViewport({ width: 1600, height: 900 });
  await page.setCacheEnabled(false);
  await page.evaluateOnNewDocument(() => {
    if (localStorage.getItem('pkmn-champions-auto-recognize') === null) {
      localStorage.setItem('pkmn-champions-auto-recognize', '0');
    }
    window.mediaRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      window.mediaRequests++;
      throw new DOMException('No media expected for this test', 'NotAllowedError');
    };
  });
  assert((await page.goto(base, { waitUntil: 'networkidle0' })).ok());
  await page.waitForSelector(team);
}

try {
  const manual = await browser.newPage();
  await initialize(manual);
  async function scanImage(path) {
    await (await manual.waitForSelector('input[type=file]')).uploadFile(path);
    await manual.waitForSelector(`${recognize}:enabled`);
    await manual.click(recognize);
    await manual.waitForFunction(() => document.querySelector('.capture-result').textContent.includes('辨認 6/6'));
  }
  async function scanEditedImage(filename, coveredSlots, expectedStatus, swap = false) {
    const oldSource = await manual.$eval('.capture-preview__still', ({ src }) => src);
    await manual.$eval('input[type=file]', async (input, filename, coveredSlots, swap) => {
      const image = new Image();
      image.src = new URL(`fixtures/${filename}`, document.baseURI).href;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      // Hide the selected sprites while leaving the card bands and type icons visible.
      const pitch = 0.699 / 6;
      if (swap) {
        const x = Math.round(canvas.width * 0.81);
        const w = canvas.width - x;
        const h = Math.round(canvas.height * pitch);
        const y = Math.round(canvas.height * (0.137 + pitch));
        context.drawImage(image, x, y, w, h, x, y + h, w, h);
        context.drawImage(image, x, y + h, w, h, x, y, w, h);
      }
      context.fillStyle = '#613149';
      for (const slot of coveredSlots) {
        context.fillRect(canvas.width * 0.832, canvas.height * (0.137 + pitch * (slot + 0.03)),
          canvas.width * 0.074, canvas.height * pitch * 0.94);
      }
      const blob = await new Promise((resolve) => canvas.toBlob(resolve));
      const files = new DataTransfer();
      files.items.add(new File([blob], 'partly-covered.png', { type: 'image/png' }));
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, filename, coveredSlots, swap);
    await manual.waitForFunction((oldSource) => {
      const image = document.querySelector('.capture-preview__still');
      return image?.src !== oldSource && image?.complete && image?.naturalWidth;
    }, {}, oldSource);
    await manual.waitForSelector(`${recognize}:enabled`);
    await manual.$eval(recognize, (button) => button.click());
    await manual.waitForFunction(() => /辨認 \d\/6/.test(document.querySelector('.capture-result').textContent));
    assert.equal(await manual.$eval('.capture-result', (node) => node.textContent.trim()), expectedStatus);
  }
  await scanImage(fixture);
  const originalEnemyTeam = await readTeam(manual);
  await manual.select(`${card}:nth-child(1) ${species}`, 'heatran');
  await manual.click(scarf);
  for (const toggle of await manual.$$(winds)) await toggle.click();
  await manual.click(room);
  await manual.click('.panel--speed .ally-icon-strip__btn:first-child');
  const currentComparison = await readComparison(manual);
  const beforeManualReload = await manual.evaluate((key) => sessionStorage.getItem(key), storageKey);

  await manual.reload({ waitUntil: 'networkidle0' });
  await scanImage(fixture);
  assert.deepEqual(await readTeam(manual), originalEnemyTeam);
  assert.deepEqual(await readWinds(manual), [true, true], 'Rescanning the same lineup preserves both Tailwinds');
  assert.equal(await readRoom(manual), true, 'A prior manual correction does not make the original lineup a new battle');
  assert.equal(await readComparison(manual), currentComparison);
  assert.equal(await manual.$eval(scarf, (button) => button.getAttribute('aria-pressed')), 'true');

  await manual.select(form, 'garchomp-mega');
  await scanEditedImage('team-preview-live-latest.jpg', [1, 2], '辨認 4/6 · 沿用 2 格');
  assert.deepEqual(await readTeam(manual), originalEnemyTeam);
  assert.equal(await manual.$eval(form, (field) => field.value), 'garchomp-mega');
  assert.equal(await manual.$eval(scarf, (button) => button.getAttribute('aria-pressed')), 'true');
  assert.deepEqual(await readWinds(manual), [true, true]);
  assert.equal(await readRoom(manual), true);
  console.log('An aligned 4/6 rescan preserves both obscured Pokémon, their Mega and Scarf assumptions, and the field');

  const speedLabels = (await readEnemyRanges(manual)).sort();
  assert.equal(speedLabels.length, 6);
  await scanImage(fixture);
  assert.deepEqual((await readEnemyRanges(manual)).sort(), speedLabels, 'Same-order rescan preserves all six speed ranges');
  await scanEditedImage('team-preview-live-latest.jpg', [], '辨認 6/6', true);
  assert.deepEqual(await readTeam(manual), originalEnemyTeam.with(1, originalEnemyTeam[2]).with(2, originalEnemyTeam[1]));
  const movedSettings = () => manual.$$eval('.panel--enemy .pkmn-card', cards => [
    cards[1].querySelector('.scarf-toggle')?.getAttribute('aria-pressed'),
    cards[2].querySelector('.pkmn-card__form-select')?.value,
  ]);
  assert.deepEqual(await movedSettings(), ['true', 'garchomp-mega']);
  assert.deepEqual((await readEnemyRanges(manual)).sort(), speedLabels);
  await manual.reload({ waitUntil: 'networkidle0' });
  assert.deepEqual(await movedSettings(), ['true', 'garchomp-mega']);
  assert.deepEqual((await readEnemyRanges(manual)).sort(), speedLabels);
  await scanImage(fixture);
  assert.equal(await manual.$eval(form, (field) => field.value), 'garchomp-mega');
  assert.equal(await manual.$eval(scarf, (button) => button.getAttribute('aria-pressed')), 'true');
  assert.deepEqual(await readWinds(manual), [true, true]);
  assert.equal(await readRoom(manual), true);
  assert.equal(await readComparison(manual), currentComparison);
  console.log('Reordering a complete team and reloading preserves the correct Mega, Scarf and speed ranges');

  const differentTeam = ['chesnaught', 'mimikyu', 'ninetalesalola', 'swampert', 'typhlosionhisui', 'greninja'];
  await scanEditedImage('team-preview-test-2.jpg', [2], '辨認 5/6 · 新一局');
  assert.deepEqual(await readTeam(manual), differentTeam.map((key, slot) => slot === 2 ? '' : key));
  assert.deepEqual(await readWinds(manual), [false, false], 'Manual recognition of a different lineup resets both Tailwinds');
  assert.equal(await readRoom(manual), false);
  assert.equal(await manual.$('.speed-context'), null);
  assert.equal(await manual.$('.panel--enemy .scarf-toggle[aria-pressed="true"]'), null);
  assert.match(await manual.$eval('.capture-result', (node) => node.textContent), /新一局/);
  await scanImage(otherFixture);
  assert.deepEqual(await readTeam(manual), differentTeam);
  const manualSave = await manual.evaluate((key) => sessionStorage.getItem(key), storageKey);
  assert(manualSave && Buffer.byteLength(manualSave) < 12000 && !manualSave.includes('data:image'));
  assert.deepEqual(JSON.parse(manualSave).recognizedSlots, await readTeam(manual));
  console.log('Manual recognition preserves the field for the same lineup and resets it even for a partly obscured new lineup');

  await manual.evaluate((key, snapshot) => {
    const legacy = JSON.parse(snapshot);
    delete legacy.recognizedSlots;
    sessionStorage.setItem(key, JSON.stringify(legacy));
  }, storageKey, beforeManualReload);
  await manual.reload({ waitUntil: 'networkidle0' });
  const migratedLineup = await manual.evaluate((key) => JSON.parse(sessionStorage.getItem(key)).recognizedSlots, storageKey);
  assert.deepEqual(migratedLineup, [null, ...originalEnemyTeam.slice(1)]);
  await scanImage(otherFixture);
  assert.equal(await readRoom(manual), false);
  assert.deepEqual(await readWinds(manual), [false, false]);
  await manual.close();
  console.log('A legacy save recovers measured species but excludes a manual override when identifying the new team');

  const page = await browser.newPage();
  await initialize(page);
  await (await page.waitForSelector('input[type=file]')).uploadFile(fixture);
  await page.waitForSelector(`${recognize}:enabled`);
  await page.click(recognize);
  await page.waitForFunction(() => document.querySelector('.capture-result').textContent.includes('辨認 6/6'));
  assert.deepEqual(await readTeam(page), ['froslass', 'garchomp', 'basculegion', 'kingambit', 'sneasler', 'golisopod']);
  await page.select(form, 'garchomp-mega');
  await page.select(`${card}:nth-child(1) ${species}`, '');
  await page.waitForSelector(scarf);
  await page.click(scarf);
  for (const toggle of await page.$$(winds)) await toggle.click();
  await page.click(room);
  await page.click('.panel--speed .ally-icon-strip__btn:first-child');
  await page.waitForSelector('.speed-context');
  const expectedTeam = await readTeam(page);
  const expectedComparison = await readComparison(page);
  const expectedRanges = await readEnemyRanges(page);

  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector(team);
  assert.deepEqual(await readTeam(page), expectedTeam, 'Reload must restore the current enemy team');
  assert.equal(await page.$eval(form, (field) => field.value), 'garchomp-mega');
  assert.equal(await page.$eval(scarf, (button) => button.getAttribute('aria-pressed')), 'true');
  assert.deepEqual(await readWinds(page), [true, true]);
  assert.equal(await readRoom(page), true);
  assert.equal(await readComparison(page), expectedComparison);
  assert.deepEqual(await readEnemyRanges(page), expectedRanges);
  assert.match(await page.$eval('.capture-result', (node) => node.textContent), /已復原/);
  assert(await page.$eval(recognize, (button) => button.disabled), 'Reload must not restore capture');
  assert.equal(await page.evaluate(() => window.mediaRequests), 0);
  const saved = await page.evaluate((key) => sessionStorage.getItem(key), storageKey);
  assert(saved && Buffer.byteLength(saved) < 12000 && !saved.includes('data:image'), 'Keep only compact battle data');
  console.log(`Reload restores the edited enemy team, Mega, Scarf, both Tailwinds, Trick Room and the ally comparison (${Buffer.byteLength(saved)} bytes)`);

  const independent = await browser.newPage();
  await initialize(independent);
  assert.deepEqual(await readTeam(independent), Array(6).fill(''));
  assert.deepEqual(await readWinds(independent), [false, false]);
  assert.equal(await readRoom(independent), false);
  await independent.click(room);
  await independent.reload({ waitUntil: 'networkidle0' });
  assert.deepEqual(await readTeam(independent), Array(6).fill(''));
  assert.equal(await readRoom(independent), true, 'Trick Room on its own must survive reload');
  await independent.evaluate((key, snapshot) => {
    const legacy = JSON.parse(snapshot);
    delete legacy.trickRoom;
    sessionStorage.setItem(key, JSON.stringify(legacy));
  }, storageKey, saved);
  await independent.reload({ waitUntil: 'networkidle0' });
  assert.deepEqual(await readTeam(independent), expectedTeam);
  assert.deepEqual(await readWinds(independent), [true, true]);
  assert.equal(await readRoom(independent), false, 'Older battle saves start with normal speed order');
  await independent.close();
  console.log('Another tab is independent, Trick Room alone persists, and legacy saves default to normal order');

  let blockRoster = true;
  const handleRequest = (request) => {
    if (blockRoster && new URL(request.url()).pathname.endsWith('/data/pokemon.json')) {
      void request.respond({ status: 503 });
    } else {
      void request.continue();
    }
  };
  await page.setRequestInterception(true);
  page.on('request', handleRequest);
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector('.data-notice button');
  assert.deepEqual(await readTeam(page), expectedTeam);
  assert.deepEqual(await readWinds(page), [true, true]);
  assert.equal(await readRoom(page), true);
  blockRoster = false;
  await page.click('.data-notice button');
  await page.waitForSelector('.data-notice', { hidden: true });
  assert.equal(await page.$eval(form, (field) => field.value), 'garchomp-mega');
  assert.equal(await page.$eval(scarf, (button) => button.getAttribute('aria-pressed')), 'true');
  assert.deepEqual(await readEnemyRanges(page), expectedRanges);
  page.off('request', handleRequest);
  await page.setRequestInterception(false);
  console.log('The saved team and its settings survive a roster outage and the exact form returns on retry');

  await page.evaluate(() => localStorage.setItem('pkmn-champions-auto-recognize', '1'));
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector(team);
  assert.deepEqual(await readTeam(page), expectedTeam);
  await (await page.waitForSelector('input[type=file]')).uploadFile(fixture);
  await page.waitForFunction(() => document.querySelector('.capture-result').textContent.includes('辨認 6/6'));
  assert.deepEqual(await readWinds(page), [false, false]);
  assert.equal(await readRoom(page), false);
  assert.equal(await page.$('.speed-context'), null);
  assert.equal(await page.$eval(scarf, (button) => button.getAttribute('aria-pressed')), 'false');
  await page.evaluate(() => localStorage.setItem('pkmn-champions-auto-recognize', '0'));
  console.log('Automatic recognition of a new battle resets the old speed assumptions');

  await page.click(room);
  await page.click('.panel--enemy button::-p-text(下一局)');
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector(team);
  assert.deepEqual(await readTeam(page), Array(6).fill(''));
  assert.deepEqual(await readWinds(page), [false, false]);
  assert.equal(await readRoom(page), false);
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), storageKey), null);
  console.log('Next round clears the saved battle across reloads');

  await page.evaluate((key) => sessionStorage.setItem(key, '{broken json'), storageKey);
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector(team);
  assert.deepEqual(await readTeam(page), Array(6).fill(''));
  const firstSpecies = `${card}:nth-child(1) ${species}`;
  await page.select(firstSpecies, 'froslass');
  assert.equal(await page.$eval(firstSpecies, (field) => field.value), 'froslass');
  console.log('Malformed session data leaves the empty battle editable');

  const live = await browser.newPage();
  await live.setViewport({ width: 1600, height: 900 });
  await live.setCacheEnabled(false);
  await live.evaluateOnNewDocument(() => {
    localStorage.setItem('pkmn-champions-auto-recognize', '1');
    window.mediaRequests = 0;
    const currentDevice = sessionStorage.getItem('fixture-video-device') || 'fixture-gc551';
    const currentFrame = sessionStorage.getItem('fixture-video-frame') || 'team-preview-live-latest.jpg';
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: 'videoinput', deviceId: currentDevice, label: 'AVerMedia GC551 Test' },
    ];
    navigator.mediaDevices.getUserMedia = async () => {
      window.mediaRequests++;
      const image = new Image();
      image.src = new URL(`fixtures/${currentFrame}`, document.baseURI).href;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d');
      let showPreview = true;
      window.hideFixturePreview = () => { showPreview = false; };
      const draw = () => {
        if (showPreview) ctx.drawImage(image, 0, 0);
        else {
          ctx.fillStyle = '#90bfd9';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      };
      draw();
      const stream = canvas.captureStream(24);
      const track = stream.getVideoTracks()[0];
      const getSettings = track.getSettings.bind(track);
      track.getSettings = () => ({ ...getSettings(), deviceId: currentDevice });
      setInterval(() => { if (track.readyState === 'live') draw(); }, 42);
      return stream;
    };
  });
  async function openLivePreview() {
    await live.waitForSelector(team);
    assert.equal(await live.evaluate(() => window.mediaRequests), 0, 'A reload must never request capture');
    await live.$eval('.capture-sources', (menu) => {
      menu.open = true;
      [...menu.querySelectorAll('button')].find((button) => button.textContent.trim() === '開啟鏡頭').click();
    });
    await live.waitForFunction(() => document.querySelector('.capture-result')?.title === '已鎖定');
    assert.equal(await live.evaluate(() => window.mediaRequests), 1);
  }

  const liveResponse = await live.goto(base, { waitUntil: 'networkidle0' });
  assert(liveResponse?.ok(), `Live fixture navigation returned HTTP ${liveResponse?.status()}`);
  await openLivePreview();
  const recognized = await readTeam(live);
  assert.deepEqual(recognized, ['froslass', 'garchomp', 'basculegion', 'kingambit', 'sneasler', 'golisopod']);
  await live.select(form, 'garchomp-mega');
  await live.select(firstSpecies, '');
  await live.click(scarf);
  for (const toggle of await live.$$(winds)) await toggle.click();
  await live.click(room);
  await live.click('.panel--speed .ally-icon-strip__btn:first-child');
  const editedLiveTeam = await readTeam(live);
  const editedLiveRanges = await readEnemyRanges(live);
  const liveComparison = await readComparison(live);
  const savedLiveBattle = await live.evaluate((key) => sessionStorage.getItem(key), storageKey);

  await live.reload({ waitUntil: 'networkidle0' });
  assert.deepEqual(await readTeam(live), editedLiveTeam);
  await openLivePreview();
  assert.deepEqual(await readTeam(live), editedLiveTeam, 'Reopening the original live preview after reload must preserve the cleared slot');
  assert.equal(await live.$eval(form, (field) => field.value), 'garchomp-mega');
  assert.equal(await live.$eval(scarf, (button) => button.getAttribute('aria-pressed')), 'true');
  assert.deepEqual(await readWinds(live), [true, true]);
  assert.equal(await readRoom(live), true);
  assert.deepEqual(await readEnemyRanges(live), editedLiveRanges);
  assert.equal(await readComparison(live), liveComparison);
  assert(savedLiveBattle && Buffer.byteLength(savedLiveBattle) < 12000);
  assert(!savedLiveBattle.includes('fixture-gc551') && !savedLiveBattle.includes('data:image'));
  assert.match(JSON.parse(savedLiveBattle).livePreview.deviceKey, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(JSON.parse(savedLiveBattle).livePreview.slots, recognized);
  console.log(`Reload plus camera reopen retains the battle and speed assumptions (${Buffer.byteLength(savedLiveBattle)} bytes)`);

  await live.evaluate(() => window.hideFixturePreview());
  await live.waitForFunction((key) => document.querySelector('.capture-result')?.title === '待命' &&
    !JSON.parse(sessionStorage.getItem(key))?.livePreview, {}, storageKey);
  await live.reload({ waitUntil: 'networkidle0' });
  await openLivePreview();
  assert.deepEqual(await readTeam(live), recognized);
  assert.deepEqual(await readWinds(live), [false, false]);
  assert.equal(await readRoom(live), false);
  console.log('An observed departure clears the persisted preview before reload');

  for (const replacement of ['device', 'lineup', 'invalid preview']) {
    await live.evaluate((key, oldBattle, replacement) => {
      const battle = JSON.parse(oldBattle);
      if (replacement === 'invalid preview') battle.livePreview = { deviceKey: 'invalid', slots: ['froslass'] };
      sessionStorage.setItem(key, JSON.stringify(battle));
      sessionStorage.removeItem('fixture-video-device');
      sessionStorage.removeItem('fixture-video-frame');
      if (replacement === 'device') sessionStorage.setItem('fixture-video-device', 'replacement-gc551');
      if (replacement === 'lineup') sessionStorage.setItem('fixture-video-frame', 'team-preview-test-2.jpg');
    }, storageKey, savedLiveBattle, replacement);
    await live.reload({ waitUntil: 'networkidle0' });
    assert.deepEqual(await readTeam(live), editedLiveTeam);
    await openLivePreview();
    const expected = replacement === 'lineup'
      ? ['chesnaught', 'mimikyu', 'ninetalesalola', 'swampert', 'typhlosionhisui', 'greninja'] : recognized;
    assert.deepEqual(await readTeam(live), expected);
    assert.equal(await live.$('.panel--enemy .scarf-toggle[aria-pressed="true"]'), null);
    assert.equal(await live.evaluate((key) => JSON.parse(sessionStorage.getItem(key)).scarfSlot, storageKey), null);
    assert.deepEqual(await readWinds(live), [false, false]);
    assert.equal(await readRoom(live), false);
    assert.equal(await live.$('.speed-context'), null);
    console.log(`Reload handles ${replacement} as a new battle and recognizes all six slots`);
  }
} finally {
  await browser.close();
}
