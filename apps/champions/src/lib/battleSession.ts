import { emptySlot, type HeldItemSlot, type MoveSlot, type PokemonSet } from '../types';
import { findSpecies, speciesToSet } from './species';
import { calcStat } from './speedCalc';
import { isDataRecord } from './staticData';

const BATTLE_SESSION_KEY = 'pkmn-battle-session-v1';
const TEAM_SIZE = 6;

interface BattleSettings {
  scarfSlot: number | null;
  selectedAllyIndex: number | null;
  allyTailwind: boolean;
  enemyTailwind: boolean;
  trickRoom: boolean;
}

export interface BattlePreview {
  deviceKey?: string;
  slots: (string | null)[];
}

interface BattleRecognition {
  livePreview: BattlePreview | null;
  recognizedSlots: (string | null)[] | null;
}

interface StoredEnemy {
  speciesKey: string;
  species: string;
  formKey?: string;
  confidence?: number;
  formUncertain?: boolean;
  moves: MoveSlot[];
  items?: HeldItemSlot[];
}

function slotIndex(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < TEAM_SIZE
    ? value : null;
}

function readUsage(value: unknown): string | number | undefined {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
    ? value : undefined;
}

function readRecognizedSlots(value: unknown): (string | null)[] | null {
  if (!Array.isArray(value) || value.length !== TEAM_SIZE) return null;
  const slots = value.map((slot: unknown) =>
    typeof slot === 'string' && /^[a-z0-9-]{1,64}$/.test(slot) ? slot : null,
  );
  return slots.some(Boolean) ? slots : null;
}

function readLivePreview(value: unknown): BattlePreview | null {
  if (!isDataRecord(value) || typeof value.deviceKey !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(value.deviceKey)) return null;
  const slots = readRecognizedSlots(value.slots);
  return slots ? { deviceKey: value.deviceKey, slots } : null;
}

function readEnemy(value: unknown): StoredEnemy | null {
  if (!isDataRecord(value) || typeof value.speciesKey !== 'string' || !value.speciesKey) return null;
  const moves: MoveSlot[] = Array.isArray(value.moves) ? value.moves.slice(0, 6).flatMap((move) =>
    isDataRecord(move) && typeof move.name === 'string' && typeof move.type === 'string' ? [{
      name: move.name,
      type: move.type,
      usage: readUsage(move.usage),
      id: typeof move.id === 'string' ? move.id : undefined,
      pp: typeof move.pp === 'string' ? move.pp : undefined,
    }] : [],
  ) : [];
  const items: HeldItemSlot[] | undefined = Array.isArray(value.items) ? value.items.slice(0, 8).flatMap((item) =>
    isDataRecord(item) && typeof item.name === 'string' ? [{
      name: item.name,
      usage: readUsage(item.usage),
      id: typeof item.id === 'string' ? item.id : undefined,
    }] : [],
  ) : undefined;
  return {
    speciesKey: value.speciesKey,
    species: typeof value.species === 'string' ? value.species : value.speciesKey,
    formKey: typeof value.formKey === 'string' ? value.formKey : undefined,
    confidence: typeof value.confidence === 'number' && value.confidence >= 0 && value.confidence <= 1
      ? value.confidence : undefined,
    formUncertain: value.formUncertain === true,
    moves,
    items,
  };
}

function restoreEnemy(row: StoredEnemy | null, index: number): PokemonSet {
  const empty = emptySlot(index, 'enemy');
  if (!row) return empty;
  const species = findSpecies(row.speciesKey);
  const base = species ? speciesToSet(species, empty.id) : empty;
  const form = base.forms?.find((option) => option.formKey === row.formKey);
  // The offline roster can lack a saved form. Keep its key for a later retry.
  const missingForm = row.formKey && !form && row.formKey !== base.formKey;
  const baseStats = form?.baseStats ?? (missingForm ? empty.baseStats : base.baseStats);
  return {
    ...base,
    species: species?.nameZh ?? row.species,
    speciesKey: row.speciesKey,
    identified: true,
    formKey: form?.formKey ?? row.formKey ?? base.formKey,
    formLabel: form?.label ?? (missingForm ? undefined : base.formLabel),
    types: form?.types ?? (missingForm ? [] : base.types),
    baseStats,
    speed: baseStats.spe > 0 ? calcStat(baseStats.spe) : 0,
    confidence: row.confidence,
    formUncertain: row.formUncertain,
    moves: row.moves.length ? row.moves : base.moves,
    items: row.items,
  };
}

function storeEnemy(pokemon: PokemonSet): StoredEnemy | null {
  if (!pokemon.identified || !pokemon.speciesKey) return null;
  const { speciesKey, species, formKey, confidence, formUncertain, moves, items } = pokemon;
  return { speciesKey, species, formKey, confidence, formUncertain, moves: moves.slice(0, 6), items: items?.slice(0, 8) };
}

export function refreshBattleTeam(team: PokemonSet[]): PokemonSet[] {
  return team.map((pokemon, index) => pokemon.identified ? {
    ...restoreEnemy(storeEnemy(pokemon), index),
    thumbnailDataUrl: pokemon.thumbnailDataUrl,
  } : pokemon);
}

export function loadBattleSession(): (BattleSettings & BattleRecognition & { team: PokemonSet[] }) | null {
  try {
    const raw = sessionStorage.getItem(BATTLE_SESSION_KEY);
    if (!raw) return null;
    const stored: unknown = JSON.parse(raw);
    if (!isDataRecord(stored) || !Array.isArray(stored.slots) || stored.slots.length !== TEAM_SIZE) return null;
    const team = stored.slots.map((slot, index) => restoreEnemy(readEnemy(slot), index));
    const scarfSlot = slotIndex(stored.scarfSlot);
    const selectedAllyIndex = slotIndex(stored.selectedAllyIndex);
    const allyTailwind = stored.allyTailwind === true;
    const enemyTailwind = stored.enemyTailwind === true;
    const trickRoom = stored.trickRoom === true;
    if (!team.some((slot) => slot.identified) && selectedAllyIndex === null && !allyTailwind && !enemyTailwind && !trickRoom) return null;
    const livePreview = readLivePreview(stored.livePreview);
    // Old saves marked manually assigned species with confidence 1. Only recover measured keys.
    const recognizedSlots = readRecognizedSlots(stored.recognizedSlots) ?? livePreview?.slots ?? readRecognizedSlots(
      team.map(({ speciesKey, confidence }) => confidence != null && confidence > 0 && confidence < 1 ? speciesKey : null),
    );
    return {
      team,
      scarfSlot: scarfSlot !== null && team[scarfSlot].identified ? scarfSlot : null,
      selectedAllyIndex,
      allyTailwind,
      enemyTailwind,
      trickRoom,
      livePreview,
      recognizedSlots,
    };
  } catch {
    return null;
  }
}

export function saveBattleSession(team: PokemonSet[], settings: BattleSettings, recognition: BattleRecognition): void {
  try {
    const slots = team.map(storeEnemy);
    if (!slots.some(Boolean) && settings.selectedAllyIndex === null && !settings.allyTailwind && !settings.enemyTailwind && !settings.trickRoom) {
      sessionStorage.removeItem(BATTLE_SESSION_KEY);
      return;
    }
    const livePreview = readLivePreview(recognition.livePreview) ?? undefined;
    const recognizedSlots = readRecognizedSlots(recognition.recognizedSlots) ?? undefined;
    sessionStorage.setItem(BATTLE_SESSION_KEY, JSON.stringify({ slots, ...settings, livePreview, recognizedSlots }));
  } catch {
    // Continue playing if session storage is unavailable.
  }
}
