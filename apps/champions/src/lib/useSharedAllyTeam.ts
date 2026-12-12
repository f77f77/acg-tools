import { useCallback, useEffect, useRef, useState } from 'react';
import type { PokemonSet } from '../types';
import { accessAllyTeamRecord } from './allyTeamDatabase';
import { ALLY_TEAM_STORAGE_KEY, loadAllyTeam, readAllyTeamValue, serializeAllyTeam, writeAllyTeamValue } from './allyTeamStorage';

type TeamUpdate = (team: PokemonSet[]) => PokemonSet[];

async function withAllyTeamLock(save: () => Promise<void>) {
  if (navigator.locks) {
    let acquired = false;
    try {
      await navigator.locks.request(ALLY_TEAM_STORAGE_KEY, () => {
        acquired = true;
        return save();
      });
      return;
    } catch (error) {
      if (acquired) throw error;
    }
  }
  await save();
}

export function useSharedAllyTeam(buildDefault: () => PokemonSet[]) {
  const [initialAlly] = useState(() => {
    const raw = readAllyTeamValue();
    const restored = loadAllyTeam(raw);
    return { raw, restored: restored !== null, team: restored ?? buildDefault() };
  });
  const [myTeam, setMyTeam] = useState(initialAlly.team);
  const [saveError, setSaveError] = useState(false);
  const view = useRef(myTeam);
  const saved = useRef({ raw: initialAlly.raw, revision: 0, generation: 0, team: myTeam });
  const pending = useRef<TeamUpdate[]>([]);
  const saving = useRef(false);
  const notifications = useRef<BroadcastChannel | null>(null);
  const allyEdits = useRef<(symbol | undefined)[]>([]);

  const showTeam = useCallback((team: PokemonSet[]) => {
    view.current = team;
    setMyTeam(team);
  }, []);

  const adoptSharedTeam = useCallback((raw: string | null, revision: number, generation: number) => {
    const previous = saved.current;
    if (generation < previous.generation ||
        (generation === previous.generation && revision < previous.revision)) return false;
    if (raw === previous.raw) {
      previous.revision = revision;
      previous.generation = generation;
      return false;
    }
    const restored = loadAllyTeam(raw);
    if (!restored) return false;
    const previousSlots = serializeAllyTeam(previous.team);
    const restoredSlots = serializeAllyTeam(restored);
    const team = restored.map((pokemon, slot) => {
      if (JSON.stringify(restoredSlots[slot]) === JSON.stringify(previousSlots[slot])) return previous.team[slot];
      // A delayed usage lookup for a replaced slot must not overwrite the shared edit.
      allyEdits.current[slot] = undefined;
      return pokemon;
    });
    saved.current = { raw, revision, generation, team };
    return true;
  }, []);

  const commit = useCallback(async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      while (pending.current.length) {
        await withAllyTeamLock(async () => {
          let count = 0;
          let team = saved.current.team;
          const merge = (raw: string | null, revision: number, generation: number) => {
            adoptSharedTeam(raw, revision, generation);
            count = pending.current.length;
            team = pending.current.slice(0, count).reduce((current, update) => update(current), saved.current.team);
            return JSON.stringify(serializeAllyTeam(team));
          };
          const result = await accessAllyTeamRecord((current, generation) =>
            merge(current?.value ?? readAllyTeamValue(), current?.revision ?? 0, generation),
          );
          const record = result?.record;
          const legacy = readAllyTeamValue();
          const value = record?.value ?? merge(legacy, 0, 0);
          const mirror = writeAllyTeamValue(value, legacy);
          if (!record && mirror !== value) throw new Error('Could not write the local save');
          const revision = record?.revision ?? saved.current.revision;
          const changed = revision !== saved.current.revision;
          saved.current = { raw: record?.value ?? mirror, revision, generation: result?.generation ?? 0, team };
          pending.current.splice(0, count);
          showTeam(pending.current.reduce((current, update) => update(current), team));
          if (changed) notifications.current?.postMessage(revision);
        });
      }
      setSaveError(false);
    } catch (error) {
      // Keep the edits queued for an explicit retry or the next edit.
      setSaveError(true);
      console.warn('Could not save the ally team', error);
    } finally {
      saving.current = false;
    }
  }, [adoptSharedTeam, showTeam]);

  // Apply edits immediately in the active tab, then replay them against the latest
  // saved team in the database transaction.
  const updateTeam = useCallback((update: TeamUpdate) => {
    pending.current.push(update);
    showTeam(update(view.current));
    void commit();
  }, [commit, showTeam]);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const result = await accessAllyTeamRecord();
        if (!active || pending.current.length) return;
        const record = result?.record;
        if (adoptSharedTeam(record?.value ?? readAllyTeamValue(), record?.revision ?? 0, result?.generation ?? 0)) {
          showTeam(saved.current.team);
        }
      } catch {
        // The already loaded team remains editable if a refresh fails.
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === ALLY_TEAM_STORAGE_KEY && event.storageArea === localStorage) void refresh();
    };
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(ALLY_TEAM_STORAGE_KEY) : null;
    channel?.addEventListener('message', refresh);
    notifications.current = channel;
    window.addEventListener('storage', onStorage);
    void refresh();
    return () => {
      active = false;
      channel?.close();
      notifications.current = null;
      window.removeEventListener('storage', onStorage);
    };
  }, [adoptSharedTeam, showTeam]);

  return { myTeam, initialAlly, allyEdits, updateTeam, saveError, retrySave: commit };
}
