import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const INPUTS = [
  'data/legal-allowlist.json',
  'data/allowlist.json',
  'data/pokemon.json',
  'public/data/pokemon.json',
  'data/moves.json',
  'public/data/moves.json',
  'data/meta.json',
  'public/data/meta.json',
  'public/sprites/atlas.json',
  'scripts/check-data-release.mjs',
  'scripts/usage-snapshot.mjs',
];
const atlas = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/sprites/atlas.json'), 'utf8'));
const sheet = `public/sprites/${atlas.sheet}`;

function fixture(t) {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, 'champions-release-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), temp);
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const file of [...INPUTS, sheet]) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), target);
  }
  return root;
}

function editJson(root, file, edit, mirror = false) {
  const source = path.join(root, file);
  const data = JSON.parse(fs.readFileSync(source, 'utf8'));
  edit(data);
  fs.writeFileSync(source, JSON.stringify(data));
  if (mirror) fs.copyFileSync(source, path.join(root, 'public', file));
}

function checkExit(root, error) {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/check-data-release.mjs')], { encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, error ? 1 : 0, result.stderr);
  if (error) assert.match(result.stderr, error);
}

test('published snapshot passes the release CLI', (t) => {
  checkExit(fixture(t));
});

test('public data with different bytes fails release', (t) => {
  const root = fixture(t);
  fs.appendFileSync(path.join(root, 'public/data/pokemon.json'), '\n');
  checkExit(root, /FAIL pokemon\.json matches its public copy/);
});

test('legal roster from a different regulation fails even with internally consistent usage', (t) => {
  const root = fixture(t);
  editJson(root, 'data/legal-allowlist.json', (legal) => {
    legal.regulation += ' different roster';
  });
  checkExit(root, /FAIL usage regulation matches the official roster/);
});

test('stale usage metadata on a single form fails release', (t) => {
  const root = fixture(t);
  editJson(root, 'data/pokemon.json', (pokemon) => {
    const form = pokemon.flatMap((row) => row.forms || []).find((row) => row.vgcDoublesMeta);
    assert.ok(form);
    form.vgcDoublesMeta.season += '-previous';
  }, true);
  checkExit(root, /FAIL usage for .* matches release season/);
});

test('a release date newer than its latest verified usage snapshot fails release', (t) => {
  const root = fixture(t);
  editJson(root, 'data/meta.json', (meta) => {
    meta.usageSourceLabel = meta.usageSourceLabel.replace(meta.usageUpdatedAt, '2099-01-01');
    meta.usageUpdatedAt = '2099-01-01';
  }, true);
  checkExit(root, /FAIL usage update date and source label match latest sampling date/);
});

test('an impossible date on an individual usage record fails release', (t) => {
  const root = fixture(t);
  editJson(root, 'data/pokemon.json', (pokemon) => {
    pokemon.find((row) => row.vgcDoublesMeta).vgcDoublesMeta.usageSnapshot = '31_11_2026';
  }, true);
  checkExit(root, /FAIL usage for .* has a valid sampling date/);
});

test('a wrong form mapping fails even when the official ID is present', (t) => {
  const root = fixture(t);
  editJson(root, 'data/allowlist.json', (allowlist) => {
    allowlist.entries[0].form += 1;
  });
  checkExit(root, /FAIL mapped roster covers the exact IDs/);
});

test('duplicate moves fail when both copies and declared counts agree', (t) => {
  const root = fixture(t);
  editJson(root, 'data/moves.json', (moves) => {
    moves[1].id = moves[0].id;
  }, true);
  checkExit(root, /FAIL move count and unique IDs/);
});

test('out-of-bounds atlas crops fail release', (t) => {
  const root = fixture(t);
  editJson(root, 'public/sprites/atlas.json', (atlas) => {
    atlas.entries[0].x = atlas.sheetSize[0];
  });
  checkExit(root, /FAIL atlas crops are unique, in bounds/);
});

test('a PNG truncated after the image header fails release', (t) => {
  const root = fixture(t);
  fs.truncateSync(path.join(root, sheet), 48);
  checkExit(root, /FAIL PNG header, end marker/);
});

for (const repairCrc of [false, true]) {
  test(`a damaged PNG image stream fails release ${repairCrc ? 'with valid chunk checksums' : 'with a bad checksum'}`, (t) => {
    const root = fixture(t);
    const file = path.join(root, sheet);
    const png = fs.readFileSync(file);
    let offset = 8;
    while (offset + 12 <= png.length && png.toString('ascii', offset + 4, offset + 8) !== 'IDAT') {
      offset += png.readUInt32BE(offset) + 12;
    }
    assert.equal(png.toString('ascii', offset + 4, offset + 8), 'IDAT');
    const crcOffset = offset + 8 + png.readUInt32BE(offset);
    png[offset + 8] = 0; // Invalid zlib compression method, leaving IHDR and IEND intact.
    if (repairCrc) png.writeUInt32BE(crc32(png.subarray(offset + 4, crcOffset)), crcOffset);
    fs.writeFileSync(file, png);
    checkExit(root, repairCrc ? /FAIL PNG.*cannot decompress/ : /FAIL PNG.*IDAT checksum/);
  });
}
