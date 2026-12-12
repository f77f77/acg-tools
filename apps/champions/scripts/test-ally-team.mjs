#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const base = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ['--disable-gpu'],
});
const teamKey = 'pkmn-ally-team-v1';
const panel = '#ally-team-panel';
const firstSpecies = `${panel} .pkmn-card:first-child .pkmn-card__species-select`;
const firstSpeed = `${panel} .pkmn-card:first-child .pkmn-card__speed-input input`;
const importer = `${panel} textarea`;

async function newPanel(context, saved) {
  const page = await context.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  page.setDefaultTimeout(10000);
  await page.evaluateOnNewDocument(({ key, saved }) => {
    localStorage.setItem('pkmn-ally-panel-open', '1');
    if (saved && !localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(saved));
  }, { key: teamKey, saved });
  return page;
}

const legacy = [{ speciesKey: 'heatran', species: '席多藍恩', speed: 122, identified: true }];
const seed = [{ ...legacy[0], moves: [{ id: 'protect', name: '守住', type: '一般' }] }];
const readStored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), teamKey);
async function clickLabel(page, label) {
  await page.waitForSelector(panel);
  assert(await page.$$eval(`${panel} button`, (buttons, label) => {
    const button = buttons.find((element) => element.textContent.trim() === label);
    button?.click();
    return Boolean(button);
  }, label), `Missing team control ${label}`);
}
async function openImport(page) {
  await clickLabel(page, 'Showdown / JSON');
  await page.waitForSelector(importer);
}
async function enterImportText(page, text) {
  await page.$eval(importer, (area, text) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }, text);
}

async function importText(page, text) {
  await enterImportText(page, text);
  await clickLabel(page, '匯入隊伍');
}

async function setSpeed(page, selector, speed) {
  await page.$eval(selector, (field, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, String(value));
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }, speed);
}

async function setLycanrocUsageFixture(page) {
  const dataUrl = new URL('data/pokemon.json', base).href;
  const response = await fetch(dataUrl);
  assert(response.ok, `Could not load fixture roster: HTTP ${response.status}`);
  const roster = await response.json();
  const records = roster.flatMap((row) => [row, ...(row.forms ?? [])]);
  const midday = records.filter((row) => row.showdownId === 'lycanroc');
  const midnight = records.filter((row) => row.showdownId === 'lycanrocmidnight');
  assert(midday.length && midnight.length, 'Both Lycanroc forms must be in the roster');
  for (const row of midday) {
    row.vgcDoublesItems = [{ id: 'focus-sash', nameEn: 'Focus Sash', nameZh: '氣勢披帶', usage: '100%' }];
    row.vgcDoublesMoves = [{ id: 'rockslide', nameEn: 'Rock Slide', usage: '100%' }];
  }
  for (const row of midnight) {
    delete row.vgcDoublesItems;
    delete row.vgcDoublesMoves;
    delete row.vgcDoublesMeta;
  }
  const body = JSON.stringify(roster);
  await page.setRequestInterception(true);
  page.on('request', (request) => request.url() === dataUrl
    ? request.respond({ status: 200, contentType: 'application/json', body })
    : request.continue());
}

async function pauseUsageRetry(page) {
  await page.setCacheEnabled(false);
  await page.setRequestInterception(true);
  let first = true;
  let release;
  const retry = new Promise((resolve) => { release = resolve; });
  page.on('request', async (request) => {
    if (new URL(request.url()).pathname.endsWith('/data/moves.json')) {
      if (first) {
        first = false;
        await request.respond({ status: 503, body: 'Injected boot error' });
        return;
      }
      await retry;
    }
    await request.continue();
  });
  return release;
}

try {
  const importContext = await browser.createBrowserContext();
  const page = await newPanel(importContext, seed);
  await page.goto(base, { waitUntil: 'networkidle0' });
  const before = await readStored(page);
  await openImport(page);

  const invalidSpeeds = ['1e309', '-1e309', '1e308', '-1', '300.5', '301', '"301"'];
  for (const text of ['[{"species":', '{"other":[]}', '{"team":[null]}', '{"team":[{}]}',
    ...invalidSpeeds.map((speed) => `[{"species":"Garchomp","speed":${speed}}]`)]) {
    await importText(page, text);
    assert.deepEqual(await readStored(page), before, `The existing team should survive ${text}`);
    assert.equal(await page.$eval(importer, (area) => area.getAttribute('aria-invalid')), 'true');
    assert.equal(await page.$eval(importer, (area) => document.activeElement === area), true);
    assert(await page.$eval(`${panel} .import-box [role="status"]`, (status) => status.textContent.trim().length > 0));
  }
  console.log('Malformed JSON and invalid panel speeds preserve the team and show an accessible error');

  const importStatus = `${panel} .import-box [role="status"]`;
  const confirmationVisible = () => page.$$eval(`${panel} button`, (buttons) =>
    buttons.some((button) => button.textContent.trim() === '仍要匯入'));
  for (const [text, slot] of [['明晚打排位，記得帶手掣', 1], ['Heatran\r\n\r\n這行只是備註', 2], ['Go', 1]]) {
    await importText(page, text);
    assert.deepEqual(await readStored(page), before, 'Unverified paste must preserve the entire team');
    assert.match(await page.$eval(importStatus, (status) => status.textContent), new RegExp(`第 ${slot} 格`));
    assert(await confirmationVisible());
    assert(await page.$eval(importer, (area) =>
      document.activeElement === area && area.getAttribute('aria-invalid') === 'false' &&
      document.getElementById(area.getAttribute('aria-describedby'))?.getAttribute('role') === 'status'));
    await clickLabel(page, '匯入隊伍');
    assert.deepEqual(await readStored(page), before, 'Repeating the primary action must never confirm an unverified paste');
  }
  await clickLabel(page, '關閉匯入');
  await openImport(page);
  assert.equal(await confirmationVisible(), false, 'Closing import clears the pending confirmation');
  await importText(page, 'Mewtwo');
  assert(await confirmationVisible());
  await enterImportText(page, 'Heatran');
  assert.equal(await confirmationVisible(), false, 'Editing the paste clears the pending confirmation');
  await clickLabel(page, '匯入隊伍');
  await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.speed === 97, {}, teamKey);

  await openImport(page);
  await importText(page, 'Mewtwo');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '仍要匯入');
  await page.keyboard.press('Space');
  await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.species === 'Mewtwo', {}, teamKey);
  await openImport(page);
  await importText(page, 'Mewtwo @ Leftovers\r\nAbility: Pressure\r\n- Psychic');
  await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.item === 'Leftovers', {}, teamKey);
  console.log('Unstructured and partial-name pastes need explicit confirmation, while complete Showdown input still imports directly');

  await openImport(page);
  await importText(page, '{"team":[{"species":"Garchomp","formKey":"garchomp-mega","item":"Binding Band","ability":"Rough Skin","moves":["Protect"],"speed":139}]}');
  await page.waitForFunction((selector) => document.querySelector(selector)?.value === 'garchomp', {}, firstSpecies);
  await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.formKey === 'garchomp-mega', {}, teamKey);
  const [imported] = await readStored(page);
  assert.equal(imported.item, 'Binding Band');
  assert.equal(imported.formKey, 'garchomp-mega');
  assert.equal(imported.ability, 'Rough Skin');
  assert.equal(imported.speed, 139);
  assert.equal(imported.moves[0].id, 'protect');
  console.log('JSON imports exact Mega form, moves, item, ability and speed');

  await openImport(page);
  await importText(page, 'Regidrago (M) @ Choice Scarf\nAbility: Dragon\'s Maw\n- Dragon Energy\n- Protect');
  await page.waitForFunction((selector) => document.querySelector(selector)?.value === 'regidrago', {}, firstSpecies);
  await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.speciesKey === 'regidrago', {}, teamKey);
  assert.equal((await readStored(page))[0].item, 'Choice Scarf');
  await openImport(page);
  await importText(page, '[]');
  await page.waitForFunction((selector) => !document.querySelector(selector)?.value, {}, firstSpecies);
  await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.every((slot) => !slot.identified), {}, teamKey);
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector(firstSpecies);
  assert((await readStored(page)).every((slot) => !slot.identified));
  await importContext.close();
  console.log('Invalid imports preserve the team, valid Showdown and JSON work, and explicitly empty teams survive reload');

  const configuredContext = await browser.createBrowserContext();
  const configured = await newPanel(configuredContext, seed);
  await setLycanrocUsageFixture(configured);
  await configured.goto(base, { waitUntil: 'networkidle0' });
  await openImport(configured);
  await importText(configured, JSON.stringify([
    { species: 'Garchomp', formKey: 'garchomp', item: 'Garchompite', ability: 'Rough Skin', moves: ['Crunch', 'Protect'], evs: { spe: 252 }, nature: 'Jolly' },
    { species: 'Heatran', formKey: 'heatran', ability: 'Flash Fire', moves: ['Protect'] },
    { species: 'Persian', formKey: 'persian', item: 'Choice Scarf', ability: 'Limber', moves: ['Protect'] },
  ]));
  const allyCard = (slot) => `${panel} .pkmn-card:nth-child(${slot})`;
  const configuredForm = (slot) => `${allyCard(slot)} .pkmn-card__form-select`;
  const metadata = (slot) => configured.$eval(`${allyCard(slot)} .pkmn-card__meta`, (meta) => meta.textContent);
  const waitForStoredForm = (slot, form, withUsage = false) => configured.waitForFunction((key, slot, form, withUsage) => {
    const row = JSON.parse(localStorage.getItem(key))?.[slot - 1];
    return row?.formKey === form && (!withUsage || row.items?.length);
  }, {}, teamKey, slot, form, withUsage);
  await waitForStoredForm(1, 'garchomp');
  await configured.focus(configuredForm(1));
  await configured.keyboard.press('ArrowDown');
  await waitForStoredForm(1, 'garchomp-mega', true);
  const [megaConfigured] = await readStored(configured);
  assert.equal(megaConfigured.item, 'Garchompite', 'Usage suggestions must not overwrite the team’s held item');
  assert.equal(megaConfigured.ability, 'Rough Skin', 'The configured base ability remains available after Mega');
  assert.deepEqual(megaConfigured.moves.slice(0, 2).map(({ id }) => id), ['crunch', 'protect']);
  assert.equal(megaConfigured.speed, 158);
  assert.match(await metadata(1), /持有道具 · Garchompite/);
  assert.match(await metadata(1), /常用道具/);
  assert.match(await metadata(1), /Mega 特性 · Sand Force/);
  for (const [width, height] of [[1280, 720], [1600, 900]]) {
    await configured.setViewport({ width, height });
    assert(await configured.$eval(`${allyCard(1)} .pkmn-card__meta`, (meta) => {
      return document.documentElement.scrollWidth <= window.innerWidth &&
        [...meta.children].every((line) => line.scrollWidth <= line.clientWidth + 1);
    }), `Ally metadata should fit at ${width}×${height}`);
  }
  await configured.reload({ waitUntil: 'networkidle0' });
  await waitForStoredForm(1, 'garchomp-mega');
  assert.match(await metadata(1), /Mega 特性 · Sand Force/);
  await configured.select(configuredForm(1), 'garchomp');
  await waitForStoredForm(1, 'garchomp', true);
  const [returned] = await readStored(configured);
  assert.equal(returned.item, 'Garchompite');
  assert.equal(returned.ability, 'Rough Skin');
  assert.equal(returned.moves[0].id, 'crunch');
  assert.equal(returned.speed, 169);
  assert.match(await metadata(1), /Rough Skin/);
  console.log('Base and Mega preserve imported moves, held item and base ability while showing the active Mega ability');

  await configured.select(configuredForm(2), 'heatran-mega');
  await waitForStoredForm(2, 'heatran-mega', true);
  assert.equal((await readStored(configured))[1].ability, 'Flash Fire');
  assert.match(await metadata(2), /Mega 特性未載入/);
  assert.match(await metadata(2), /匯入特性 · Flash Fire/);
  assert.doesNotMatch(await metadata(2), /Mega 特性 · Flash Fire/);
  await configured.select(configuredForm(3), 'persian-alola');
  await waitForStoredForm(3, 'persian-alola');
  const [, , regional] = await readStored(configured);
  assert.equal(regional.ability, undefined);
  assert.equal(regional.item, undefined);
  await configured.select(firstSpecies, 'pelipper');
  await waitForStoredForm(1, 'pelipper', true);
  const [replacement] = await readStored(configured);
  assert.equal(replacement.ability, undefined);
  assert.equal(replacement.item, undefined);
  assert(replacement.items.some(({ id }) => id === 'focus-sash'));
  assert.doesNotMatch(await metadata(1), /Garchompite|Rough Skin/);
  assert.match(await metadata(1), /常用道具/);
  await configured.select(firstSpecies, 'lycanroc');
  await waitForStoredForm(1, 'lycanroc-midday', true);
  const [midday] = await readStored(configured);
  assert.deepEqual(midday.items.map(({ id }) => id), ['focus-sash']);
  assert(midday.moves.some(({ id }) => id === 'rockslide'));
  await configured.select(configuredForm(1), 'lycanroc-midnight');
  await waitForStoredForm(1, 'lycanroc-midnight');
  await configured.waitForNetworkIdle();
  const [midnight] = await readStored(configured);
  assert.deepEqual(midnight.items, [], 'An individual form with no usage must not inherit the other form’s items');
  assert(midnight.moves.every(({ id }) => !id), 'An individual form with no usage must not inherit the other form’s moves');
  await configuredContext.close();
  console.log('Unverified Mega abilities and other forms never inherit another set’s ability, held item, or usage');

  const legacyMovesContext = await browser.createBrowserContext();
  const legacyRow = { ...returned };
  delete legacyRow.movesSource;
  const legacyMoves = await newPanel(legacyMovesContext, [legacyRow]);
  await legacyMoves.goto(base, { waitUntil: 'networkidle0' });
  await legacyMoves.select(configuredForm(1), 'garchomp-mega');
  await legacyMoves.waitForFunction((key) => {
    const slot = JSON.parse(localStorage.getItem(key))?.[0];
    return slot?.formKey === 'garchomp-mega' && Boolean(slot.items?.length);
  }, {}, teamKey);
  assert.equal((await readStored(legacyMoves))[0].moves[0].id, 'crunch');
  assert.equal((await readStored(legacyMoves))[0].movesSource, 'team');
  await legacyMovesContext.close();
  console.log('Legacy configured moves without a source tag survive a form change');

  const demoContext = await browser.createBrowserContext();
  const demo = await newPanel(demoContext);
  const releaseDemo = await pauseUsageRetry(demo);
  await demo.goto(base, { waitUntil: 'domcontentloaded' });
  await demo.waitForSelector(firstSpeed);
  await setSpeed(demo, firstSpeed, 199);
  await demo.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.speed === 199, {}, teamKey);
  releaseDemo();
  await demo.waitForNetworkIdle();
  await demo.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[1]?.moves.some((move) => move.id), {}, teamKey);
  assert.equal((await readStored(demo))[0].speed, 199);
  await demoContext.close();
  console.log('Delayed demo enrichment preserves a manually edited speed and still fills untouched cards');

  const editContext = await browser.createBrowserContext();
  const edit = await newPanel(editContext, seed);
  const releaseEdit = await pauseUsageRetry(edit);
  await edit.goto(base, { waitUntil: 'domcontentloaded' });
  await edit.waitForSelector(`${firstSpecies} option[value="garchomp"]`);
  await edit.select(firstSpecies, 'garchomp');
  await openImport(edit);
  await importText(edit, '[{"species":"Garchomp","item":"Binding Band","moves":["Protect"],"speed":139}]');
  await edit.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.item === 'Binding Band', {}, teamKey);
  releaseEdit();
  await edit.waitForNetworkIdle();
  const [latest] = await readStored(edit);
  assert.equal(latest.item, 'Binding Band');
  assert.equal(latest.moves[0].id, 'protect');
  assert.equal(latest.speed, 139);
  await editContext.close();
  console.log('An older request for the same species cannot replace imported moves, item or speed');

  const olderContext = await browser.createBrowserContext();
  const older = await newPanel(olderContext, legacy);
  await older.goto(base, { waitUntil: 'networkidle0' });
  await older.waitForSelector(firstSpecies);
  assert.equal(await older.$eval(firstSpecies, (field) => field.value), 'heatran');
  assert.equal((await readStored(older))[0].moves.length, 4);
  await olderContext.close();
  console.log('Stored teams missing a move list reopen with safe default slots');

  const megaContext = await browser.createBrowserContext();
  const savedMega = {
    speciesKey: 'garchomp', species: '烈咬陸鯊', formKey: 'garchomp-mega', identified: true,
    item: 'Garchompite', ability: 'Sand Force', moves: [{ id: 'protect', name: '守住', type: '一般' }],
  };
  const mega = await newPanel(megaContext, [{ ...savedMega, speed: 139 }, savedMega]);
  const secondSpeed = firstSpeed.replace('first-child', 'nth-child(2)');
  const retryRoster = '.data-notice button';
  let rosterOffline = true;
  await mega.setCacheEnabled(false);
  await mega.setRequestInterception(true);
  mega.on('request', (request) => {
    if (rosterOffline && new URL(request.url()).pathname.endsWith('/data/pokemon.json')) {
      return request.respond({ status: 503, body: 'Injected roster outage' });
    }
    return request.continue();
  });
  const awaitOffline = async () => {
    await mega.waitForSelector(retryRoster);
    await mega.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.length === 6, {}, teamKey);
    const [manual, calculated] = await readStored(mega);
    assert.equal(manual.formKey, 'garchomp-mega', 'Offline startup must not rewrite the saved Mega to its base form');
    assert.equal(calculated.formKey, 'garchomp-mega');
    assert.equal(manual.speed, 139);
    assert.match(await mega.$eval(`${panel} .pkmn-card:first-child .pkmn-card__form`, (label) => label.textContent), /形態資料未載入/);
    assert.equal(await mega.$eval(secondSpeed, (field) => field.value), '', 'Unknown form stats must not generate a speed');
  };
  await mega.goto(base, { waitUntil: 'networkidle0' });
  await awaitOffline();
  await mega.reload({ waitUntil: 'networkidle0' });
  await awaitOffline();
  await setSpeed(mega, firstSpeed, 147);
  await mega.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.speed === 147, {}, teamKey);
  rosterOffline = false;
  await mega.click(retryRoster);
  await mega.waitForSelector(retryRoster, { hidden: true });
  assert.deepEqual(await mega.$$eval(`${panel} .pkmn-card__form-select`, (fields) =>
    fields.map((field) => field.value)), ['garchomp-mega', 'garchomp-mega']);
  const [manual, calculated] = await readStored(mega);
  assert.equal(manual.speed, 147);
  assert.equal(manual.item, 'Garchompite');
  assert.equal(manual.ability, 'Sand Force');
  assert.equal(manual.moves[0].id, 'protect');
  assert.equal(calculated.speed, 112, 'A legacy slot without speed uses base Spe 92 for Mega Garchomp');
  assert.equal(await mega.$eval(secondSpeed, (field) => field.value), '112');
  await megaContext.close();
  console.log('Mega survives offline reload with speed 139 and keeps the offline edit to 147; missing speed uses Mega stats (112)');

  const rangeContext = await browser.createBrowserContext();
  const oldSpeeds = [{ ...seed[0], item: 'Choice Scarf', speed: 1e308 }, { ...savedMega, speed: 300 }, { ...savedMega, speed: 0 }];
  const repaired = await newPanel(rangeContext, oldSpeeds);
  async function waitForRepairedSpeeds(tab) {
    try {
      await tab.waitForFunction((key) => {
        const saved = JSON.parse(localStorage.getItem(key));
        return saved?.[0]?.speed === 97 && saved?.[1]?.speed === 300 && saved?.[2]?.speed === 0;
      }, { polling: 50 }, teamKey);
    } catch (error) {
      const saved = (await readStored(tab))?.slice(0, 3).map(({ formKey, speed }) => ({ formKey, speed }));
      throw new Error(`Expected repaired, upper-limit and cleared speeds: ${JSON.stringify(saved)}`, { cause: error });
    }
  }
  await repaired.goto(base, { waitUntil: 'networkidle0' });
  await waitForRepairedSpeeds(repaired);
  await repaired.evaluate((key, rows) => new Promise((resolve, reject) => {
    const open = indexedDB.open('champions-ally-team', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('teams', 'readwrite');
      tx.objectStore('teams').put({ value: JSON.stringify(rows), revision: 50 }, 'current');
      tx.oncomplete = () => { db.close(); localStorage.removeItem(key); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), teamKey, oldSpeeds);
  await repaired.close();
  const fromDatabase = await newPanel(rangeContext);
  await fromDatabase.goto(base, { waitUntil: 'networkidle0' });
  await waitForRepairedSpeeds(fromDatabase);
  const [repairedHeatran, preservedMega] = await readStored(fromDatabase);
  assert.equal(repairedHeatran.item, 'Choice Scarf');
  assert.equal(repairedHeatran.moves[0].id, 'protect');
  assert.equal(preservedMega.formKey, 'garchomp-mega');
  assert.equal(await fromDatabase.$eval(firstSpeed, (field) => field.value), '97');
  await rangeContext.close();
  console.log('Old browser and IndexedDB saves recalculate the invalid speed and preserve the team, 300 and 0');

  const sharedContext = await browser.createBrowserContext();
  const slowTab = await newPanel(sharedContext, seed);
  let heldRoster;
  await slowTab.setRequestInterception(true);
  slowTab.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/data/pokemon.json')) {
      heldRoster = request;
      return;
    }
    void request.continue();
  });
  await slowTab.goto(base, { waitUntil: 'domcontentloaded' });
  await slowTab.waitForSelector(firstSpecies);
  const editedTab = await newPanel(sharedContext);
  await editedTab.goto(base, { waitUntil: 'networkidle0' });
  await openImport(editedTab);
  await importText(editedTab, '[{"species":"Garchomp","formKey":"garchomp-mega","moves":["Protect"],"speed":147},{"species":"Pelipper","speed":93}]');
  await editedTab.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.speed === 147, {}, teamKey);
  assert(heldRoster, 'The old tab must still be waiting for its roster');
  await heldRoster.continue();
  await slowTab.waitForNetworkIdle();
  await slowTab.waitForSelector('.data-notice', { hidden: true });
  assert.equal((await readStored(editedTab))[0].formKey, 'garchomp-mega', 'A late startup must not replace the other tab’s import');
  assert.equal(await slowTab.$eval(firstSpecies, (field) => field.value), 'garchomp');
  assert.equal(await slowTab.$eval(firstSpeed, (field) => field.value), '147');
  console.log('A slower tab opening an old team retains and adopts the newer team after loading');

  async function holdTeamLock() {
    await editedTab.evaluate((key) => {
      window.releaseAllyLock = null;
      void navigator.locks.request(key, () => new Promise((resolve) => { window.releaseAllyLock = resolve; }));
    }, teamKey);
    await editedTab.waitForFunction(() => typeof window.releaseAllyLock === 'function');
  }
  const unlockTeam = () => editedTab.evaluate(() => { window.releaseAllyLock(); });
  const waitForSaves = (count) => editedTab.waitForFunction(async (key, count) =>
    (await navigator.locks.query()).pending.filter((lock) => lock.name === key).length === count, { polling: 50 }, teamKey, count);
  const expectSpeeds = (tab, first, second) => tab.waitForFunction(
    (selectors, expected) => selectors.every((selector, index) => document.querySelector(selector)?.value === expected[index]),
    { polling: 50 }, [firstSpeed, secondSpeed], [String(first), String(second)],
  );
  const describeTabs = () => Promise.all([editedTab, slowTab].map((tab) => tab.evaluate(async (key) => ({
    saved: JSON.parse(localStorage.getItem(key)).slice(0, 2).map(({ speciesKey, formKey, speed }) => ({ speciesKey, formKey, speed })),
    shown: [...document.querySelectorAll('#ally-team-panel .pkmn-card__speed-input input')].slice(0, 2).map((field) => field.value),
    species: document.querySelector('#ally-team-panel .pkmn-card:first-child .pkmn-card__species-select')?.value,
    locks: await navigator.locks.query(),
  }), teamKey)));

  await holdTeamLock();
  await Promise.all([setSpeed(editedTab, firstSpeed, 151), setSpeed(slowTab, secondSpeed, 96)]);
  await waitForSaves(2);
  assert.deepEqual((await readStored(editedTab)).slice(0, 2).map(({ speed }) => speed), [147, 93]);
  await Promise.all([expectSpeeds(editedTab, 151, 93), expectSpeeds(slowTab, 147, 96)]);
  await unlockTeam();
  try {
    await Promise.all([expectSpeeds(editedTab, 151, 96), expectSpeeds(slowTab, 151, 96)]);
  } catch (error) {
    throw new Error(`Both speed edits should be applied: ${JSON.stringify(await describeTabs())}`, { cause: error });
  }
  assert.deepEqual((await readStored(editedTab)).slice(0, 2).map(({ speed }) => speed), [151, 96]);
  console.log('Concurrent edits take effect immediately and both survive their serialized writes');

  await editedTab.evaluate((key) => localStorage.removeItem(key), teamKey);
  const reopened = await newPanel(sharedContext);
  await reopened.goto(base, { waitUntil: 'networkidle0' });
  await expectSpeeds(reopened, 151, 96);
  await reopened.close();
  console.log('A fresh tab restores the committed team even if the compatibility copy is missing');

  await holdTeamLock();
  await openImport(editedTab);
  await importText(editedTab, '[{"species":"Heatran","speed":121}]');
  await waitForSaves(1);
  await setSpeed(slowTab, firstSpeed, 299);
  await waitForSaves(2);
  await unlockTeam();
  try {
    await slowTab.waitForFunction((selector) => document.querySelector(selector)?.value === 'heatran', { polling: 50 }, firstSpecies);
  } catch (error) {
    throw new Error(`Shared import should win over the stale edit: ${JSON.stringify(await describeTabs())}`, { cause: error });
  }
  assert.equal(await slowTab.$eval(firstSpeed, (field) => field.value), '121');
  assert.equal((await readStored(editedTab))[0].speed, 121);
  console.log('A queued speed edit for the old occupant cannot attach to a replacement Pokémon');

  await openImport(editedTab);
  await importText(editedTab, '[]');
  await editedTab.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.every((slot) => !slot.identified), {}, teamKey);
  try {
    await slowTab.waitForFunction((selector) => !document.querySelector(selector)?.value, { polling: 50 }, firstSpecies);
  } catch (error) {
    throw new Error(`Shared clear should empty both tabs: ${JSON.stringify(await describeTabs())}`, { cause: error });
  }
  assert((await readStored(slowTab)).every((slot) => !slot.identified));
  console.log('A deliberately cleared team is shared without resurrecting an old slot');
  await sharedContext.close();

  const failureContext = await browser.createBrowserContext();
  const failurePage = await newPanel(failureContext, [seed[0], { ...savedMega, speed: 139 }]);
  await failurePage.goto(base, { waitUntil: 'networkidle0' });
  await failurePage.evaluate(() => {
    const write = IDBObjectStore.prototype.put;
    const warn = console.warn;
    window.allySaveFailures = 0;
    console.warn = (...args) => {
      if (args[0] === 'Could not save the ally team') window.allySaveFailures++;
      warn(...args);
    };
    IDBObjectStore.prototype.put = function () {
      if (window.allySaveFailures === 1) IDBObjectStore.prototype.put = write;
      throw new DOMException('Injected storage failure', 'QuotaExceededError');
    };
  });
  await setSpeed(failurePage, firstSpeed, 166);
  await failurePage.waitForFunction(() => window.allySaveFailures === 1);
  await expectSpeeds(failurePage, 166, 139);
  const saveNotice = `${panel} .data-notice`;
  await failurePage.waitForSelector(saveNotice);
  assert.match(await failurePage.$eval(`${saveNotice} [role="status"]`, (status) => status.textContent), /未能儲存/);
  assert.deepEqual((await readStored(failurePage)).slice(0, 2).map(({ speed }) => speed), [122, 139]);
  await setSpeed(failurePage, secondSpeed, 149);
  await failurePage.waitForFunction(() => window.allySaveFailures === 2);
  await expectSpeeds(failurePage, 166, 149);
  assert.deepEqual((await readStored(failurePage)).slice(0, 2).map(({ speed }) => speed), [122, 139]);
  await failurePage.click(`${saveNotice} button`);
  await failurePage.waitForFunction((key) => {
    const saved = JSON.parse(localStorage.getItem(key));
    return saved?.[0]?.speed === 166 && saved?.[1]?.speed === 149;
  }, {}, teamKey);
  await failurePage.waitForSelector(saveNotice, { hidden: true });
  await failureContext.close();
  console.log('Failed transactions retain both edits, show their status, and the retry control saves them');

  const reconnectContext = await browser.createBrowserContext();
  const reconnect = await newPanel(reconnectContext, [seed[0], { ...savedMega, speed: 139 }]);
  function watchDatabaseConnections() {
    const open = IDBFactory.prototype.open;
    let database;
    let failNextOpen = false;
    window.allyDatabaseOpened = false;
    window.allyDatabaseClosures = 0;
    IDBFactory.prototype.open = function (name, version) {
      if (name !== 'champions-ally-team') return open.call(this, name, version);
      if (failNextOpen) {
        failNextOpen = false;
        throw new DOMException('Injected reopening failure', 'UnknownError');
      }
      const request = open.call(this, name, version);
      request.addEventListener('success', () => {
        database = request.result;
        window.allyDatabaseOpened = true;
        database.addEventListener('close', (event) => {
          if (event.isTrusted) window.allyDatabaseClosures++;
        });
      });
      return request;
    };
    window.disconnectAllyDatabase = (fail) => {
      // close() makes the real connection unusable. Only a forced close emits this event.
      database.close();
      database.dispatchEvent(new Event('close'));
      failNextOpen = fail;
    };
  }
  await reconnect.evaluateOnNewDocument(watchDatabaseConnections);
  await reconnect.goto(base, { waitUntil: 'networkidle0' });
  await setSpeed(reconnect, firstSpeed, 157);
  await reconnect.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.speed === 157, {}, teamKey);
  await reconnect.evaluate(() => window.disconnectAllyDatabase(true));
  await setSpeed(reconnect, firstSpeed, 166);
  await reconnect.waitForSelector(saveNotice);
  await expectSpeeds(reconnect, 166, 139);
  assert.equal((await readStored(reconnect))[0].speed, 157, 'An unavailable database must not replace the compatibility copy');
  await reconnect.click(`${saveNotice} button`);
  await reconnect.waitForSelector(saveNotice, { hidden: true }).catch((error) => {
    throw new Error('Retry must reopen the closed database and save the queued edit', { cause: error });
  });
  assert.equal((await readStored(reconnect))[0].speed, 166);
  await reconnect.evaluate(() => window.disconnectAllyDatabase(false));
  await setSpeed(reconnect, secondSpeed, 149);
  await reconnect.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[1]?.speed === 149, {}, teamKey);

  const other = await newPanel(reconnectContext);
  await other.evaluateOnNewDocument(watchDatabaseConnections);
  await other.goto(base, { waitUntil: 'networkidle0' });
  await other.waitForFunction(() => window.allyDatabaseOpened);
  await expectSpeeds(other, 166, 149);
  const storage = await reconnect.createCDPSession();
  await storage.send('Storage.clearDataForOrigin', { origin: new URL(base).origin, storageTypes: 'indexeddb' });
  await storage.detach();
  await Promise.all([reconnect, other].map((tab) => tab.waitForFunction(() => window.allyDatabaseClosures === 1, { polling: 50 })));
  assert.deepEqual((await readStored(reconnect)).slice(0, 2).map(({ speed }) => speed), [166, 149]);
  await setSpeed(reconnect, firstSpeed, 171);
  await expectSpeeds(other, 171, 149);
  await setSpeed(other, secondSpeed, 152);
  await expectSpeeds(reconnect, 171, 152);
  await reconnect.evaluate((key) => localStorage.removeItem(key), teamKey);
  await reconnect.reload({ waitUntil: 'networkidle0' });
  await expectSpeeds(reconnect, 171, 152);
  await reconnectContext.close();
  console.log('IndexedDB reconnects after an unexpected close and both tabs keep their edits after Chrome clears the database');

  const fallbackContext = await browser.createBrowserContext();
  const fallback = await newPanel(fallbackContext, seed);
  await fallback.evaluateOnNewDocument(() => {
    Object.defineProperty(window, 'indexedDB', { value: undefined });
    Object.defineProperty(navigator, 'locks', { value: undefined });
  });
  await fallback.goto(base, { waitUntil: 'networkidle0' });
  await setSpeed(fallback, firstSpeed, 133);
  await fallback.waitForFunction((key) => JSON.parse(localStorage.getItem(key))?.[0]?.speed === 133, {}, teamKey);
  await fallback.reload({ waitUntil: 'networkidle0' });
  assert.equal(await fallback.$eval(firstSpeed, (field) => field.value), '133');
  await fallbackContext.close();
  console.log('Browsers without IndexedDB and Web Locks still retain legacy local saves');
} finally {
  await browser.close();
}
