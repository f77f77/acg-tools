import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const pokemon = [
  { showdownId: 'sneasler', nationalDex: 903, championsId: '0903-000', types: ['fighting', 'poison'] },
  { showdownId: 'rillaboom', nationalDex: 812, championsId: '0812-000', types: ['grass'] },
].map((row) => ({
  ...row, formKey: row.showdownId, baseStats: { hp: 80, atk: 90, def: 75, spa: 50, spd: 70, spe: 100 },
  championsLegal: true, forms: [],
  vgcDoublesMoves: [{ id: 'protect', nameEn: 'Protect', usage: '25%', rank: 1 }],
  vgcDoublesMeta: { season: 'M9', regulation: 'Regulation M-D', usageSnapshot: '2026-12-01' },
}));
const sheetName = 'fixture.png';
const sheet = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP8////fwYGBgYAGfgD/g/eHX8AAAAASUVORK5CYII=', 'base64',
);
const oldMeta = { usageSeason: 'M9', usageRegulation: 'Regulation M-D', usageUpdatedAt: '2026-12-01' };
const payloads = { pokemon, moves: [{ id: 'protect', names: { en: 'Protect' } }], meta: oldMeta };
const dataFiles = ['allowlist.json', 'legal-allowlist.json', 'meta.json', 'moves.json', 'pokemon.json'];
const cacheFile = 'cache/pokeapi-species-v1.json';

async function fixture(t, initial = payloads, regulation = oldMeta.usageRegulation) {
  const source = 'https://example.invalid/roster';
  const count = initial.pokemon.length;
  const entries = initial.pokemon.map(({ championsId: id, nationalDex, showdownId, formKey }) => ({
    id, nationalDex, form: Number(id.split('-')[1]), showdownId, formKey,
  }));
  const official = { source, regulation, count, pokemon: entries.map(({ id, nationalDex, form }) => ({ id, nationalDex, form })) };
  const allowlist = { source, count, entries };
  const atlas = {
    sheet: sheetName, sheetSize: [2, 1], cell: 1, entryCount: count,
    entries: entries.map(({ nationalDex, form, showdownId: speciesId, formKey }, x) => ({
      nationalDex, dexKey: form ? `${nationalDex}-${form}` : String(nationalDex), form, speciesId, formKey,
      types: initial.pokemon[x].types, x, y: 0, w: 1, h: 1,
    })),
  };
  const directory = await mkdtemp(path.join(tmpdir(), 'champions-data-refresh-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, 'scripts'));
  for (const file of ['build-pokemon-data.mjs', 'data-output.mjs', 'usage-snapshot.mjs', 'check-data-release.mjs',
    'usage-species-cache.mjs']) {
    await copyFile(new URL(file, import.meta.url), path.join(directory, 'scripts', file));
  }
  for (const folder of ['data', 'public/data']) {
    await mkdir(path.join(directory, folder), { recursive: true });
    for (const [key, content] of Object.entries(initial)) {
      await writeFile(path.join(directory, folder, `${key}.json`), JSON.stringify(content));
    }
  }
  await mkdir(path.join(directory, 'public/sprites'), { recursive: true });
  await Promise.all([
    writeFile(path.join(directory, 'data/legal-allowlist.json'), JSON.stringify(official)),
    writeFile(path.join(directory, 'data/allowlist.json'), JSON.stringify(allowlist)),
    writeFile(path.join(directory, 'public/sprites/atlas.json'), JSON.stringify(atlas)),
    writeFile(path.join(directory, 'public/sprites', atlas.sheet), sheet),
  ]);
  return directory;
}

function refreshArgs({ season = 'M9', fresh = false, empty = false, battle = {}, setup = '', dryRun = false } = {}) {
  const mock = `
    ${setup}
    const battle = ${JSON.stringify(battle)};
    globalThis.fetch = async (rawUrl) => {
      const url = new URL(rawUrl);
      await globalThis.beforeFetch?.(url);
      const override = globalThis.overrideResponse?.(url);
      if (override) return override;
      if (url.pathname === '/api/index') return Response.json({ battleDataFolders: [${JSON.stringify(season)}] });
      const speciesKey = url.pathname.split('/').at(-1);
      if (url.pathname.includes('/pokemon-species/') && ['sneasler', 'rillaboom', 'maushold'].includes(speciesKey)) {
        return Response.json({ varieties: [] });
      }
      if (url.pathname.startsWith('/api/battle/Doubles/')) {
        const id = url.pathname.split('/').at(-1);
        const key = url.searchParams.has('days') ? id + ':daily' : id;
        if (Object.hasOwn(battle, key)) return Response.json(battle[key]);
        if (${fresh} && url.pathname.endsWith('/sneasler') && !url.searchParams.has('days')) {
          return Response.json({ date: '2026-12-03', rows: [
            { category: 'move', name: 'Protect', percentage_value: 81, rank: 1 }
          ] });
        }
        if (${empty}) return Response.json({ rows: [
          { category: 'move', name: 'Protect', percentage_value: null, rank: 1 },
          { category: 'held_item', name: 'Focus Sash', percentage_value: 150, rank: 1 },
        ] });
        return new Response(null, { status: 404 });
      }
      throw new Error('Unexpected request to ' + url);
    };`;
  const preload = `data:text/javascript,${encodeURIComponent(mock)}`;
  const args = ['--import', preload, 'scripts/build-pokemon-data.mjs', '--usage-only'];
  if (dryRun) args.push('--dry-run');
  return args;
}

function moveSnapshot(date, percentage) {
  return { date, rows: [{ category: 'move', name: 'Protect', percentage_value: percentage, rank: 1 }] };
}

function itemSnapshot(items) {
  const snapshot = moveSnapshot('2026-12-03', 81);
  for (const [name, percentage] of items) {
    snapshot.rows.push({ category: 'held_item', name, percentage_value: percentage, rank: 1 });
  }
  return snapshot;
}

function refresh(directory, options) {
  const result = spawnSync(process.execPath, refreshArgs(options), {
    cwd: directory,
    encoding: 'utf8',
    timeout: 18000,
  });
  assert.ifError(result.error);
  return result;
}

async function assertOriginalOutputs(directory, original = payloads) {
  for (const folder of ['data', 'public/data']) {
    for (const [key, content] of Object.entries(original)) {
      assert.equal(await readFile(path.join(directory, folder, `${key}.json`), 'utf8'), JSON.stringify(content));
    }
  }
}

test('an unavailable or empty Doubles feed preserves all six files and the refresh date', async (t) => {
  const cases = [
    { initial: payloads, options: {} },
    { initial: previousRelease('M8', 'Regulation M-C'), options: { empty: true } },
  ];
  for (const { initial, options } of cases) {
    const directory = await fixture(t, initial);
    const result = refresh(directory, options);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /no usable Doubles usage/);
    await assertOriginalOutputs(directory, initial);
  }
});

test('a partial refresh updates only verified usage and keeps same-season fallback', async (t) => {
  const directory = await fixture(t);
  await writeFile(path.join(directory, 'public/data/moves.json'), '[]');
  const result = refresh(directory, { fresh: true, empty: true });
  assert.equal(result.status, 0, result.stderr);
  const output = await readFile(path.join(directory, 'data/pokemon.json'), 'utf8');
  const [sneasler, rillaboom] = JSON.parse(output);
  assert.equal(sneasler.vgcDoublesMoves[0].usage, '81%');
  assert.equal(sneasler.vgcDoublesMeta.usageSnapshot, '2026-12-03');
  assert.match(sneasler.vgcDoublesMeta.label, /更新 2026-12-03$/);
  const meta = JSON.parse(await readFile(path.join(directory, 'data/meta.json'), 'utf8'));
  assert.equal(meta.usageUpdatedAt, '2026-12-03');
  assert.match(meta.usageSourceLabel, /更新 2026-12-03$/);
  assert.deepEqual(rillaboom, pokemon[1]);
  for (const key of Object.keys(payloads)) {
    const bytes = await readFile(path.join(directory, 'data', `${key}.json`));
    assert.deepEqual(await readFile(path.join(directory, 'public/data', `${key}.json`)), bytes);
  }
});

test('replaying identical usage preserves released bytes and still repairs missing public data', async (t) => {
  const directory = await fixture(t);
  const options = { fresh: true };
  const first = refresh(directory, options);
  assert.equal(first.status, 0, first.stderr);
  const outputs = ['data', 'public/data'].flatMap(folder =>
    ['pokemon', 'moves', 'meta'].map(key => path.join(directory, folder, `${key}.json`)),
  );
  const published = await Promise.all(outputs.map(file => readFile(file)));

  const retry = refresh(directory, options);
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual(await Promise.all(outputs.map(file => readFile(file))), published);
  assert.match(retry.stdout, /already current/);

  await rm(outputs[5]);
  const repair = refresh(directory, options);
  assert.equal(repair.status, 0, repair.stderr);
  assert.deepEqual(await Promise.all(outputs.map(file => readFile(file))), published);

  const correction = refresh(directory, { battle: { sneasler: moveSnapshot('2026-12-03', 76) } });
  assert.equal(correction.status, 0, correction.stderr);
  const [changed] = JSON.parse(await readFile(outputs[0], 'utf8'));
  assert.equal(changed.vgcDoublesMoves[0].usage, '76%');
  const meta = JSON.parse(await readFile(outputs[2], 'utf8'));
  const originalMeta = JSON.parse(published[2].toString('utf8'));
  assert.notEqual(meta.generatedAt, originalMeta.generatedAt);
  assert.equal(meta.usageUpdatedAt, originalMeta.usageUpdatedAt);
});

test('the hub names index keeps its bytes until a name changes', async (t) => {
  const hub = await mkdtemp(path.join(tmpdir(), 'champions-names-refresh-'));
  t.after(() => rm(hub, { recursive: true, force: true }));
  const script = path.join(hub, 'scripts', 'build_names_index.mjs');
  const catalogue = path.join(hub, 'apps', 'champions', 'data');
  const output = path.join(hub, 'data', 'names.json');
  const namesBuilder = new URL('../../../scripts/build_names_index.mjs', import.meta.url);
  await mkdir(path.dirname(script));
  await mkdir(catalogue, { recursive: true });
  await copyFile(fileURLToPath(namesBuilder), script);
  await writeFile(path.join(catalogue, 'pokemon.json'), JSON.stringify(pokemon));

  const moves = path.join(catalogue, 'moves.json');
  const writeMove = (zh) => writeFile(moves, JSON.stringify([{ id: 'protect', names: { en: 'Protect', 'zh-Hant': zh } }]));
  const generate = () => {
    const run = spawnSync(process.execPath, [script], { cwd: hub, encoding: 'utf8' });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  await writeMove('保護');
  generate();
  const first = await readFile(output);
  assert.match(generate(), /already current/);
  assert.deepEqual(await readFile(output), first);

  await writeMove('守住');
  generate();
  const changed = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(changed.entries.find(entry => entry.kind === 'move').zh, '守住');
  assert.notEqual(changed.generatedAt, JSON.parse(first.toString('utf8')).generatedAt);
});

test('daily refresh keeps a published item translation and reuses fresh species metadata', async (t) => {
  const savedItems = [{ id: 'focus-sash', nameEn: 'Focus Sash', nameZh: '氣勢披帶', usage: '25%', rank: 1 }];
  const initial = { ...payloads, pokemon: [{ ...pokemon[0], vgcDoublesItems: savedItems }, pokemon[1]] };
  const directory = await fixture(t, initial);
  const log = path.join(directory, 'pokeapi.log');
  const options = {
    battle: { sneasler: itemSnapshot([['Focus Sash', 89], ['Life Orb', 11]]) },
    setup: `
      import fs from 'node:fs';
      globalThis.overrideResponse = (url) => {
        if (url.hostname !== 'pokeapi.co') return;
        fs.appendFileSync('pokeapi.log', url.pathname + '\\n');
        if (url.pathname.includes('/pokemon-species/')) {
          const name = url.pathname.split('/').at(-1);
          return Response.json({ name, varieties: [{ pokemon: { name } }] });
        }
        if (url.pathname.endsWith('/life-orb')) {
          return Response.json({ names: [{ language: { name: 'zh-hant' }, name: '生命寶珠' }] });
        }
        return new Response(null, { status: 404 });
      };
    `,
  };

  const cold = refresh(directory, options);
  assert.equal(cold.status, 0, cold.stderr);
  const [first] = JSON.parse(await readFile(path.join(directory, 'data/pokemon.json'), 'utf8'));
  assert.deepEqual(first.vgcDoublesItems.map(({ nameZh, usage }) => [nameZh, usage]), [
    ['氣勢披帶', '89%'], ['生命寶珠', '11%'],
  ]);
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n').sort(), [
    '/api/v2/item/life-orb', '/api/v2/pokemon-species/rillaboom', '/api/v2/pokemon-species/sneasler',
  ]);

  await writeFile(log, '');
  const warm = refresh(directory, options);
  assert.equal(warm.status, 0, warm.stderr);
  assert.equal(await readFile(log, 'utf8'), '');
  const [again] = JSON.parse(await readFile(path.join(directory, 'data/pokemon.json'), 'utf8'));
  assert.deepEqual(again, first);

  const cached = path.join(directory, cacheFile);
  const contents = JSON.parse(await readFile(cached, 'utf8'));
  contents.entries.sneasler.fetchedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
  await writeFile(cached, JSON.stringify(contents));
  const expired = refresh(directory, options);
  assert.equal(expired.status, 0, expired.stderr);
  assert.equal(await readFile(log, 'utf8'), '/api/v2/pokemon-species/sneasler\n');

  const lastSeason = { ...JSON.parse(await readFile(cached, 'utf8')), scope: 'M8:Regulation M-C' };
  const cachedBytes = JSON.stringify(lastSeason);
  await writeFile(cached, cachedBytes);
  await writeFile(log, '');
  const catalogue = path.join(directory, 'data/pokemon.json');
  const beforeDryRun = await readFile(catalogue);
  const dry = refresh(directory, { ...options, dryRun: true });
  assert.equal(dry.status, 0, dry.stderr);
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n').sort(), [
    '/api/v2/pokemon-species/rillaboom', '/api/v2/pokemon-species/sneasler',
  ]);
  assert.equal(await readFile(cached, 'utf8'), cachedBytes);
  assert.deepEqual(await readFile(catalogue), beforeDryRun);
});

test('a missing Mega with an own stone triggers a lookup even when species metadata is cached', async (t) => {
  const directory = await fixture(t);
  await mkdir(path.join(directory, 'cache'));
  await writeFile(path.join(directory, cacheFile), JSON.stringify({
    scope: 'M9:Regulation M-D',
    entries: Object.fromEntries(pokemon.map(({ showdownId: name }) => [
      name, { name, varieties: [name], fetchedAt: Date.now() },
    ])),
  }));
  const result = refresh(directory, {
    battle: { sneasler: itemSnapshot([['Sneaslerite', 89]]) },
    setup: `
      import fs from 'node:fs';
      globalThis.overrideResponse = (url) => {
        if (url.hostname !== 'pokeapi.co') return;
        fs.appendFileSync('pokeapi.log', url.pathname + '\\n');
        if (url.pathname.endsWith('/pokemon-species/sneasler')) {
          return Response.json({ name: 'sneasler', varieties: [
            { pokemon: { name: 'sneasler' } }, { pokemon: { name: 'sneasler-mega' } },
          ] });
        }
        if (url.pathname.endsWith('/pokemon/sneasler-mega')) {
          return Response.json({ id: 99999, name: 'sneasler-mega', types: [{ slot: 1, type: { name: 'fighting' } }] });
        }
        return new Response(null, { status: 404 });
      };
    `,
  });
  assert.equal(result.status, 0, result.stderr);
  const [record] = JSON.parse(await readFile(path.join(directory, 'data/pokemon.json'), 'utf8'));
  assert(record.forms.some(({ formKey }) => formKey === 'sneasler-mega'));
  assert.deepEqual((await readFile(path.join(directory, 'pokeapi.log'), 'utf8')).trim().split('\n'), [
    '/api/v2/pokemon-species/sneasler', '/api/v2/pokemon/sneasler-mega', '/api/v2/item/sneaslerite',
  ]);
});

test('an entirely older feed preserves the six released files byte for byte', async (t) => {
  const directory = await fixture(t);
  const result = refresh(directory, { battle: {
    sneasler: moveSnapshot('30_11_2026', 81),
    rillaboom: moveSnapshot('2026-11-29', 72),
  } });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /older than the stored snapshots/);
  await assertOriginalOutputs(directory);
});

test('a dated fallback updates one form without rolling back a newer saved form', async (t) => {
  const saved = {
    ...pokemon[1], vgcDoublesMeta: { ...pokemon[1].vgcDoublesMeta, usageSnapshot: '04_12_2026' },
  };
  const directory = await fixture(t, {
    ...payloads, pokemon: [pokemon[0], saved], meta: { ...oldMeta, usageUpdatedAt: '2026-12-04' },
  });
  const result = refresh(directory, { battle: {
    sneasler: moveSnapshot(null, 88),
    'sneasler:daily': { daily: [
      moveSnapshot('2099-01-01', 100),
      { ...moveSnapshot('04_12_2026', 99), season: 'M8' },
      moveSnapshot('03_12_2026', 73),
    ] },
    rillaboom: moveSnapshot('30_11_2026', 74),
  } });
  assert.equal(result.status, 0, result.stderr);
  const [sneasler, rillaboom] = JSON.parse(await readFile(path.join(directory, 'data/pokemon.json'), 'utf8'));
  const meta = JSON.parse(await readFile(path.join(directory, 'data/meta.json'), 'utf8'));
  assert.equal(sneasler.vgcDoublesMoves[0].usage, '73%');
  assert.equal(sneasler.vgcDoublesMeta.usageSnapshot, '03_12_2026');
  assert.deepEqual(rillaboom, saved);
  assert.equal(meta.usageUpdatedAt, '2026-12-04');
});

test('an undated or impossible sampling date cannot replace released data', async (t) => {
  const directory = await fixture(t);
  const result = refresh(directory, { battle: {
    sneasler: moveSnapshot('31_11_2026', 81),
    rillaboom: moveSnapshot(null, 72),
  } });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /no usable Doubles usage/);
  await assertOriginalOutputs(directory);
});

function previousRelease(season, regulation) {
  return { ...payloads,
    pokemon: pokemon.map((row) => ({ ...row, vgcDoublesMeta: { ...row.vgcDoublesMeta, season, regulation } })),
    meta: { ...oldMeta, usageSeason: season, usageRegulation: regulation },
  };
}

test('a partial new-season refresh accepts the verified roster and drops older usage', async (t) => {
  const cases = [
    { initial: previousRelease('M7', 'Regulation M-C'), season: 'M8', regulation: 'Regulation M-C' },
    { initial: previousRelease('M8', 'Regulation M-C'), season: 'M9', regulation: 'Regulation M-D' },
  ];
  for (const { initial, season, regulation } of cases) {
    const directory = await fixture(t, initial, regulation);
    const result = refresh(directory, { season, fresh: true, empty: true });
    assert.equal(result.status, 0, result.stderr);
    const [sneasler, rillaboom] = JSON.parse(await readFile(path.join(directory, 'data/pokemon.json'), 'utf8'));
    assert.equal(sneasler.vgcDoublesMeta.season, season);
    assert.equal(rillaboom.vgcDoublesMoves, undefined);
    assert.equal(rillaboom.vgcDoublesMeta, undefined);
    const meta = JSON.parse(await readFile(path.join(directory, 'data/meta.json'), 'utf8'));
    assert.equal(meta.usageSeason, season);
    assert.equal(meta.usageRegulation, regulation);
    assert.doesNotMatch(meta.sources.notes, /\bM\d+\b/);
  }
});

test('Maushold uses the Doubles ID for its season while preserving its roster and form IDs', async (t) => {
  const cases = [
    { season: 'M4', regulation: 'Regulation M-B', battle: { maushold: moveSnapshot('2026-08-05', 35) }, day: '2026-08-05' },
    { season: 'M9', regulation: 'Regulation M-D', battle: {
      'mausholdfour:daily': { daily: [{ ...moveSnapshot('2026-12-03', 35), season: 'M9' }] },
    }, day: '2026-12-03' },
  ];
  for (const { season, regulation, battle, day } of cases) {
    const initial = previousRelease(season, regulation);
    const form = { showdownId: 'maushold', formKey: 'maushold-family-of-four' };
    initial.pokemon[1] = {
      ...initial.pokemon[1], ...form, championsId: '0925-001', nationalDex: 925, types: ['normal'],
      forms: [form], vgcDoublesMeta: undefined, vgcDoublesMoves: undefined,
    };
    initial.pokemon[0] = { ...initial.pokemon[0], vgcDoublesMeta: undefined, vgcDoublesMoves: undefined };
    const directory = await fixture(t, initial, regulation);
    const result = refresh(directory, { season, battle });
    assert.equal(result.status, 0, result.stderr);
    const data = await readFile(path.join(directory, 'data/pokemon.json'));
    assert.deepEqual(await readFile(path.join(directory, 'public/data/pokemon.json')), data);
    const [, maushold] = JSON.parse(data);
    assert.equal(maushold.championsId, '0925-001');
    for (const record of [maushold, maushold.forms[0]]) {
      assert.equal(record.showdownId, form.showdownId);
      assert.equal(record.formKey, form.formKey);
      assert.equal(record.vgcDoublesMeta.season, season);
      assert.equal(record.vgcDoublesMeta.usageSnapshot, day);
      assert.equal(record.vgcDoublesMoves[0].usage, '35%');
    }
  }
});

test('daily refresh rejects an unmapped season, mismatched rules, or a regressed season before fetching usage', async (t) => {
  const cases = [
    { season: 'M10', initial: payloads, regulation: 'Regulation M-D', error: /no verified regulation mapping/ },
    { season: 'M9', initial: previousRelease('M8', 'Regulation M-C'), regulation: 'Regulation M-C',
      error: /does not match the official roster/ },
    { season: 'M7', initial: previousRelease('M8', 'Regulation M-C'), regulation: 'Regulation M-C',
      error: /older than the released season/ },
  ];
  for (const { season, initial, regulation, error } of cases) {
    const directory = await fixture(t, initial, regulation);
    const result = refresh(directory, { season, fresh: true, setup: `
      import fs from 'node:fs';
      globalThis.beforeFetch = (url) => fs.appendFileSync('requests.log', url.pathname + '\\n');
    ` });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, error);
    assert.equal(await readFile(path.join(directory, 'requests.log'), 'utf8'), '/api/index\n');
    await assertOriginalOutputs(directory, initial);
  }
});

test('an invalid release candidate never replaces existing files even if the feed has fresh usage', async (t) => {
  const directory = await fixture(t);
  const atlas = JSON.parse(await readFile(path.join(directory, 'public/sprites/atlas.json'), 'utf8'));
  const damaged = { ...atlas, entries: atlas.entries.map((row) => ({ ...row, formKey: 'wrong-form' })) };
  await writeFile(path.join(directory, 'public/sprites/atlas.json'), JSON.stringify(damaged));
  const result = refresh(directory, { fresh: true });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /Pokémon data and atlas match legal form/);
  await assertOriginalOutputs(directory);
  await assert.rejects(readFile(path.join(directory, cacheFile)), { code: 'ENOENT' });
});

test('a corrupt sprite sheet cannot publish newer usage or species cache', async (t) => {
  const directory = await fixture(t);
  const damaged = Buffer.from(sheet);
  damaged[44] ^= 1; // Change the IDAT body while keeping the PNG header and end intact.
  await writeFile(path.join(directory, 'public/sprites', sheetName), damaged);
  const result = refresh(directory, { fresh: true });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /PNG image data failed validation \(IDAT checksum mismatch\)/);
  await assertOriginalOutputs(directory);
  await assert.rejects(readFile(path.join(directory, cacheFile)), { code: 'ENOENT' });
});

test('a write failure during publication rolls back already replaced files', async (t) => {
  const directory = await fixture(t);
  const result = refresh(directory, {
    fresh: true,
    setup: `
      import fs from 'node:fs';
      import path from 'node:path';
      const target = path.resolve('public/data/moves.json');
      const fail = (file) => {
        if (file === target) throw new Error('Injected publication failure');
      };
      const write = fs.writeFileSync;
      fs.writeFileSync = (file, ...args) => { fail(file); return write(file, ...args); };
      const replace = fs.renameSync;
      fs.renameSync = (file, destination) => { fail(destination); return replace(file, destination); };
    `,
  });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /Injected publication failure/);
  await assertOriginalOutputs(directory);
  assert.deepEqual((await readdir(path.join(directory, 'data'))).sort(), dataFiles);
});

function interruptPublication(directory) {
  const stopped = refresh(directory, {
    fresh: true,
    setup: `
      import fs from 'node:fs';
      import path from 'node:path';
      const rename = fs.renameSync;
      fs.renameSync = (file, destination) => {
        rename(file, destination);
        if (destination === path.resolve('public/data/pokemon.json')) process.exit(91);
      };
    `,
  });
  assert.equal(stopped.status, 91, stopped.stderr);
}

test('a new invocation restores an update interrupted mid-publication', async (t) => {
  const directory = await fixture(t);
  interruptPublication(directory);
  assert.notEqual(
    await readFile(path.join(directory, 'data/pokemon.json'), 'utf8'),
    JSON.stringify(pokemon),
  );
  const recovered = refresh(directory);
  assert.equal(recovered.status, 1, recovered.stdout);
  assert.match(recovered.stdout, /Restored files from the interrupted Pokémon data update/);
  assert.match(recovered.stderr, /no usable Doubles usage/);
  await assertOriginalOutputs(directory);
  assert.deepEqual((await readdir(path.join(directory, 'data'))).sort(), dataFiles);
});

test('recovery can restart after two interrupted recoveries', async (t) => {
  const directory = await fixture(t);
  interruptPublication(directory);
  for (const stopAfter of [1, 3]) {
    const stopped = refresh(directory, {
      setup: `
        import fs from 'node:fs';
        import path from 'node:path';
        const rename = fs.renameSync;
        let restored = 0;
        fs.renameSync = (file, destination) => {
          rename(file, destination);
          if (path.basename(file) === 'restore' && ++restored === ${stopAfter}) process.exit(92);
        };
      `,
    });
    assert.equal(stopped.status, 92, stopped.stderr);
  }
  const recovered = refresh(directory);
  assert.equal(recovered.status, 1, recovered.stdout);
  assert.match(recovered.stdout, /Restored files from the interrupted Pokémon data update/);
  assert.match(recovered.stderr, /no usable Doubles usage/);
  await assertOriginalOutputs(directory);
  assert.deepEqual((await readdir(path.join(directory, 'data'))).sort(), dataFiles);
  const published = refresh(directory, { fresh: true });
  assert.equal(published.status, 0, published.stderr);
  const updated = JSON.parse(await readFile(path.join(directory, 'data/pokemon.json'), 'utf8'));
  assert.equal(updated[0].vgcDoublesMoves[0].usage, '81%');
});

test('a dead recovery marker from the previous updater version can be recovered', async (t) => {
  const directory = await fixture(t);
  interruptPublication(directory);
  const update = path.join(directory, 'data', '.pokemon-data-update.lock');
  await copyFile(path.join(update, 'owner'), path.join(update, 'recovering'));
  const recovered = refresh(directory);
  assert.equal(recovered.status, 1, recovered.stdout);
  assert.match(recovered.stdout, /Restored files from the interrupted Pokémon data update/);
  assert.match(recovered.stderr, /no usable Doubles usage/);
  await assertOriginalOutputs(directory);
  assert.deepEqual((await readdir(path.join(directory, 'data'))).sort(), dataFiles);
});

test('a second process cannot recover or publish while recovery is running', async (t) => {
  const directory = await fixture(t);
  interruptPublication(directory);
  const child = spawn(process.execPath, refreshArgs({
    setup: `
      import fs from 'node:fs';
      import path from 'node:path';
      const rename = fs.renameSync;
      fs.renameSync = (file, destination) => {
        if (path.basename(file) === 'restore' && !fs.existsSync('resume')) {
          console.log('Recovery is restoring previous files');
          const signal = new Int32Array(new SharedArrayBuffer(4));
          while (!fs.existsSync('resume')) Atomics.wait(signal, 0, 0, 25);
        }
        rename(file, destination);
      };
    `,
  }), { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  try {
    const event = await Promise.race([once(child.stdout, 'data'), exit]);
    assert.match(String(event[0]), /Recovery is restoring previous files/, stderr);
    const blocked = refresh(directory, { fresh: true });
    assert.equal(blocked.status, 1, blocked.stdout);
    assert.match(blocked.stderr, /A Pokémon data update holds/);
    await writeFile(path.join(directory, 'resume'), '');
    assert.equal((await exit)[0], 1);
    assert.match(stderr, /no usable Doubles usage/);
    await assertOriginalOutputs(directory);
  } finally {
    child.kill();
    await exit;
  }
});

test('a second writer fails while a running refresh owns the data', async (t) => {
  const directory = await fixture(t);
  const child = spawn(process.execPath, refreshArgs({
    setup: `
      import fs from 'node:fs/promises';
      globalThis.beforeFetch = async () => {
        while (!(await fs.stat('resume').catch(() => null))) {
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
      };
    `,
  }), { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  try {
    const event = await Promise.race([once(child.stdout, 'data'), exit]);
    assert.match(String(event[0]), /usage-only:/, stderr);
    const blocked = refresh(directory, { fresh: true });
    assert.equal(blocked.status, 1, blocked.stdout);
    assert.match(blocked.stderr, /A Pokémon data update holds/);
    await assertOriginalOutputs(directory);
    await writeFile(path.join(directory, 'resume'), '');
    assert.equal((await exit)[0], 1);
    assert.match(stderr, /no usable Doubles usage/);
  } finally {
    child.kill();
    await exit;
  }
});
