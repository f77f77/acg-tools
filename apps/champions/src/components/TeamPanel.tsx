import { useId, useRef, useState } from 'react';
import type { PokemonSet } from '../types';
import { PokemonCard } from './PokemonCard';
import { DEMO_SHOWDOWN_PASTE, parseTeamImport } from '../lib/showdownPaste';
import { legalSpeciesOptions } from '../lib/species';

interface Props {
  team: PokemonSet[];
  saveError: boolean;
  onRetrySave: () => void;
  rosterLoading: boolean;
  onTeamChange: (team: PokemonSet[]) => void;
  onSpeedChange: (index: number, speed: number) => void;
  onFormChange?: (index: number, formKey: string) => void;
  onSpeciesChange?: (index: number, speciesKey: string) => void;
  selectedIndex: number | null;
  onSelectAlly: (index: number) => void;
  onClose?: () => void;
}

export function TeamPanel({
  team,
  saveError,
  onRetrySave,
  rosterLoading,
  onTeamChange,
  onSpeedChange,
  onFormChange,
  onSpeciesChange,
  selectedIndex,
  onSelectAlly,
  onClose,
}: Props) {
  const [paste, setPaste] = useState(DEMO_SHOWDOWN_PASTE);
  const [open, setOpen] = useState(false);
  const [importError, setImportError] = useState('');
  const errorId = useId();
  const pasteRef = useRef<HTMLTextAreaElement>(null);
  const options = legalSpeciesOptions();

  function applyImport() {
    const result = parseTeamImport(paste);
    if ('error' in result) {
      setImportError(result.error);
      pasteRef.current?.focus();
      return;
    }
    onTeamChange(result.team);
    setImportError('');
    setOpen(false);
  }

  function updatePaste(text: string) {
    setPaste(text);
    setImportError('');
  }

  return (
    <section id="ally-team-panel" className="panel panel--team panel--overlay" aria-label="我方隊伍">
      <header className="panel__header">
        <h2>我方隊伍</h2>
        <div className="panel__header-actions">
          <button type="button" className="btn btn--ghost" onClick={() => setOpen((v) => !v)}>
            {open ? '關閉匯入' : 'Showdown / JSON'}
          </button>
          {onClose ? (
            <button type="button" className="icon-btn" onClick={onClose} aria-label="隱藏我方隊伍" title="隱藏">
              ×
            </button>
          ) : null}
        </div>
      </header>
      {saveError && (
        <div className="data-notice">
          <span role="status">未能儲存我方隊伍，修改暫時保留在此分頁。</span>
          <button type="button" className="btn btn--ghost" onClick={onRetrySave}>重試儲存</button>
        </div>
      )}
      {open && (
        <div className="import-box">
          <textarea
            ref={pasteRef}
            value={paste}
            onChange={(e) => updatePaste(e.target.value)}
            rows={8}
            placeholder="貼上 Showdown paste 或 JSON…"
            aria-label="隊伍匯入"
            aria-invalid={Boolean(importError)}
            aria-describedby={importError ? errorId : undefined}
          />
          <div className="import-box__actions">
            <button type="button" className="btn btn--primary" disabled={rosterLoading} onClick={applyImport}>
              匯入隊伍
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => updatePaste(DEMO_SHOWDOWN_PASTE)}>
              載入示範
            </button>
          </div>
          <div id={errorId} role="status">
            {importError && <p className="error-text">{importError}</p>}
          </div>
        </div>
      )}
      <p className="panel__hint panel__hint--inline">點選卡片以對照速度軸</p>
      <div className="panel__cards">
        {team.map((p, i) => (
          <PokemonCard
            key={p.id}
            pokemon={p}
            variant="my"
            selected={selectedIndex === i}
            onSelect={() => onSelectAlly(i)}
            onSpeedChange={(spe) => onSpeedChange(i, spe)}
            speciesOptions={onSpeciesChange ? options : undefined}
            onSpeciesOverride={onSpeciesChange ? (key) => onSpeciesChange(i, key) : undefined}
            onFormChange={onFormChange ? (fk) => onFormChange(i, fk) : undefined}
          />
        ))}
      </div>
    </section>
  );
}
