import { emptySlot, type HeldItemSlot, type MoveSlot, type PokemonSet, type Stats } from '../types';
import { findSpecies, speciesToSet } from './species';
import { inferEvsArePts, isPanelSpeed, speedFromInvestment } from './speedCalc';

export const ALLY_TEAM_STORAGE_KEY = 'pkmn-ally-team-v1';

interface StoredAllySlot {
  speciesKey?: string;
  species?: string;
  formKey?: string;
  item?: string;
  items?: HeldItemSlot[];
  ability?: string;
  evs?: Partial<Stats>;
  evsArePts?: boolean;
  nature?: string;
  speed?: number;
  moves?: MoveSlot[];
  movesSource?: PokemonSet['movesSource'];
  identified?: boolean;
}

export function serializeAllyTeam(team: PokemonSet[]): StoredAllySlot[] {
  return team.slice(0, 6).map((p) => ({
    speciesKey: p.speciesKey,
    species: p.species,
    formKey: p.formKey,
    item: p.item,
    items: p.items,
    ability: p.ability,
    evs: p.evs,
    evsArePts: p.evsArePts,
    nature: p.nature,
    // An unresolved form's placeholder speed should not become an explicit value.
    speed: p.speed !== 0 || p.baseStats.spe > 0 || p.speedCleared ? p.speed : undefined,
    moves: p.moves,
    movesSource: p.movesSource,
    identified: p.identified,
  }));
}

export function hydrateAllyTeam(raw: unknown): PokemonSet[] | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const slots = raw.slice(0, 6) as StoredAllySlot[];
  const hasMember = slots.some((s) => s && (s.speciesKey || (s.identified && s.species)));
  if (!hasMember) {
    const empty = Array.from({ length: 6 }, (_, i) => emptySlot(i, 'my'));
    return slots.length === empty.length &&
      slots.every((slot, i) => slot?.identified === false && slot.species === empty[i].species)
      ? empty : null;
  }
  const out: PokemonSet[] = [];
  for (let i = 0; i < 6; i++) {
    const row = slots[i];
    const empty = emptySlot(i, 'my');
    if (!row?.speciesKey && !row?.species) {
      out.push(empty);
      continue;
    }
    const moves = Array.isArray(row.moves)
      ? row.moves.filter((move) => typeof move?.name === 'string' && typeof move.type === 'string')
      : undefined;
    const movesSource = row.movesSource === 'team' || row.movesSource === 'usage' ? row.movesSource : undefined;
    const speed = isPanelSpeed(row.speed) ? row.speed : undefined;
    const sp = (row.speciesKey && findSpecies(row.speciesKey)) || (row.species ? findSpecies(row.species) : undefined);
    if (!sp) {
      out.push({
        ...empty,
        species: row.species || empty.species,
        speciesKey: row.speciesKey,
        item: row.item,
        items: row.items,
        ability: row.ability,
        evs: row.evs,
        evsArePts: row.evsArePts,
        nature: row.nature,
        speed: speed ?? 0,
        speedCleared: speed === 0,
        moves: moves ?? empty.moves,
        movesSource,
        identified: Boolean(row.identified ?? row.speciesKey),
        formKey: row.formKey,
      });
      continue;
    }
    const evs = row.evs;
    const evsArePts = row.evsArePts ?? inferEvsArePts(evs);
    const base = speciesToSet(sp, empty.id, {
      item: row.item,
      items: row.items,
      ability: row.ability,
      evs,
      evsArePts,
      nature: row.nature,
      movesSource,
      ...(moves ? { moves } : {}),
    });
    const form = base.forms?.find((option) => option.formKey === row.formKey);
    const missingForm = row.formKey && !form && row.formKey !== base.formKey && row.formKey !== base.speciesKey;
    const baseStats = form?.baseStats ?? (missingForm ? empty.baseStats : base.baseStats);
    out.push({
      ...base,
      formKey: form?.formKey ?? (missingForm ? row.formKey : base.formKey),
      formLabel: form?.label ?? (missingForm ? undefined : base.formLabel),
      types: form?.types ?? (missingForm ? [] : base.types),
      baseStats,
      speed: speed ?? (baseStats.spe > 0 ? speedFromInvestment(baseStats.spe, base) : 0),
      speedCleared: speed === 0,
    });
  }
  return out;
}

export function readAllyTeamValue(): string | null {
  try {
    return localStorage.getItem(ALLY_TEAM_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function loadAllyTeam(raw: string | null): PokemonSet[] | null {
  try {
    return raw ? hydrateAllyTeam(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function writeAllyTeamValue(value: string, previousValue: string | null): string | null {
  try {
    if (value !== previousValue) localStorage.setItem(ALLY_TEAM_STORAGE_KEY, value);
    return value;
  } catch {
    return previousValue;
  }
}
