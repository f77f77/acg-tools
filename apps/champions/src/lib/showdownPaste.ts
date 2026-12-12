import { emptySlot } from '../types';
import type { MoveSlot, PokemonSet, StatKey, Stats } from '../types';
import { resolveImportSpecies, speciesToSet } from './species';
import { getMoveDetails } from './movesCache';
import { TYPE_ID_TO_ZH, type TypeIconId } from './typeIcons';
import { inferEvsArePts, isPanelSpeed, MAX_PANEL_SPEED, speedFromInvestment } from './speedCalc';

const EV_STAT_ALIASES: Record<string, StatKey> = {
  hp: 'hp',
  atk: 'atk',
  attack: 'atk',
  def: 'def',
  defense: 'def',
  spa: 'spa',
  spatk: 'spa',
  'sp.atk': 'spa',
  'sp. atk': 'spa',
  spd: 'spd',
  spdef: 'spd',
  'sp.def': 'spd',
  'sp. def': 'spd',
  spe: 'spe',
  speed: 'spe',
  攻擊: 'atk',
  防御: 'def',
  防禦: 'def',
  特攻: 'spa',
  特防: 'spd',
  速度: 'spe',
};

export function parseEvLine(line: string): Partial<Stats> {
  const evs: Partial<Stats> = {};
  const re = /(\d+)\s*([A-Za-z.\u4e00-\u9fff]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const n = Number(m[1]);
    const key = EV_STAT_ALIASES[m[2].toLowerCase().replace(/\s+/g, '')];
    if (!key || !Number.isFinite(n)) continue;
    evs[key] = n;
  }
  return evs;
}

export function parseNatureLine(line: string): string | undefined {
  const natureMatch = line.match(/^([A-Za-z\u4e00-\u9fff]+)\s+Nature$/i);
  if (natureMatch) return natureMatch[1];
  const labeled = line.match(/^(?:Nature|性格)\s*[:：]\s*(.+)$/i);
  if (labeled) return labeled[1].trim();
  return undefined;
}

/** `Nick (Species) (F) @ Item` / `Species @ Item` / `Species-Mega @ Stone` */
export function parseShowdownHeader(header: string): { species: string; item?: string } {
  const at = header.indexOf('@');
  const left = (at >= 0 ? header.slice(0, at) : header).trim();
  const item = at >= 0 ? header.slice(at + 1).trim() || undefined : undefined;
  let name = left.replace(/\s*\([MF]\)\s*$/i, '').trim();
  const nick = name.match(/^.+\(([^()]+)\)\s*$/);
  if (nick) name = nick[1].trim();
  return { species: name, item };
}

function moveSlotFromName(name: string, fallbackType: string): MoveSlot {
  const rec = getMoveDetails(name);
  const typeEn = rec?.type?.toLowerCase() as TypeIconId | undefined;
  const type = (typeEn && TYPE_ID_TO_ZH[typeEn]) || fallbackType || '一般';
  const zh = rec?.names?.['zh-Hant'] || name;
  return { name: zh, type, id: rec?.id || name };
}

function parseMoveList(names: string[], fallbackType: string): MoveSlot[] {
  return [0, 1, 2, 3].map((i) => {
    const n = names[i];
    return n ? moveSlotFromName(n, fallbackType) : { name: '—', type: '一般' };
  });
}

function evsFromUnknown(row: Record<string, unknown>): { evs?: Partial<Stats>; evsArePts?: boolean } {
  const rawEvs = row.evs ?? row.EVs;
  const raw = rawEvs ?? row.evPts;
  const namedPoints = rawEvs == null && row.evPts != null ? true : undefined;
  const evsArePts = typeof row.evsArePts === 'boolean' ? row.evsArePts : namedPoints;
  if (!raw || typeof raw !== 'object') return { evsArePts };
  const src = raw as Record<string, unknown>;
  const evs: Partial<Stats> = {};
  for (const [k, v] of Object.entries(src)) {
    const key = EV_STAT_ALIASES[k.toLowerCase()] || (k as StatKey);
    const n = typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
    if (['hp', 'atk', 'def', 'spa', 'spd', 'spe'].includes(key) && Number.isFinite(n)) {
      evs[key as StatKey] = n;
    }
  }
  return { evs: Object.keys(evs).length ? evs : undefined, evsArePts };
}

function buildImportedSet(
  index: number,
  name: string,
  extras: {
    item?: string;
    ability?: string;
    evs?: Partial<Stats>;
    evsArePts?: boolean;
    nature?: string;
    moves?: string[];
    speed?: number;
    formHint?: string;
  },
): PokemonSet {
  const base = resolveImportSpecies(name, extras.item);
  const form = extras.formHint && base?.species.forms?.find((entry) =>
    entry.formKey.toLowerCase() === extras.formHint?.toLowerCase(),
  );
  const extendedName = extras.formHint && !name.includes('-') ? `${name}-${extras.formHint}` : name;
  const hit = base && form
    ? { species: base.species, formKey: form.formKey }
    : extendedName === name ? base : resolveImportSpecies(extendedName, extras.item);
  const evs = extras.evs;
  const evsArePts = extras.evsArePts ?? inferEvsArePts(evs);
  const nature = extras.nature;
  const movesSource = extras.moves?.some((move) => move.trim()) ? 'team' : undefined;
  if (!hit) {
    return {
      ...emptySlot(index, 'my'),
      species: extendedName,
      item: extras.item,
      ability: extras.ability,
      evs,
      evsArePts,
      nature,
      identified: Boolean(name),
      moves: parseMoveList(extras.moves ?? [], '一般'),
      movesSource,
    };
  }
  const { species: sp, formKey } = hit;
  const selectedForm = formKey ? sp.forms?.find((f) => f.formKey === formKey) : undefined;
  const types = selectedForm?.types ?? sp.types;
  const baseStats = selectedForm?.baseStats ?? sp.baseStats;
  const speed =
    extras.speed && extras.speed > 0
      ? extras.speed
      : speedFromInvestment(baseStats.spe, { evs, evsArePts, nature });
  return speciesToSet(sp, `my-${index}`, {
    item: extras.item,
    ability: extras.ability,
    evs,
    evsArePts,
    nature,
    speed,
    formKey: selectedForm?.formKey ?? formKey ?? sp.formKey,
    formLabel: selectedForm?.label ?? sp.formLabel,
    types: [...types],
    baseStats: { ...baseStats },
    moves: parseMoveList(extras.moves ?? [], types[0] ?? '一般'),
    movesSource,
  });
}

/**
 * Showdown paste / JSON 匯入。
 * 支援種族行 `Salamence-Mega`、Mega 石切形態、EVs／性格寫入 Spe。
 */
export type TeamImportResult = { team: PokemonSet[]; slotsNeedingReview?: number[] } | { error: string };

export function parseTeamImport(raw: string): TeamImportResult {
  const trimmed = raw.trim();
  if (!trimmed) return { error: '請貼上 Showdown 隊伍或 JSON。' };

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    return parseJsonTeam(trimmed);
  }
  return parseShowdownPaste(trimmed);
}

function parseJsonTeam(raw: string): TeamImportResult {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { error: 'JSON 格式有誤，請檢查引號及括號。' };
  }
  const container = data && typeof data === 'object' ? data as Record<string, unknown> : {};
  const members = Array.isArray(data) ? data : container.team ?? container.pokemon;
  if (!Array.isArray(members)) return { error: 'JSON 須包含隊伍陣列，或使用 team／pokemon 欄位。' };

  const sets: PokemonSet[] = [];
  for (const [i, member] of members.slice(0, 6).entries()) {
    if (!member || typeof member !== 'object' || Array.isArray(member)) {
      return { error: `JSON 隊伍第 ${i + 1} 格須為寶可夢資料。` };
    }
    const row = member as Record<string, unknown>;
    const name = row.species ?? row.name ?? row.speciesKey;
    if (typeof name !== 'string') return { error: `JSON 隊伍第 ${i + 1} 格缺少有效的種族名稱。` };
    if (!name.trim()) {
      sets.push(emptySlot(i, 'my'));
      continue;
    }
    const item = typeof row.item === 'string' ? row.item : undefined;
    const ability = typeof row.ability === 'string' ? row.ability : undefined;
    const nature = typeof row.nature === 'string' ? row.nature : undefined;
    const { evs, evsArePts } = evsFromUnknown(row);
    const moves = Array.isArray(row.moves)
      ? row.moves.map((move) => {
        const label = typeof move === 'string' ? move : move?.name;
        return typeof label === 'string' ? label : '';
      })
      : [];
    const speed = row.speed;
    if (speed != null && !isPanelSpeed(speed)) {
      return { error: `JSON 隊伍第 ${i + 1} 格的速度須為 0 至 ${MAX_PANEL_SPEED} 的整數。` };
    }
    const rawForm = row.formKey ?? row.form;
    const formHint = typeof rawForm === 'string' ? rawForm.trim() : undefined;
    sets.push(buildImportedSet(i, name.trim(), { item, ability, evs, evsArePts, nature, moves, speed: speed ?? undefined, formHint }));
  }
  return { team: padSix(sets) };
}

function parseShowdownPaste(raw: string): TeamImportResult {
  const blocks = raw.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const sets: PokemonSet[] = [];
  const slotsNeedingReview: number[] = [];
  for (let i = 0; i < Math.min(blocks.length, 6); i++) {
    const lines = blocks[i].split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    const { species, item } = parseShowdownHeader(lines[0]);
    if (!species) return { error: `Showdown 隊伍第 ${i + 1} 格缺少種族名稱。` };
    let ability: string | undefined;
    let nature: string | undefined;
    let evs: Partial<Stats> | undefined;
    const moves: string[] = [];
    for (const line of lines.slice(1)) {
      if (line.startsWith('Ability:') || line.startsWith('特性')) {
        ability = line.replace(/^(?:Ability|特性)\s*[:：]\s*/, '').trim();
      } else if (/^EVs?:/i.test(line) || line.startsWith('努力值')) {
        evs = parseEvLine(line);
      } else {
        const n = parseNatureLine(line);
        if (n) nature = n;
        else if (line.startsWith('- ')) moves.push(line.slice(2).trim());
      }
    }
    const set = buildImportedSet(i, species, { item, ability, evs, nature, moves });
    const hasSetDetails = (item && /\s@\s/.test(lines[0])) ||
      ability || nature || (evs && Object.keys(evs).length > 0) || moves.some(Boolean);
    if (!hasSetDetails && !resolveImportSpecies(species, item, { allowPartial: false })) {
      slotsNeedingReview.push(i + 1);
    }
    sets.push(set);
  }
  return { team: padSix(sets), slotsNeedingReview };
}

function padSix(sets: PokemonSet[]): PokemonSet[] {
  const out = [...sets];
  while (out.length < 6) out.push(emptySlot(out.length, 'my'));
  return out.slice(0, 6);
}

export const DEMO_SHOWDOWN_PASTE = `Incineroar @ Safety Goggles
Ability: Intimidate
- Fake Out
- Flare Blitz
- Knock Off
- Parting Shot

Rillaboom @ Assault Vest
Ability: Grassy Surge
- Fake Out
- Grassy Glide
- Wood Hammer
- U-turn

Urshifu-Rapid-Strike @ Focus Sash
Ability: Unseen Fist
- Surging Strikes
- Close Combat
- Aqua Jet
- Protect

Flutter Mane @ Choice Specs
Ability: Protosynthesis
- Moonblast
- Shadow Ball
- Dazzling Gleam
- Thunderbolt

Landorus-Therian @ Life Orb
Ability: Intimidate
- Earthquake
- Rock Slide
- U-turn
- Protect

Amoonguss @ Rocky Helmet
Ability: Regenerator
- Spore
- Rage Powder
- Pollen Puff
- Protect
`;
