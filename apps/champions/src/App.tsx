import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TeamPanel } from './components/TeamPanel';
import { EnemyPanel } from './components/EnemyPanel';
import { CapturePanel, type CapturePanelHandle, type CaptureSource } from './components/CapturePanel';
import { SpeedAxis } from './components/SpeedAxis';
import { emptySlot, type PokemonSet } from './types';
import { SAMPLE_MY_TEAM_KEYS, findSpecies, loadGeneratedSpeciesData, megaShortLabel, speciesToSet } from './lib/species';
import { calcStat, speedFromInvestment } from './lib/speedCalc';
import { hydrateAllyTeam, serializeAllyTeam } from './lib/allyTeamStorage';
import { useSharedAllyTeam } from './lib/useSharedAllyTeam';
import { loadBattleSession, refreshBattleTeam, saveBattleSession, type BattlePreview } from './lib/battleSession';
import { lineupsDiffer, positionsAgree, previousTeamOrder, retainAlignedLineup } from './lib/battleLineup';
import {
  recognizeEnemyTeamFromCanvas,
  CONFIDENCE_THRESHOLD,
  loadFineTune,
  saveFineTune,
  loadDebugOverlay,
  saveDebugOverlay,
  ROI_FINE_TUNE_MAX,
  ENEMY_PANEL_DEFAULT,
  type RoiFineTune,
} from './lib/recognize';
import { fetchTopMoves, fetchTopItems, loadMovesData, top4ForCard, top6ForCard, MOVES_SOURCE_LABEL } from './lib/movesCache';
import { APP_NAME, SHOWDOWN_TEAMBUILDER_URL, formatAppVersion } from './version';
import {
  AUTO_RECOGNIZE_KEY,
  SAVE_RECOGNIZE_FRAMES_KEY,
  loadBoolPref,
  saveBoolPref,
} from './lib/prefs';

const TEAM_PANEL_STORAGE_KEY = 'pkmn-ally-panel-open';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

function loadTeamPanelOpen(): boolean {
  try {
    return localStorage.getItem(TEAM_PANEL_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveTeamPanelOpen(open: boolean): void {
  try {
    localStorage.setItem(TEAM_PANEL_STORAGE_KEY, open ? '1' : '0');
  } catch {
    /* ignore quota / private mode */
  }
}

function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        fill="currentColor"
        d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.03 7.03 0 0 0-1.63-.94l-.36-2.54A.5.5 0 0 0 13.9 2h-3.8a.5.5 0 0 0-.49.42l-.36 2.54c-.59.24-1.13.55-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.81 8.48a.5.5 0 0 0 .12.64l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94L2.93 14.16a.5.5 0 0 0-.12.64l1.92 3.32c.14.24.43.34.69.22l2.39-.96c.5.39 1.04.7 1.63.94l.36 2.54c.05.24.25.42.49.42h3.8c.24 0 .44-.18.49-.42l.36-2.54c.59-.24 1.13-.55 1.63-.94l2.39.96c.26.12.55.02.69-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7z"
      />
    </svg>
  );
}

function TeamPanelIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        fill="currentColor"
        d="M4 5a1 1 0 0 1 1-1h6v16H5a1 1 0 0 1-1-1V5zm10-1h5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-5V4zM6.5 7h3v1.5h-3V7zm0 3h3V11.5h-3V10z"
      />
    </svg>
  );
}

async function enrichDemoTeam(team: PokemonSet[]): Promise<PokemonSet[]> {
  return Promise.all(team.map(async (pokemon): Promise<PokemonSet> => {
    if (!pokemon.speciesKey) return pokemon;
    const [moves, items] = await Promise.all([
      fetchTopMoves(pokemon.speciesKey),
      fetchTopItems(pokemon.speciesKey, 8),
    ]);
    return { ...pokemon, moves: top4ForCard(moves), movesSource: 'usage', items };
  }));
}

function hasConfiguredMoves(pokemon: PokemonSet): boolean {
  if (pokemon.movesSource) return pokemon.movesSource === 'team';
  // Legacy ally saves did not distinguish imported moves from CBD suggestions.
  return pokemon.moves.some(({ name }) => name && name !== '—' && name !== '未載入') &&
    pokemon.moves.every(({ usage }) => usage == null || usage === '');
}

function buildEmptyEnemy(): PokemonSet[] {
  return Array.from({ length: 6 }, (_, i) => emptySlot(i, 'enemy'));
}

function clampTune(v: number): number {
  return Math.min(ROI_FINE_TUNE_MAX, Math.max(-ROI_FINE_TUNE_MAX, v));
}

/** Sync form switch so controlled <select> commits on the first change event. */
function applyFormSync(prev: PokemonSet, formKey: string): PokemonSet | null {
  const form = prev.forms?.find((f) => f.formKey === formKey);
  if (!form) return null;
  const nextSpeed = speedFromInvestment(form.baseStats.spe, prev);
  const patched: PokemonSet = {
    ...prev,
    formKey: form.formKey,
    formLabel: form.label,
    formUncertain: false,
    types: [...form.types],
    baseStats: { ...form.baseStats },
    speed: nextSpeed,
  };
  const sp = findSpecies(form.showdownId) || findSpecies(formKey);
  // Different allowlist record (gender / regional sibling) → swap species identity.
  // Same showdownId (Base → Mega on Garchomp) → keep this record and only patch form fields.
  if (sp && sp.key !== prev.speciesKey) {
    return speciesToSet(sp, prev.id, {
      thumbnailDataUrl: prev.thumbnailDataUrl,
      confidence: prev.confidence ?? 1,
      identified: true,
      item: prev.item,
      items: prev.items,
      ability: undefined,
      moves: prev.moves,
      evs: prev.evs,
      evsArePts: prev.evsArePts,
      nature: prev.nature,
      speed: nextSpeed,
      formKey: form.formKey,
      formLabel: form.label,
      types: [...form.types],
      baseStats: { ...form.baseStats },
    });
  }
  return patched;
}

/** Resolve CBD showdown id for a formKey without reading React state. */
function resolveFormMoveIds(formKey: string): { primaryId: string; fallbackId?: string; label: string } | null {
  const sp = findSpecies(formKey);
  if (!sp) return null;
  const form = sp.forms?.find((option) => option.formKey === formKey);
  const primaryId = form?.showdownId || sp.key;
  // An independently listed sibling has its own usage record. Only a nested
  // form that belongs to this same record can fall back to that record.
  const fallbackId = primaryId !== sp.key && findSpecies(primaryId)?.key === sp.key ? sp.key : undefined;
  return { primaryId, fallbackId, label: form?.label || sp.formLabel || sp.nameZh };
}

async function fetchMovesForForm(formKey: string, moveCount: 4 | 6) {
  const ids = resolveFormMoveIds(formKey);
  if (!ids) {
    return {
      moves: moveCount === 4 ? top4ForCard([]) : top6ForCard([]),
      items: [] as Awaited<ReturnType<typeof fetchTopItems>>,
    };
  }
  let movesRaw = await fetchTopMoves(ids.primaryId);
  let items = await fetchTopItems(ids.primaryId, 8);
  if (!movesRaw.length && ids.fallbackId && ids.fallbackId !== ids.primaryId) {
    movesRaw = await fetchTopMoves(ids.fallbackId);
  }
  if (!items.length && ids.fallbackId && ids.fallbackId !== ids.primaryId) {
    items = await fetchTopItems(ids.fallbackId, 8);
  }
  return {
    moves: moveCount === 4 ? top4ForCard(movesRaw) : top6ForCard(movesRaw),
    items,
  };
}

function buildSyncDemoTeam(): PokemonSet[] {
  return SAMPLE_MY_TEAM_KEYS.map((key, i) => {
    const sp = findSpecies(key);
    if (!sp) return emptySlot(i, 'my');
    return speciesToSet(sp, `my-${i}`, {
      speed: calcStat(sp.baseStats.spe, 31, 0, 50, 1),
      item: ['勿花果', '突擊背心', '氣勢披帶', '講究眼鏡', '生命寶珠', '岩石盔甲'][i],
      ability: ['不服輸', '猛火', '威嚇', '毒手', '青草製造者', '威嚇'][i],
    });
  });
}

export default function App({ startupRoster }: { startupRoster: Promise<boolean> }) {
  const { initialAlly, myTeam, allyEdits, updateTeam, saveError, retrySave } = useSharedAllyTeam(buildSyncDemoTeam);
  const [rosterState, setRosterState] = useState<'loading' | 'ready' | 'offline'>('loading');
  const [retryingRoster, setRetryingRoster] = useState(false);
  const [demoForUsage, setDemoForUsage] = useState<PokemonSet[] | null>(null);
  const [initialBattle] = useState(loadBattleSession);
  const [enemyTeam, setEnemyTeam] = useState<PokemonSet[]>(() => initialBattle?.team ?? buildEmptyEnemy());
  const [status, setStatus] = useState(initialBattle ? '已復原此分頁的對戰資料。' : '');
  const [recognizedSlots, setRecognizedSlots] = useState(initialBattle?.recognizedSlots ?? null);
  const [livePreview, setLivePreview] = useState<BattlePreview | null>(initialBattle?.livePreview ?? null);
  const lastLivePreview = useRef(livePreview);
  const previewWasInterrupted = useRef(livePreview !== null);
  const videoDeviceKeyRef = useRef<string | undefined>(undefined);
  const replaceLivePreview = useCallback((preview: BattlePreview | null) => {
    lastLivePreview.current = preview;
    previewWasInterrupted.current = false;
    setLivePreview(preview);
  }, []);
  const requestId = useRef(0);
  const recognitionRequest = useRef<{ controller: AbortController; source: CaptureSource } | null>(null);
  const invalidateRecognition = useCallback(() => {
    const id = ++requestId.current;
    recognitionRequest.current?.controller.abort();
    recognitionRequest.current = null;
    return id;
  }, []);
  const enemyEdits = useRef<number[]>([]);
  const noteEnemyEdit = useCallback((index: number) => {
    const revision = (enemyEdits.current[index] ?? 0) + 1;
    enemyEdits.current[index] = revision;
    return revision;
  }, []);
  const [scarfSlot, setScarfSlot] = useState<number | null>(initialBattle?.scarfSlot ?? null);
  const [allyTailwind, setAllyTailwind] = useState(initialBattle?.allyTailwind ?? false);
  const [enemyTailwind, setEnemyTailwind] = useState(initialBattle?.enemyTailwind ?? false);
  const [trickRoom, setTrickRoom] = useState(initialBattle?.trickRoom ?? false);
  const [round, setRound] = useState(0);
  const nextRound = useCallback(() => {
    invalidateRecognition();
    replaceLivePreview(null);
    setRecognizedSlots(null);
    enemyEdits.current = [];
    setScarfSlot(null);
    setAllyTailwind(false);
    setEnemyTailwind(false);
    setTrickRoom(false);
    setRound(n => n + 1);
    setEnemyTeam(buildEmptyEnemy());
    setSelectedAllyIndex(null);
    setPinnedEnemy(null);
    setHoveredEnemy(null);
    setBusy(false);
    setStatus('');
  }, [invalidateRecognition, replaceLivePreview]);
  const onCaptureSourceChange = useCallback((videoDeviceKey?: string) => {
    videoDeviceKeyRef.current = videoDeviceKey;
    if (!videoDeviceKey || videoDeviceKey !== lastLivePreview.current?.deviceKey) replaceLivePreview(null);
    invalidateRecognition();
    setBusy(false);
    setStatus('來源已切換，請在選隊畫面辨認。');
  }, [invalidateRecognition, replaceLivePreview]);
  const cancelVideoRecognition = useCallback((message: string) => {
    if (recognitionRequest.current?.source !== 'video') return;
    invalidateRecognition();
    setBusy(false);
    setStatus(message);
  }, [invalidateRecognition]);
  const onLivePreviewEnded = useCallback((cancelScan: boolean) => {
    replaceLivePreview(null);
    if (cancelScan) cancelVideoRecognition('已離開選隊畫面，已保留目前隊伍。');
  }, [cancelVideoRecognition, replaceLivePreview]);
  const onLivePreviewObscured = useCallback(() => {
    if (lastLivePreview.current) previewWasInterrupted.current = true;
  }, []);
  const onVideoUnavailable = useCallback(() => {
    onLivePreviewObscured();
    cancelVideoRecognition('擷取畫面已中斷，已保留目前隊伍。');
  }, [cancelVideoRecognition, onLivePreviewObscured]);
  const [busy, setBusy] = useState(false);
  const [fineTune, setFineTune] = useState<RoiFineTune>(() => loadFineTune());
  const [debugOverlay, setDebugOverlay] = useState(() => loadDebugOverlay());
  /** 速度軸對照用：目前選中的我方隊員 index */
  const [hoveredEnemy, setHoveredEnemy] = useState<number | null>(null);
  const [pinnedEnemy, setPinnedEnemy] = useState<number | null>(null);
  const enemyFocus = {
    scarfSlot,
    toggleScarf: (slot: number) => setScarfSlot(prev => prev === slot ? null : slot),
    active: hoveredEnemy ?? pinnedEnemy,
    pinned: pinnedEnemy,
    hover: setHoveredEnemy,
    pin: (index: number) => setPinnedEnemy(previous => previous === index ? null : index),
  };
  const [selectedAllyIndex, setSelectedAllyIndex] = useState<number | null>(initialBattle?.selectedAllyIndex ?? null);
  const [teamOpen, setTeamOpen] = useState(() => loadTeamPanelOpen());
  const [autoRecognize, setAutoRecognize] = useState(() => loadBoolPref(AUTO_RECOGNIZE_KEY, true));
  const [saveRecognizeFrames, setSaveRecognizeFrames] = useState(() =>
    loadBoolPref(SAVE_RECOGNIZE_FRAMES_KEY, false),
  );
  const captureRef = useRef<CapturePanelHandle>(null);
  const appVersion = formatAppVersion();

  useEffect(() => {
    document.title = `${APP_NAME} ${appVersion} · Doubles`;
  }, [appVersion]);

  useEffect(() => () => { invalidateRecognition(); }, [invalidateRecognition]);

  const applyLoadedRoster = useCallback(() => {
    const demo = initialAlly.restored ? null : buildSyncDemoTeam();
    updateTeam((prev) => {
      const updated = hydrateAllyTeam(serializeAllyTeam(prev));
      return prev.map((pokemon, slot) => {
        if (demo && pokemon === initialAlly.team[slot]) return demo[slot];
        return updated?.[slot] ?? pokemon;
      });
    });
    setEnemyTeam(refreshBattleTeam);
    setDemoForUsage(demo);
    setRosterState('ready');
  }, [initialAlly, updateTeam]);

  useEffect(() => {
    let cancelled = false;
    void startupRoster.then((ready) => {
      if (cancelled) return;
      if (ready) applyLoadedRoster();
      else setRosterState('offline');
    }).catch(() => {
      if (!cancelled) setRosterState('offline');
    });
    return () => { cancelled = true; };
  }, [applyLoadedRoster, startupRoster]);

  // Enrich the demo in the background. Do not replace edits made during loading.
  useEffect(() => {
    if (!demoForUsage) return;
    let cancelled = false;
    void (async () => {
      const enriched = await enrichDemoTeam(demoForUsage);
      if (!cancelled) {
        updateTeam((prev) => prev.map((pokemon, slot) =>
          pokemon === demoForUsage[slot] ? enriched[slot] : pokemon,
        ));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [demoForUsage, updateTeam]);

  useEffect(() => {
    if (rosterState === 'offline') updateTeam((team) => team);
  }, [rosterState, updateTeam]);

  useEffect(() => {
    saveBattleSession(enemyTeam, { scarfSlot, selectedAllyIndex, allyTailwind, enemyTailwind, trickRoom }, {
      livePreview,
      recognizedSlots,
    });
  }, [enemyTeam, scarfSlot, selectedAllyIndex, allyTailwind, enemyTailwind, trickRoom, livePreview, recognizedSlots]);

  async function retryRoster() {
    if (retryingRoster) return;
    setRetryingRoster(true);
    try {
      const [count] = await Promise.all([loadGeneratedSpeciesData(), loadMovesData()]);
      if (!count) return;
      applyLoadedRoster();
    } catch {
      setRosterState('offline');
    } finally {
      setRetryingRoster(false);
    }
  }

  const panelPreview = useMemo(() => {
    const l = ENEMY_PANEL_DEFAULT.left + fineTune.dLeft;
    const t = ENEMY_PANEL_DEFAULT.top + fineTune.dTop;
    const r = ENEMY_PANEL_DEFAULT.right + fineTune.dRight;
    const b = ENEMY_PANEL_DEFAULT.bottom + fineTune.dBottom;
    return `(${l.toFixed(3)},${t.toFixed(3)})–(${r.toFixed(3)},${b.toFixed(3)})`;
  }, [fineTune]);

  const onSpeedChange = useCallback((index: number, speed: number) => {
    const selected = myTeam[index];
    if (!selected) return;
    const form = selected.formKey ?? selected.speciesKey;
    updateTeam((prev) => {
      const current = prev[index];
      if (current?.speciesKey !== selected.speciesKey || (current?.formKey ?? current?.speciesKey) !== form) return prev;
      return prev.map((pokemon, slot) => slot === index ? { ...pokemon, speed, speedCleared: speed === 0 } : pokemon);
    });
  }, [myTeam, updateTeam]);

  const onSelectAlly = useCallback((index: number) => {
    setSelectedAllyIndex((prev) => (prev === index ? null : index));
  }, []);

  const onMyTeamChange = useCallback((team: PokemonSet[]) => {
    allyEdits.current = [];
    updateTeam(() => team);
    setSelectedAllyIndex((prev) =>
      prev != null && prev >= 0 && prev < team.length ? prev : null,
    );
  }, [allyEdits, updateTeam]);

  const onAllyFormChange = useCallback((index: number, formKey: string) => {
    const edit = Symbol();
    allyEdits.current[index] = edit;
    updateTeam((prev) => {
      const cur = prev[index];
      if (!cur) return prev;
      const next = applyFormSync(cur, formKey);
      if (!next) return prev;
      const sameSpecies = next.speciesKey === cur.speciesKey;
      const keepMoves = sameSpecies && hasConfiguredMoves(cur);
      return prev.map((pokemon, slot) => slot === index ? {
        ...next,
        item: sameSpecies ? cur.item : undefined,
        items: [],
        moves: keepMoves ? cur.moves : top4ForCard([]),
        movesSource: keepMoves ? 'team' : 'usage',
      } : pokemon);
    });
    const meta = resolveFormMoveIds(formKey);
    const label = meta?.label || formKey;
    setStatus(`已切換形態：${label}（種族值／屬性已更新）`);
    void (async () => {
      const { moves, items } = await fetchMovesForForm(formKey, 4);
      if (allyEdits.current[index] !== edit) return;
      updateTeam((prev) => {
        if (allyEdits.current[index] !== edit) return prev;
        return prev.map((pokemon, slot) => slot === index && pokemon.formKey === formKey ? {
          ...pokemon,
          moves: pokemon.movesSource === 'team' ? pokemon.moves : moves,
          items,
        } : pokemon);
      });
    })();
  }, [allyEdits, updateTeam]);

  const onEnemyFormChange = useCallback((index: number, formKey: string) => {
    const revision = noteEnemyEdit(index);
    setScarfSlot(prev => prev === index ? null : prev);
    setEnemyTeam((prev) => {
      const cur = prev[index];
      if (!cur) return prev;
      const next = applyFormSync(cur, formKey);
      if (!next) return prev;
      return prev.map((p, i) => (i === index ? next : p));
    });
    const meta = resolveFormMoveIds(formKey);
    setStatus(`敵方形態：${meta?.label || formKey}`);
    void (async () => {
      const id = requestId.current;
      const { moves, items } = await fetchMovesForForm(formKey, 6);
      if (id !== requestId.current || revision !== enemyEdits.current[index]) return;
      setEnemyTeam((prev) =>
        prev.map((p, i) => (i === index && p.formKey === formKey ? { ...p, moves, items } : p)),
      );
    })();
  }, [noteEnemyEdit]);

  const onAllySpeciesChange = useCallback((index: number, speciesKey: string) => {
    if (!speciesKey) return;
    const sp = findSpecies(speciesKey);
    if (!sp) return;
    const edit = Symbol();
    allyEdits.current[index] = edit;
    updateTeam((prev) =>
      prev.map((p, i) =>
        i === index
          ? speciesToSet(sp, p.id, {
              speed: calcStat(sp.baseStats.spe, 31, 0, 50, 1),
              moves: top4ForCard([]),
              movesSource: 'usage',
              thumbnailDataUrl: p.thumbnailDataUrl,
            })
          : p,
      ),
    );
    setStatus(`已選擇種族：${sp.nameZh}`);
    void (async () => {
      const moves = top4ForCard(await fetchTopMoves(sp.key));
      const items = await fetchTopItems(sp.key, 8);
      if (allyEdits.current[index] !== edit) return;
      updateTeam((prev) => {
        if (allyEdits.current[index] !== edit) return prev;
        return prev.map((p, i) => (i === index && p.speciesKey === sp.key ? { ...p, moves, items } : p));
      });
    })();
  }, [allyEdits, updateTeam]);

  const onSpeciesOverride = useCallback((index: number, speciesKey: string) => {
    if (!speciesKey) {
      noteEnemyEdit(index);
      setScarfSlot(prev => prev === index ? null : prev);
      setEnemyTeam((prev) =>
        prev.map((p, i) => (i === index ? { ...emptySlot(index, 'enemy'), thumbnailDataUrl: p.thumbnailDataUrl } : p)),
      );
      setStatus(`欄位 ${index + 1} 已重設為未識別`);
      return;
    }
    const sp = findSpecies(speciesKey);
    if (!sp) return;
    const revision = noteEnemyEdit(index);
    setScarfSlot(prev => prev === index ? null : prev);
    // Apply species + stats + types immediately so override works even when
    // template match failed / moves fetch is slow (controlled select must update on first change).
    setEnemyTeam((prev) =>
      prev.map((p, i) =>
        i === index
          ? speciesToSet(sp, `enemy-${index}`, {
              speed: calcStat(sp.baseStats.spe, 31, 0, 50, 1),
              moves: top6ForCard([]),
              confidence: 1,
              item: undefined,
              items: [],
              ability: undefined,
              thumbnailDataUrl: p.thumbnailDataUrl,
            })
          : p,
      ),
    );
    setStatus(`已手動覆寫：${sp.nameZh}（弱點／速度軸已更新）`);
    void (async () => {
      const id = requestId.current;
      const moves = top6ForCard(await fetchTopMoves(sp.key));
      const items = await fetchTopItems(sp.key, 8);
      if (id !== requestId.current || revision !== enemyEdits.current[index]) return;
      setEnemyTeam((prev) =>
        prev.map((p, i) => (i === index && p.speciesKey === sp.key ? { ...p, moves, items } : p)),
      );
    })();
  }, [noteEnemyEdit]);

  const updateTune = useCallback((patch: Partial<RoiFineTune>) => {
    setFineTune((prev) => {
      const next: RoiFineTune = {
        dLeft: clampTune(patch.dLeft ?? prev.dLeft),
        dTop: clampTune(patch.dTop ?? prev.dTop),
        dRight: clampTune(patch.dRight ?? prev.dRight),
        dBottom: clampTune(patch.dBottom ?? prev.dBottom),
      };
      saveFineTune(next);
      return next;
    });
  }, []);

  const resetTune = useCallback(() => {
    const next = { dLeft: 0, dTop: 0, dRight: 0, dBottom: 0 };
    saveFineTune(next);
    setFineTune(next);
  }, []);

  const toggleDebug = useCallback(() => {
    setDebugOverlay((prev) => {
      const next = !prev;
      saveDebugOverlay(next);
      return next;
    });
  }, []);

  const toggleTeamPanel = useCallback(() => {
    setTeamOpen((prev) => {
      const next = !prev;
      saveTeamPanelOpen(next);
      return next;
    });
  }, []);

  const toggleAutoRecognize = useCallback(() => {
    setAutoRecognize((prev) => {
      const next = !prev;
      saveBoolPref(AUTO_RECOGNIZE_KEY, next);
      return next;
    });
  }, []);

  const toggleSaveRecognizeFrames = useCallback(() => {
    setSaveRecognizeFrames((prev) => {
      const next = !prev;
      saveBoolPref(SAVE_RECOGNIZE_FRAMES_KEY, next);
      return next;
    });
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
      if (isTypingTarget(e.target)) return;
      if (e.key >= '1' && e.key <= '6') {
        e.preventDefault();
        onSelectAlly(Number(e.key) - 1);
        return;
      }
      if (e.key === ' ' || e.code === 'Space') {
        if (e.target instanceof HTMLElement && e.target.closest('button, [role="button"], summary, a')) {
          return;
        }
        e.preventDefault();
        captureRef.current?.recognizeNow();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onSelectAlly]);

  const onRecognize = useCallback(
    async (canvas: HTMLCanvasElement, source: CaptureSource, fresh = false) => {
      const id = invalidateRecognition();
      const request = new AbortController();
      recognitionRequest.current = { controller: request, source };
      const editsAtStart = enemyEdits.current.slice();
      setBusy(true);
      setStatus('辨認中… 擷取單幀並裁切右側 6 縮圖');
      try {
        const results = await recognizeEnemyTeamFromCanvas(canvas, fineTune, request.signal);
        if (id !== requestId.current) return;
        if (results[0]?.rejectReason === 'not-team-preview') {
          setStatus('未找到敵方選隊畫面，已保留目前隊伍。');
          return;
        }
        if (results[0]?.rejectReason === 'no-templates') {
          setStatus('辨認素材載入失敗，請重掃。若仍失敗，請重新整理。');
          return;
        }
        const report = (message: string) => setStatus(results[0]?.typeIconsIncomplete
          ? `屬性圖示未齊，請重掃 · ${message}` : message);
        const species = Array.from({ length: 6 }, (_, index) => {
          const result = results[index];
          const key = result?.speciesId ?? result?.species;
          return key && result.confidence >= CONFIDENCE_THRESHOLD ? findSpecies(key) : undefined;
        });
        if (!species.some(Boolean)) {
          report('未能辨認敵方寶可夢，已保留目前隊伍。');
          return;
        }
        const slots = species.map((record) => record?.key ?? null);
        const liveSlots = source === 'video' ? slots : null;
        const previousPreview = lastLivePreview.current;
        const resumed = fresh && liveSlots && previousPreview && previewWasInterrupted.current && !liveSlots.some((key, slot) =>
          key && previousPreview.slots[slot] && key !== previousPreview.slots[slot],
        ) ? previousPreview.slots : null;
        const canFill = (slot: number) => resumed?.[slot] === null && slots[slot] !== null &&
          !enemyTeam[slot].identified && enemyEdits.current[slot] === editsAtStart[slot];
        // A complete displayed team may contain earlier matches or manual edits.
        // Only count species found in this frame, independently of the cards we keep.
        const reportResume = (filled: number) => {
          const hits = slots.filter(Boolean).length;
          const added = filled ? ` · 補回 ${filled} 格` : '';
          report(`復訊辨認 ${hits}/${slots.length}${added} · 保留對戰`);
        };
        if (resumed && (!positionsAgree(resumed, slots) || !slots.some((_, slot) => canFill(slot)))) {
          previewWasInterrupted.current = false;
          reportResume(0);
          return;
        }
        const next = await Promise.all(species.map(async (sp, i): Promise<PokemonSet> => {
          const result = results[i];
          const confidence = result?.confidence ?? 0;
          if (!sp || (resumed && !canFill(i))) {
            return {
              ...emptySlot(i, 'enemy'),
              confidence,
              thumbnailDataUrl: result?.thumbnailDataUrl,
            };
          }
          const [movesRaw, items] = await Promise.all([fetchTopMoves(sp.key), fetchTopItems(sp.key, 8)]);
          return speciesToSet(sp, `enemy-${i}`, {
            speed: calcStat(sp.baseStats.spe, 31, 0, 50, 1),
            confidence,
            moves: top6ForCard(movesRaw),
            item: undefined,
            items,
            ability: undefined,
            thumbnailDataUrl: result?.thumbnailDataUrl,
            formUncertain: result?.formUncertain,
          });
        }));
        if (id !== requestId.current) return;
        if (resumed) {
          // Recheck edits after loading usage data. Only patch newly visible slots.
          const fill = next.map((pokemon, slot) => pokemon.identified && canFill(slot));
          const completed = resumed.map((key, slot) => fill[slot] ? slots[slot] : key);
          replaceLivePreview({ slots: completed, deviceKey: videoDeviceKeyRef.current });
          if (!recognizedSlots || completed.filter(Boolean).length >= recognizedSlots.filter(Boolean).length) {
            setRecognizedSlots(completed);
          }
          setEnemyTeam((prev) => prev.map((pokemon, slot) => fill[slot] ? next[slot] : pokemon));
          reportResume(fill.filter(Boolean).length);
          return;
        }
        const newRound = fresh || (recognizedSlots !== null && lineupsDiffer(recognizedSlots, slots));
        const confirmedSlots = !newRound && recognizedSlots ? retainAlignedLineup(recognizedSlots, slots) : slots;
        if (liveSlots) replaceLivePreview({ slots: confirmedSlots, deviceKey: videoDeviceKeyRef.current });
        if (newRound || !recognizedSlots || confirmedSlots.filter(Boolean).length >= recognizedSlots.filter(Boolean).length) {
          setRecognizedSlots(confirmedSlots);
        }
        if (newRound) {
          setRound((previous) => previous + 1);
          setSelectedAllyIndex(null);
          setAllyTailwind(false);
          setEnemyTailwind(false);
          setTrickRoom(false);
        }
        const edited = next.map((_, slot) => enemyEdits.current[slot] !== editsAtStart[slot]);
        const order = !newRound && recognizedSlots ? previousTeamOrder(recognizedSlots, slots) : null;
        const retained = confirmedSlots.map((key, slot) => {
          const previous = enemyTeam[slot];
          // The strongest previous scan can predate a weaker result with a different order.
          return !edited[slot] && key !== null && slots[slot] === null && previous.identified &&
            (previous.speciesKey === key || previous.confidence === 1);
        });
        setEnemyTeam((prev) => next.map((result, slot) => {
          if (retained[slot]) return prev[slot];
          // A preview shows the base sprite even when the user is comparing its Mega.
          const from = order?.[slot];
          if (from !== undefined && !edited[from] && !edited[slot]) {
            const prior = prev[from];
            if (prior.speciesKey === result.speciesKey && megaShortLabel(prior.formKey ?? '')) {
              return { ...prior, id: result.id, thumbnailDataUrl: result.thumbnailDataUrl, confidence: result.confidence };
            }
          }
          if (!edited[slot]) return result;
          return { ...prev[slot], thumbnailDataUrl: result.thumbnailDataUrl ?? prev[slot].thumbnailDataUrl };
        }));
        setScarfSlot((slot) => {
          if (slot === null) return null;
          if (edited[slot] || retained[slot]) return slot;
          const target = order ? order.indexOf(slot) : slot;
          if (edited[target]) return null;
          const previous = enemyTeam[slot];
          const result = next[target];
          return !newRound && result.identified && previous.speciesKey === result.speciesKey &&
            (previous.formKey ?? previous.speciesKey) === (result.formKey ?? result.speciesKey) ? target : null;
        });
        setPinnedEnemy(null);
        setHoveredEnemy(null);
        const hit = next.filter((pokemon, slot) => !edited[slot] && pokemon.identified).length;
        const manual = edited.filter(Boolean).length;
        const reused = retained.filter(Boolean).length;
        const recognition = `辨認 ${hit}/${next.length}`;
        const preserved = manual ? ` · 保留 ${manual} 個手動欄位` : '';
        const carried = reused ? ` · 沿用 ${reused} 格` : '';
        report(`${recognition}${preserved}${carried}${newRound && !fresh ? ' · 新一局' : ''}`);
      } catch {
        if (id === requestId.current) setStatus('辨認失敗');
      } finally {
        if (id === requestId.current) {
          recognitionRequest.current = null;
          setBusy(false);
        }
      }
    },
    [enemyTeam, recognizedSlots, fineTune, invalidateRecognition, replaceLivePreview],
  );

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-header__left">
          <button
            type="button"
            className={`btn btn--ghost team-dock-toggle ${teamOpen ? 'is-active' : ''}`}
            aria-expanded={teamOpen}
            aria-controls={teamOpen ? 'ally-team-panel' : undefined}
            onClick={toggleTeamPanel}
          >
            <TeamPanelIcon />
            我方隊伍
          </button>
          <div className="app-header__brand">
            <strong>{APP_NAME}</strong>
          </div>
        </div>
        {rosterState !== 'ready' && (
          <div className={`data-notice${rosterState === 'loading' || retryingRoster ? ' muted' : ''}`}>
            <span role="status">{rosterState === 'loading' ? '正在載入對戰資料…' :
              retryingRoster ? '正在重試載入寶可夢資料…' : '寶可夢資料未載入，合法名單暫不可用。'}</span>
            {rosterState === 'offline' && (
              <button type="button" className="btn btn--ghost" disabled={retryingRoster} onClick={() => void retryRoster()}>
                重試寶可夢資料
              </button>
            )}
          </div>
        )}
        <nav className="app-header__nav">
          <a
            className="app-header__link"
            href={SHOWDOWN_TEAMBUILDER_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Showdown 組隊
          </a>
          <details className="settings">
            <summary className="settings__summary icon-btn" aria-label="設置" title="設置">
              <GearIcon />
            </summary>
            <div className="settings__body">
              <p className="settings__title">ROI 微調（±2%）</p>
              <p className="muted settings__hint">預設 {panelPreview} · 相對 16:9 內容區</p>
              {(
                [
                  ['dLeft', '左'],
                  ['dTop', '上'],
                  ['dRight', '右'],
                  ['dBottom', '下'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="settings__row">
                  <span>{label}</span>
                  <input
                    type="range"
                    min={-ROI_FINE_TUNE_MAX}
                    max={ROI_FINE_TUNE_MAX}
                    step={0.001}
                    value={fineTune[key]}
                    onChange={(e) => updateTune({ [key]: Number(e.target.value) })}
                  />
                  <span className="settings__val">{(fineTune[key] * 100).toFixed(1)}%</span>
                </label>
              ))}
              <div className="settings__actions">
                <button type="button" className="btn btn--ghost" onClick={resetTune}>
                  重設 ROI
                </button>
                <label className="settings__check">
                  <input type="checkbox" checked={debugOverlay} onChange={toggleDebug} />
                  ROI 除錯疊加（綠面板／黃縮圖）
                </label>
                <label className="settings__check">
                  <input type="checkbox" checked={autoRecognize} onChange={toggleAutoRecognize} />
                  自動辨認（選隊畫面錨點，非逐幀 OCR）
                </label>
                <label className="settings__check">
                  <input
                    type="checkbox"
                    checked={saveRecognizeFrames}
                    onChange={toggleSaveRecognizeFrames}
                  />
                  辨認時儲存遊戲畫面（除錯，預設關）
                </label>
              </div>
              <hr />
              <p className="settings__title">擷取卡（GC551）</p>
              <p className="muted settings__hint">
                鏡頭約束：1920×1080 @ 60（理想），有支援時優先 MJPEG。實機有畫面即視為已連接；盒上
                Signal Out of Range 多為 passthrough／EDID，唔影響擷取同辨認。
              </p>
              <p className="muted settings__hint">
                PC 已係 1080p60 仍見 Out of Range → 查 passthrough
                螢幕支援、GC551 EDID／遊戲機輸出、改用擷取預覽唔睇盒上 OSD。
              </p>
              <p className="muted settings__hint">
                系統混音／Discord 要喺 OS 選 GC551 做輸入；app 監聽只係本機預覽。
              </p>
              <p>快捷鍵：1–6 選我方欄位 · Space 辨認敵方隊伍</p>
              <p>鏡頭：優先 GC551／AVerMedia，其次 OBS</p>
              <p>Spe 於我方卡片手填</p>
              <p>使用率來源：{MOVES_SOURCE_LABEL}（無資料→未載入）</p>
              <p>模板：僅 Team Preview 小縮圖</p>
            </div>
          </details>
        </nav>
      </header>

      {teamOpen ? (
        <TeamPanel
          team={myTeam}
          saveError={saveError}
          onRetrySave={retrySave}
          rosterLoading={rosterState === 'loading'}
          onTeamChange={onMyTeamChange}
          onSpeedChange={onSpeedChange}
          onFormChange={onAllyFormChange}
          onSpeciesChange={onAllySpeciesChange}
          selectedIndex={selectedAllyIndex}
          onSelectAlly={onSelectAlly}
          onClose={toggleTeamPanel}
        />
      ) : null}

      <main className={`layout ${teamOpen ? 'layout--team-open' : ''}`}>
        <div className="layout__center">
          <CapturePanel
            ref={captureRef}
            busy={busy}
            rosterLoading={rosterState === 'loading'}
            onRecognize={onRecognize}
            onSourceChange={onCaptureSourceChange}
            onVideoUnavailable={onVideoUnavailable}
            onLivePreviewEnded={onLivePreviewEnded}
            onLivePreviewObscured={onLivePreviewObscured}
            statusText={status}
            fineTune={fineTune}
            debugOverlay={debugOverlay}
            enemyTeam={enemyTeam}
            enemyFocus={enemyFocus}
            autoRecognize={autoRecognize}
            saveRecognizeFrames={saveRecognizeFrames}
          />
          <SpeedAxis key={round}
            enemyFocus={enemyFocus}
            myTeam={myTeam}
            enemyTeam={enemyTeam}
            selectedAllyIndex={selectedAllyIndex}
            onSelectAlly={onSelectAlly}
            allyTailwind={allyTailwind}
            enemyTailwind={enemyTailwind}
            trickRoom={trickRoom}
            onAllyTailwindChange={setAllyTailwind}
            onEnemyTailwindChange={setEnemyTailwind}
            onTrickRoomChange={setTrickRoom}
          />
        </div>
        <EnemyPanel key={round} onNextRound={nextRound}
          enemyFocus={enemyFocus}
          team={enemyTeam}
          onSpeciesOverride={onSpeciesOverride}
          onFormChange={onEnemyFormChange}
        />
      </main>
    </div>
  );
}
