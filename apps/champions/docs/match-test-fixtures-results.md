# Test fixture match results

- Fixtures: live-latest + test-1~4 (`test-1` == live-latest bytes)
- Templates: `public/sprites/sprite_poke.png` + `atlas.json` (nationalDex-keyed in-memory crops; 287 cells / 287 ids)
- Matcher: crop cleanup (right 0.05) + BG suppress + content-aware recenter + aHash prefilter + multi-scale/shift; NCC×0.55 + SSD×0.25 + aHash×0.20
- Guards (v1.4): `CONFIDENCE_THRESHOLD=0.54`, `dyn ≥0.75→0.025 / ≥0.68→0.03 / ≥0.60→0.05 / ≥0.54→0.055 / else 0.08`, coarse hue ×0.85 if hist-dist>0.75, type **hard** gate (thr=0.58; skip if low-conf), aHash top40|ham≤18
- Mask: template alpha ∩ query non-black
- Scales: `[0.9, 1.0, 1.1, 1.2, 1.35, 1.55]`; shifts: `[-8, -4, 0, 4, 8]`
- ROI Doc: v1.3-square-thumb (panel/thumb/CARD_GAP **locked** — prefer null over wrong species)
- **Overall: correct 30/30, wrong species 0, null 0**

## team-preview-live-latest

**Accuracy: 6/6** (wrong=0, null=0)

| slot | expected | matched | confidence | margin | need | types | reason | ok |
|------|----------|---------|------------|--------|------|-------|--------|----|
| 0 | froslass | froslass | 0.8285 | 0.2272 | 0.0250 | ice | ok | Y |
| 1 | garchomp | garchomp | 0.8189 | 0.2107 | 0.0250 | - | ok | Y |
| 2 | basculegion | basculegion | 0.8370 | 0.1868 | 0.0250 | water | ok | Y |
| 3 | kingambit | kingambit | 0.8039 | 0.2105 | 0.0250 | - | ok | Y |
| 4 | sneasler | sneasler | 0.8788 | 0.1935 | 0.0250 | - | ok | Y |
| 5 | golisopod | golisopod | 0.9127 | 0.3065 | 0.0250 | water | ok | Y |

## team-preview-test-1

**Accuracy: 6/6** (wrong=0, null=0)

| slot | expected | matched | confidence | margin | need | types | reason | ok |
|------|----------|---------|------------|--------|------|-------|--------|----|
| 0 | froslass | froslass | 0.8285 | 0.2272 | 0.0250 | ice | ok | Y |
| 1 | garchomp | garchomp | 0.8189 | 0.2107 | 0.0250 | - | ok | Y |
| 2 | basculegion | basculegion | 0.8370 | 0.1868 | 0.0250 | water | ok | Y |
| 3 | kingambit | kingambit | 0.8039 | 0.2105 | 0.0250 | - | ok | Y |
| 4 | sneasler | sneasler | 0.8788 | 0.1935 | 0.0250 | - | ok | Y |
| 5 | golisopod | golisopod | 0.9127 | 0.3065 | 0.0250 | water | ok | Y |

## team-preview-test-2

**Accuracy: 6/6** (wrong=0, null=0)

| slot | expected | matched | confidence | margin | need | types | reason | ok |
|------|----------|---------|------------|--------|------|-------|--------|----|
| 0 | chesnaught | chesnaught | 0.7929 | 0.2301 | 0.0250 | - | ok | Y |
| 1 | mimikyu | mimikyu | 0.8283 | 0.1537 | 0.0250 | - | ok | Y |
| 2 | ninetalesalola | ninetalesalola | 0.8386 | 0.2315 | 0.0250 | - | ok | Y |
| 3 | swampert | swampert | 0.8814 | 0.2235 | 0.0250 | water | ok | Y |
| 4 | typhlosionhisui | typhlosionhisui | 0.8951 | 0.2563 | 0.0250 | fire | ok | Y |
| 5 | greninja | greninja | 0.9062 | 0.2944 | 0.0250 | water | ok | Y |

## team-preview-test-3

**Accuracy: 6/6** (wrong=0, null=0)

| slot | expected | matched | confidence | margin | need | types | reason | ok |
|------|----------|---------|------------|--------|------|-------|--------|----|
| 0 | slowbrogalar | slowbrogalar | 0.8125 | 0.1539 | 0.0250 | - | ok | Y |
| 1 | scizor | scizor | 0.7446 | 0.2088 | 0.0300 | - | ok | Y |
| 2 | eelektross | eelektross | 0.8380 | 0.2737 | 0.0250 | electric | ok | Y |
| 3 | salamence | salamence | 0.8345 | 0.2022 | 0.0250 | - | ok | Y |
| 4 | rotomwash | rotomwash | 0.9109 | 0.2941 | 0.0250 | electric,water | ok | Y |
| 5 | gallade | gallade | 0.8368 | 0.2130 | 0.0250 | - | ok | Y |

## team-preview-test-4

**Accuracy: 6/6** (wrong=0, null=0)

| slot | expected | matched | confidence | margin | need | types | reason | ok |
|------|----------|---------|------------|--------|------|-------|--------|----|
| 0 | salamence | salamence | 0.7531 | 0.1757 | 0.0250 | flying | ok | Y |
| 1 | rillaboom | rillaboom | 0.8019 | 0.2046 | 0.0250 | - | ok | Y |
| 2 | kingambit | kingambit | 0.8136 | 0.1829 | 0.0250 | - | ok | Y |
| 3 | sylveon | sylveon | 0.8355 | 0.1806 | 0.0250 | - | ok | Y |
| 4 | rotomwash | rotomwash | 0.9038 | 0.2871 | 0.0250 | electric,water | ok | Y |
| 5 | sneasler | sneasler | 0.8873 | 0.1811 | 0.0250 | - | ok | Y |

## Misses / unidentified

- None

## Notes

- ENEMY_PANEL / THUMB_CROP / CARD_GAP_FRAC / yellow square geometry **unchanged**.
- Prefer `speciesId=null` (未識別) over wrong-species false positives.
- Primary type veto at score ≥0.58, with aliases and a dominant visual match override. Additional icons help rank the remaining candidates.
- aHash TopK=40 (fixture-tuned; prefer null over wrong species).
- Dynamic margin: dyn ≥0.75→0.025 / ≥0.68→0.03 / ≥0.60→0.05 / ≥0.54→0.055 / else 0.08.
- Match-crop cleanup: zero right 0.05 of yellow (type bleed); type icons still read from card top-right.
- Coarse hue filter is conservative (×0.85) so shinies without shiny templates are not hard-killed.
- `recognize.ts` mirrors this pipeline (`cardRect` → type crop + `thumbRectInSlot` match).
- Result: **correct 30/30, wrong=0, null=0**.
- Atlas: `sprite_poke.png` + `atlas.json` → 287 distinct templates. Shared sprites require manual form confirmation.
- Formal fixtures: `team-preview-live-latest.jpg` (= test-1) plus test-2~4. live-latest enemy: Froslass, Garchomp, Basculegion-M, Kingambit, Sneasler, Golisopod. test-2: Chesnaught, Mimikyu, Alolan Ninetales, Swampert, Hisuian Typhlosion, Greninja. test-4: Salamence, Rillaboom, Kingambit, Sylveon, Rotom-Wash, Sneasler.
- Legal roster counts: atlas cells=288, allowlist=288, pokemon.json=288.
- Enemy/ally form selector uses sibling legal forms grouped by nationalDex (regional / gender / Rotom, plus available Mega forms).
