import { useEffect, useState } from 'react';
import type { PokemonSet } from '../types';
import { onSpriteAssetsRecovered, sheetSpriteDataUrl } from './spriteSheet';

export function useSheetSprite(pokemon: PokemonSet): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const { identified, speciesKey, formKey, nationalDex } = pokemon;
  useEffect(() => {
    if (!identified || !speciesKey) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    const update = () => {
      void sheetSpriteDataUrl({ speciesId: speciesKey, formKey, nationalDex }).then((next) => {
        if (!cancelled) setUrl(next);
      });
    };
    const unsubscribe = onSpriteAssetsRecovered(update);
    update();
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [identified, speciesKey, formKey, nationalDex]);
  return url;
}
