// A number field with −/+ that saves one quantity field of a row on blur.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type VenueWindow } from '../api';
import { FORECAST_KEYS, useDayRates } from '../queries';
import { NOT_PLACED, windowChoices } from '../row-windows';
import { shiftChoices, standardShift } from '../day-types-view';

export interface EditableRow {
  id: string;
  lineId: string;
  version: number;
  crew?: number;
  units?: number;
  days?: number;
  quantity?: number;
}

export function QtyInput({ row, field, label, step, programId, disabled, compact }: { row: EditableRow; field: 'crew' | 'units' | 'days' | 'quantity'; label: string; step: number; programId: string; disabled: boolean; compact?: boolean }) {
  const qc = useQueryClient();
  const saved = row[field] ?? 0;
  const [draft, setDraft] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (value: number) => api(`/programs/${programId}/lines/${row.lineId}/rows/${row.id}`, { method: 'PATCH', body: { [field]: value, version: row.version } }),
    onSettled: async () => {
      await Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
      setDraft(null);
    },
  });
  const commit = (raw: string) => {
    const v = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(v) || v < 0 || v === saved) return setDraft(null);
    save.mutate(v);
  };
  const bump = (d: number) => {
    const v = Math.max(0, (draft === null ? saved : Number(draft)) + d);
    setDraft(String(v));
    save.mutate(v);
  };
  const id = `${row.id}-${field}`;
  return (
    <span className={`stepper${compact ? ' compact' : ''}${save.isError ? ' bad' : ''}`} title={save.error instanceof Error ? save.error.message : undefined}>
      {!disabled && !compact && (
        <button type="button" aria-label={`Fewer ${label}`} onClick={() => bump(-step)} disabled={save.isPending || saved <= 0}>
          −
        </button>
      )}
      <label className="visually-hidden" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        inputMode="decimal"
        value={draft ?? String(saved)}
        disabled={disabled || save.isPending}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') setDraft(null);
        }}
      />
      {!disabled && !compact && (
        <button type="button" aria-label={`More ${label}`} onClick={() => bump(step)} disabled={save.isPending}>
          +
        </button>
      )}
      <span className="hint">{label}</span>
    </span>
  );
}

/** A labor row's shift, from the program's shifts. A row off the standard shift takes the higher of the day's price and the shift's price. Saves on change. */
export function ShiftSelect({ row, programId, disabled }: { row: EditableRow & { shiftId?: string | null }; programId: string; disabled: boolean }) {
  const qc = useQueryClient();
  const dayRates = useDayRates(programId).data?.dayRates;
  const choices = shiftChoices(dayRates, row.shiftId);
  const save = useMutation({
    mutationFn: (shiftId: string) => api(`/programs/${programId}/lines/${row.lineId}/rows/${row.id}`, { method: 'PATCH', body: { shiftId, version: row.version } }),
    onSettled: async () => {
      await Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  return (
    <select
      className={`field shift-select${save.isError ? ' bad' : ''}`}
      aria-label="Shift"
      title={save.error instanceof Error ? save.error.message : 'A row on another shift takes that shift’s price, or the day’s price when that is higher'}
      value={row.shiftId ?? standardShift(dayRates)?.id ?? ''}
      disabled={disabled || save.isPending || !choices.length}
      onChange={(e) => save.mutate(e.target.value)}
    >
      {choices.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  );
}

/**
 * The window a labor row is placed on, from its venue's windows that have a
 * phase. The row takes its phase and its first day from the window. With no
 * window it keeps a phase only and its days are not set. Saves on change.
 */
export function WindowSelect({ row, windows, programId, disabled }: { row: EditableRow & { windowId?: string | null; phase?: string }; windows: readonly VenueWindow[] | undefined; programId: string; disabled: boolean }) {
  const qc = useQueryClient();
  const choices = windowChoices(windows, row.windowId);
  const save = useMutation({
    mutationFn: (windowId: string) => api(`/programs/${programId}/lines/${row.lineId}/rows/${row.id}`, { method: 'PATCH', body: { windowId: windowId || null, version: row.version } }),
    onSettled: async () => {
      await Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  return (
    <select
      className={`field shift-select${save.isError ? ' bad' : ''}`}
      aria-label="Window"
      title={save.error instanceof Error ? save.error.message : choices.length ? 'The row starts on its window’s first day and takes the window’s phase' : 'This venue has no window with a phase yet. Add one on the venue’s page.'}
      value={row.windowId ?? ''}
      disabled={disabled || save.isPending || !choices.length}
      onChange={(e) => save.mutate(e.target.value)}
    >
      <option value="">{row.phase ? `${row.phase} · ${NOT_PLACED.toLowerCase()}` : NOT_PLACED}</option>
      {choices.map((c) => (
        <option key={c.id} value={c.id}>
          {c.text}
        </option>
      ))}
    </select>
  );
}
