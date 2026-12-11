#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, inflateSync } from 'node:zlib';
import { latestUsageDay, normalizeUsageDay, recordsWithUsage } from './usage-snapshot.mjs';

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT), '..');
const MIRRORED_FILES = ['pokemon.json', 'moves.json', 'meta.json'];
const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const PNG_HEADER = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');
const PNG_FORMAT = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};
// The interlaced passes specify x/y origin and stride within the original sheet.
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function readJson(root, file) {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: ${error.message}`, { cause: error });
  }
}

function requireRows(rows, label) {
  if (!Array.isArray(rows) || rows.length === 0 || rows.some((row) => !row || typeof row !== 'object')) {
    throw new Error(`${label} must be a nonempty array of records`);
  }
}

function sameTypes(actual, expected) {
  return Array.isArray(actual) && Array.isArray(expected) &&
    actual.length === expected.length && actual.every((type, index) => type === expected[index]);
}

function pngDataProblem(sheet, width, height) {
  const [depth, color, compression, filter, interlace] = sheet.subarray(24, 29);
  const format = PNG_FORMAT[color];
  if (!format?.depths.includes(depth) || compression !== 0 || filter !== 0 || interlace > 1) {
    return 'unsupported image header';
  }
  const blocks = [];
  let palette = false;
  let pastImageData = false;
  for (let offset = 8; offset < sheet.length;) {
    if (offset + 12 > sheet.length) return 'incomplete chunk header';
    const size = sheet.readUInt32BE(offset);
    const start = offset + 8;
    const crcOffset = start + size;
    const next = crcOffset + 4;
    if (next > sheet.length) return 'incomplete chunk data';
    const kind = sheet.toString('latin1', offset + 4, start);
    if (!/^[A-Za-z]{4}$/.test(kind)) return 'invalid chunk type';
    if (crc32(sheet.subarray(offset + 4, crcOffset)) !== sheet.readUInt32BE(crcOffset)) {
      return `${kind} checksum mismatch`;
    }
    if (kind !== 'IDAT' && blocks.length) pastImageData = true;
    switch (kind) {
      case 'IHDR':
        if (offset !== 8) return 'repeated image header';
        break;
      case 'PLTE':
        if (palette || pastImageData || color === 0 || color === 4 || size === 0 ||
            size % 3 !== 0 || size > 3 * (color === 3 ? 2 ** depth : 256)) return 'invalid palette';
        palette = true;
        break;
      case 'IDAT':
        if (pastImageData || (color === 3 && !palette)) return 'invalid image chunk order';
        blocks.push(sheet.subarray(start, crcOffset));
        break;
      case 'IEND':
        if (size !== 0 || next !== sheet.length) return 'unexpected end marker';
        break;
      default:
        if (/^[A-Z]/.test(kind)) return `unknown critical chunk ${kind}`;
    }
    offset = next;
  }
  if (!blocks.length) return 'missing IDAT chunks';

  const passes = interlace === 1 ? ADAM7 : [[0, 0, 1, 1]];
  const scanlines = passes.filter(([x, y]) => x < width && y < height).map(([x, y, dx, dy]) => {
    const pixels = Math.ceil((width - x) / dx);
    return { rows: Math.ceil((height - y) / dy), stride: 1 + Math.ceil(pixels * format.channels * depth / 8) };
  });
  const expected = scanlines.reduce((sum, { rows, stride }) => sum + rows * stride, 0);
  let pixels;
  try {
    pixels = inflateSync(Buffer.concat(blocks), { maxOutputLength: expected });
  } catch {
    return 'cannot decompress IDAT scanlines';
  }
  if (pixels.length !== expected) return 'incorrect decompressed scanline length';
  let offset = 0;
  for (const { rows, stride } of scanlines) {
    for (let row = 0; row < rows; row += 1) {
      if (pixels[offset] > 4) return 'invalid scanline filter';
      offset += stride;
    }
  }
  return null;
}

export function checkDataRelease(root, check, { candidate } = {}) {
  if (!candidate) {
    for (const file of MIRRORED_FILES) {
      check(
        fs.readFileSync(path.join(root, 'data', file)).equals(fs.readFileSync(path.join(root, 'public/data', file))),
        `${file} matches its public copy`,
      );
    }
  }

  const { pokemon, moves, meta } = candidate ?? {
    pokemon: readJson(root, 'data/pokemon.json'),
    moves: readJson(root, 'data/moves.json'),
    meta: readJson(root, 'data/meta.json'),
  };
  const legal = readJson(root, 'data/legal-allowlist.json');
  const allowlist = readJson(root, 'data/allowlist.json');
  const atlas = readJson(root, 'public/sprites/atlas.json');
  requireRows(pokemon, 'pokemon.json');
  requireRows(moves, 'moves.json');
  requireRows(legal?.pokemon, 'legal-allowlist.json pokemon');
  requireRows(allowlist?.entries, 'allowlist.json entries');
  requireRows(atlas?.entries, 'atlas.json entries');

  const officialById = new Map(legal.pokemon.map((entry) => [entry.id, entry]));
  const officialCount = officialById.size;
  check(
    officialCount === legal.count && officialCount === legal.pokemon.length &&
      legal.pokemon.every(({ id, nationalDex, form }) =>
        Number.isInteger(nationalDex) && nationalDex > 0 && Number.isInteger(form) && form >= 0 &&
        id === `${String(nationalDex).padStart(4, '0')}-${String(form).padStart(3, '0')}`),
    'official roster count and unique form IDs agree',
  );
  check(
    Boolean(legal.source) && allowlist.source === legal.source &&
      allowlist.count === officialCount && allowlist.entries.length === officialCount &&
      new Set(allowlist.entries.map((entry) => entry.id)).size === officialCount &&
      allowlist.entries.every(({ id, nationalDex, form }) => {
        const official = officialById.get(id);
        return official && official.nationalDex === nationalDex && official.form === form;
      }),
    'mapped roster covers the exact IDs and forms from the official source',
  );

  const byId = new Map(pokemon.map((row) => [row.showdownId, row]));
  const atlasByKey = new Map(atlas.entries.map((entry) => [entry.dexKey, entry]));
  const invalidEntry = allowlist.entries.find((entry) => {
    const row = byId.get(entry.showdownId);
    const sprite = atlasByKey.get(entry.form ? `${entry.nationalDex}-${entry.form}` : String(entry.nationalDex));
    return !(
      Boolean(entry.showdownId) && Boolean(entry.formKey) &&
      row?.championsLegal === true && row.championsId === entry.id &&
      row.nationalDex === entry.nationalDex && row.formKey === entry.formKey &&
      Array.isArray(row.types) && row.types.length > 0 && row.types.every((type) => typeof type === 'string' && type) &&
      STATS.every((stat) => Number.isInteger(row.baseStats?.[stat]) && row.baseStats[stat] > 0) &&
      sprite?.speciesId === entry.showdownId && sprite.nationalDex === entry.nationalDex &&
      sprite.form === entry.form && sprite.formKey === entry.formKey && sameTypes(sprite.types, row.types)
    );
  });
  check(
    pokemon.length === officialCount && byId.size === officialCount &&
      atlas.entries.length === officialCount && atlasByKey.size === officialCount &&
      atlas.entryCount === officialCount && meta?.pokemonCount === officialCount &&
      meta.allowlistCount === officialCount && !invalidEntry,
    invalidEntry
      ? `Pokémon data and atlas match legal form ${invalidEntry.id} (${invalidEntry.showdownId})`
      : `all ${officialCount} legal forms have matching Pokémon data and atlas entries`,
  );
  check(
    meta?.movesCount === moves.length && new Set(moves.map(({ id }) => id)).size === moves.length &&
      moves.every(({ id }) => typeof id === 'string' && id),
    'move count and unique IDs match the release metadata',
  );

  check(
    typeof legal.regulation === 'string' && legal.regulation.trim() && meta?.usageRegulation === legal.regulation,
    `usage regulation matches the official roster (usage: ${meta?.usageRegulation}, roster: ${legal.regulation})`,
  );
  const usageRecords = recordsWithUsage(pokemon);
  const staleUsage = usageRecords.find(({ vgcDoublesMeta: usage }) =>
    usage?.season !== meta?.usageSeason || usage?.regulation !== meta?.usageRegulation);
  check(
    typeof meta?.usageSeason === 'string' && meta.usageSeason.trim() && !/^current$/i.test(meta.usageSeason) &&
      usageRecords.length > 0 && !staleUsage,
    staleUsage
      ? `usage for ${staleUsage.formKey} matches release season ${meta?.usageSeason} and regulation`
      : `usage records match explicit release season ${meta?.usageSeason} and regulation`,
  );
  const invalidDay = usageRecords.find((row) => !normalizeUsageDay(row.vgcDoublesMeta?.usageSnapshot));
  const newestDay = latestUsageDay(usageRecords);
  check(
    Boolean(newestDay) && !invalidDay && meta?.usageUpdatedAt === newestDay &&
      typeof meta.usageSourceLabel === 'string' && meta.usageSourceLabel.endsWith(`更新 ${newestDay}`),
    invalidDay
      ? `usage for ${invalidDay.formKey} has a valid sampling date`
      : `usage update date and source label match latest sampling date ${newestDay}`,
  );

  if (typeof atlas.sheet !== 'string' || !/^[\w.-]+\.png$/i.test(atlas.sheet)) {
    throw new Error('atlas.json must name a PNG in public/sprites');
  }
  const sheet = fs.readFileSync(path.join(root, 'public/sprites', atlas.sheet));
  const [sheetWidth, sheetHeight] = Array.isArray(atlas.sheetSize) ? atlas.sheetSize : [];
  const validHeader = sheet.length >= 45 && sheet.subarray(0, PNG_HEADER.length).equals(PNG_HEADER) &&
    sheet.subarray(-PNG_END.length).equals(PNG_END) &&
    sheet.readUInt32BE(16) === sheetWidth && sheet.readUInt32BE(20) === sheetHeight &&
    sheetWidth > 0 && sheetWidth <= 0x7fffffff && sheetHeight > 0 && sheetHeight <= 0x7fffffff;
  check(validHeader, 'PNG header, end marker, and atlas dimensions agree');
  if (validHeader) {
    const problem = pngDataProblem(sheet, sheetWidth, sheetHeight);
    check(!problem, problem ? `PNG image data failed validation (${problem})` : 'PNG image chunks decode to valid scanlines');
  }
  check(
    Number.isInteger(atlas.cell) && atlas.cell > 0 &&
      new Set(atlas.entries.map(({ x, y }) => `${x},${y}`)).size === atlas.entries.length &&
      atlas.entries.every(({ x, y, w, h, sameSpriteAs, nationalDex, types }) => {
        const shared = sameSpriteAs ? atlasByKey.get(sameSpriteAs) : null;
        return Number.isInteger(x) && Number.isInteger(y) && w === atlas.cell && h === atlas.cell &&
          x >= 0 && y >= 0 && x + w <= sheetWidth && y + h <= sheetHeight &&
          (!sameSpriteAs || (shared?.nationalDex === nationalDex && !shared.sameSpriteAs && sameTypes(shared.types, types)));
      }),
    'atlas crops are unique, in bounds, and shared sprite links have the same species and types',
  );
  return { pokemon, meta, byId, atlasByKey };
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT) {
  try {
    checkDataRelease(ROOT, (passed, message) => {
      if (passed) {
        console.log(`ok   ${message}`);
      } else {
        console.error(`FAIL ${message}`);
        process.exitCode = 1;
      }
    });
  } catch (error) {
    console.error(`FAIL Champions release data: ${error.message}`);
    process.exitCode = 1;
  }
}
