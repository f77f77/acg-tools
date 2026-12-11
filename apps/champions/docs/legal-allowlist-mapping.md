# Legal allowlist → Showdown mapping

Generated/updated for Champions legal list (`data/legal-allowlist.json`).

- Mapped: **288** / 288
- Unique showdownIds: **288**
- Unmapped: **0**
- Method: Champions `form` → PokéAPI `pokemon-form.form_order - 1`; Gmax skipped
- Showdown/CBD ids: explicit map for regional / gender / cosmetic forms; hyphen-strip fallback
- [Official Regulation M-D eligible Pokémon](https://web-view.app.pokemonchampions.jp/battle/pages/events/rs179440087330payxlf/tc/pokemon.html)

## Notes

- Forms without M9 usage rows still get PokéAPI stats and types. The usage UI shows 未載入.
- `0658-001` uses the CBD id `greninjabond` and the PokéAPI slug `greninja-battle-bond`.
- Tatsugiri maps in sprite order to `tatsugiri`, `tatsugiridroopy`, and `tatsugiristretchy`.
- The legal four-member Maushold uses the app ID `maushold`. CBD Doubles snapshots use `maushold` in M1–M4 and `mausholdfour` from M5. [CBD species and season index](https://championsbattledata.com/api/index)
- `floette` maps to Eternal Flower (`floette-eternal`).
- `vivillonfancy` is Champions form 18 (Fancy pattern).
- Cosmetic defaults: `mimikyu` (disguised), `aegislash` (shield), `morpeko` (full belly), `palafin` (zero), `pyroar` (male).

## Refresh

```bash
node scripts/map-legal-allowlist.mjs
# then normalize/edge-case map is in script; rebuild:
node scripts/build-pokemon-data.mjs
```

See `data/allowlist.json` `entries[]` for full id → showdownId table.
