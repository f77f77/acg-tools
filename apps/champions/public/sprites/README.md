# Sprite sheet templates (nationalDex keys)

Recognition loads **one** master sheet and crops cells in memory.

| File | Role |
|------|------|
| `sprite_poke.png` | Regulation M-D master sheet (2208×2208, 288 legal forms in 128×128 cells) |
| `sprite_poke.css` | `background-size` / `background-position` per dex+form |
| `atlas.json` | Parsed dex → `{x,y,w,h}` + showdownId / types |

Primary key = `nationalDex` (`6`) or `nationalDex-form` (`38-1`). Named aliases such as `6-mega-x` / `38-alola` live on `dexAliases`.
Entries with `sameSpriteAs` share a recognition candidate with the referenced dex key. They remain separately available for card sprites and manual form selection.

Do **not** explode this sheet into per-species PNG files.

Rebuild / ingest an official sheet:

```bash
python3 scripts/build-sprite-atlas.py --sheet path/to/sprite_sheet.png --css path/to/sprite_poke.css
```

Put both `sprite_poke_4.png` and `sprite_poke_4.css` in `sprite-sheet-handoff/` or the Champions app directory to rebuild without path arguments. When a directory contains multiple complete numbered pairs, the builder uses the highest number. The older handoff filenames still work.
