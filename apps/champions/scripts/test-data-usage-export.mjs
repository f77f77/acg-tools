import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const cbdPokemon = [
  { showdownId: 'rillaboom', summary: { battleSummary: { Current: { Doubles: { position: 8 } } } } },
  { showdownId: 'sneasler', summary: { battleSummary: { Current: { Doubles: { position: 2 } } } } },
];

test('CBD ranking export leaves the official roster and app data intact', async (t) => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'champions-usage-export-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const scriptPath = 'scripts/build-pokemon-data.mjs';
  await mkdir(path.join(fixture, 'scripts'));
  await copyFile(new URL('./build-pokemon-data.mjs', import.meta.url), path.join(fixture, scriptPath));
  await copyFile(new URL('./data-output.mjs', import.meta.url), path.join(fixture, 'scripts/data-output.mjs'));
  await copyFile(new URL('./usage-snapshot.mjs', import.meta.url), path.join(fixture, 'scripts/usage-snapshot.mjs'));
  await copyFile(new URL('./check-data-release.mjs', import.meta.url), path.join(fixture, 'scripts/check-data-release.mjs'));
  await copyFile(new URL('./usage-species-cache.mjs', import.meta.url), path.join(fixture, 'scripts/usage-species-cache.mjs'));
  const protectedFiles = [
    'data/allowlist.json',
    'data/legal-allowlist.json',
    'data/legal-ids.txt',
    'data/pokemon.json',
    'data/moves.json',
    'data/meta.json',
    'public/data/pokemon.json',
    'public/data/moves.json',
    'public/data/meta.json',
  ];
  for (const file of protectedFiles) {
    const target = path.join(fixture, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file);
  }

  function exportRankings(pokemon, ...args) {
    const mock = `
      globalThis.fetch = async (url) => {
        if (String(url) !== 'https://championsbattledata.com/api/index') throw new Error('Unexpected request to ' + url);
        return Response.json({ pokemon: ${JSON.stringify(pokemon)} });
      };`;
    const preload = `data:text/javascript,${encodeURIComponent(mock)}`;
    const result = spawnSync(process.execPath, ['--import', preload, scriptPath, '--update-allowlist', ...args], {
      cwd: fixture,
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    return result;
  }

  const rankingsPath = path.join(fixture, 'data/usage-allowlist.json');
  const dryRun = exportRankings(cbdPokemon, '--dry-run', '--top=1');
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /dry-run allowlist top1: sneasler/);
  await assert.rejects(readFile(rankingsPath), { code: 'ENOENT' });

  const exported = exportRankings(cbdPokemon, '--top=1');
  assert.equal(exported.status, 0, exported.stderr);
  const rankings = await readFile(rankingsPath, 'utf8');
  assert.deepEqual(JSON.parse(rankings).showdownIds, ['sneasler']);

  const custom = exportRankings(cbdPokemon, '--top=2', '--allowlist=data/custom.json');
  assert.equal(custom.status, 0, custom.stderr);
  const customReport = JSON.parse(await readFile(path.join(fixture, 'data/custom.json'), 'utf8'));
  assert.deepEqual(customReport.showdownIds, ['sneasler', 'rillaboom']);

  const empty = exportRankings([]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /no ranked Doubles species/);
  assert.equal(await readFile(rankingsPath, 'utf8'), rankings);

  for (const file of protectedFiles) {
    const refused = exportRankings(cbdPokemon, `--allowlist=${file}`);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /cannot overwrite roster or app data/);
    assert.equal(refused.stdout, '');
    assert.equal(await readFile(path.join(fixture, file), 'utf8'), file);
  }
});
