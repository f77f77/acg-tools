import type { GeneratedPokemonRecord } from './species';

const resources = new Map<string, Promise<unknown>>();
export const DATA_TIMEOUT_MS = 8000;

export function isDataRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Share a validated response within the app session. A failed request can be retried. */
export function loadStaticJson<T>(
  url: string,
  accepts: (value: unknown) => boolean,
  timeoutMs = DATA_TIMEOUT_MS,
): Promise<T | null> {
  const key = new URL(url, document.baseURI).href;
  const existing = resources.get(key);
  if (existing) return existing as Promise<T | null>;
  const request = (async () => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) {
        const data: unknown = await response.json();
        if (accepts(data)) return data as T;
      }
    } catch {
      // Leave the file eligible for a later retry.
    }
    return null;
  })().then((result) => {
    if (result === null) resources.delete(key);
    return result;
  });
  resources.set(key, request);
  return request;
}

function validNames(value: unknown): boolean {
  return isDataRecord(value) &&
    ['en', 'zh-Hant', 'ja'].every((locale) => value[locale] == null || typeof value[locale] === 'string');
}

function validForm(value: unknown): value is Record<string, unknown> {
  if (!isDataRecord(value) || typeof value.formKey !== 'string' || !value.formKey) return false;
  if (value.showdownId != null && typeof value.showdownId !== 'string') return false;
  if (value.formNames != null && !validNames(value.formNames)) return false;
  if (!Array.isArray(value.types) || value.types.length === 0 ||
      !value.types.every((type) => typeof type === 'string')) return false;
  const stats = value.baseStats;
  return isDataRecord(stats) && ['hp', 'atk', 'def', 'spa', 'spd', 'spe'].every((key) => {
    const stat = stats[key];
    return typeof stat === 'number' && Number.isFinite(stat) && stat > 0;
  });
}

function validPokemon(value: unknown): boolean {
  return validForm(value) && typeof value.showdownId === 'string' && Boolean(value.showdownId) &&
    typeof value.speciesKey === 'string' &&
    validNames(value.names) && (value.forms == null || (Array.isArray(value.forms) && value.forms.every(validForm)));
}

export function loadPokemonRows(url: string, timeoutMs?: number): Promise<GeneratedPokemonRecord[] | null> {
  return loadStaticJson<GeneratedPokemonRecord[]>(
    url,
    (value) => Array.isArray(value) && value.length > 0 && value.every(validPokemon),
    timeoutMs,
  );
}
