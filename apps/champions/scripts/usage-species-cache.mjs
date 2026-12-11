import fs from 'node:fs';
import path from 'node:path';

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function openUsageSpeciesCache(root, scope) {
  const file = path.join(root, 'cache', 'pokeapi-species-v1.json');
  const entries = new Map();
  let dirty = false;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved?.scope === scope) {
      for (const [id, entry] of Object.entries(saved.entries ?? {})) {
        const age = Date.now() - entry?.fetchedAt;
        if (Number.isFinite(entry?.fetchedAt) && age >= 0 && age < MAX_AGE_MS &&
            typeof entry.name === 'string' && entry.name && Array.isArray(entry.varieties) &&
            entry.varieties.length && entry.varieties.every((name) => typeof name === 'string' && name)) {
          entries.set(id, entry);
        }
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`Could not read PokéAPI species cache: ${error.message}`);
  }

  return {
    get(id) {
      const entry = entries.get(id);
      return entry && {
        name: entry.name, varieties: entry.varieties.map((name) => ({ pokemon: { name } })),
      };
    },
    remember(id, species) {
      if (typeof species?.name !== 'string' || !species.name || !Array.isArray(species.varieties)) return;
      const varieties = species.varieties.map((row) => row?.pokemon?.name)
        .filter((name) => typeof name === 'string' && name);
      if (!varieties.length) return;
      entries.set(id, { name: species.name, varieties, fetchedAt: Date.now() });
      dirty = true;
    },
    save() {
      if (!dirty) return;
      const draft = `${file}.next`;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(draft, JSON.stringify({ scope, entries: Object.fromEntries(entries) }) + '\n');
        fs.renameSync(draft, file);
      } catch (error) {
        console.warn(`Could not save PokéAPI species cache: ${error.message}`);
      }
    },
  };
}
