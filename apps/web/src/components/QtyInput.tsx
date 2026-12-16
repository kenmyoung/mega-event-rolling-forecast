// A number field with −/+ that saves one quantity field of a row on blur, and
// the small pickers a row saves on change: shift, window, phase and item.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type VenueWindow } from '../api';
import { ROW_SHAPE_LABELS, type RowShape } from '@rolling-forecast/domain';
import { listChoices, rowTargets, targetBody } from '../lines-view';
import { FORECAST_KEYS, useCatalog, useDayRates, useMixes, useReference } from '../queries';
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
 * phase. The row shows its window's phase and takes its first day from the
 * window. With no window it can hold a phase of its own and its days are not
 * set. Saves on change.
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

/** The phase of a labor row that is on no window, from the program's Phases list. A row on a window shows its window's phase instead. Saves on change. */
export function PhaseSelect({ row, programId, disabled }: { row: EditableRow & { phaseId?: string | null }; programId: string; disabled: boolean }) {
  const qc = useQueryClient();
  const choices = listChoices(useReference(programId).data, 'phase', row.phaseId);
  const save = useMutation({
    mutationFn: (phaseId: string) => api(`/programs/${programId}/lines/${row.lineId}/rows/${row.id}`, { method: 'PATCH', body: { phaseId: phaseId || null, version: row.version } }),
    onSettled: async () => {
      await Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  return (
    <select
      className={`field shift-select${save.isError ? ' bad' : ''}`}
      aria-label="Phase"
      title={save.error instanceof Error ? save.error.message : 'The row’s phase until it is placed on a window'}
      value={row.phaseId ?? ''}
      disabled={disabled || save.isPending || !choices.length}
      onChange={(e) => save.mutate(e.target.value)}
    >
      <option value="">No phase yet</option>
      {choices.map((c) => (
        <option key={c.id} value={c.id}>
          {c.text}
        </option>
      ))}
    </select>
  );
}

/**
 * Changes what a row is for, to another item with the same pricing model (or,
 * for a row priced per unit, a mix), so the row keeps its shape. Saves on
 * change.
 */
export function ItemSelect({ row, programId, onDone }: { row: EditableRow & { shape: RowShape; itemId: string | null; mixId: string | null; code: string }; programId: string; onDone?: () => void }) {
  const qc = useQueryClient();
  const catalog = useCatalog(programId);
  const mixes = useMixes(programId);
  const targets = rowTargets(catalog.data, mixes.data, row.shape).flatMap((g) => g.targets);
  const current = row.itemId ? `item:${row.itemId}` : row.mixId ? `mix:${row.mixId}` : '';
  const save = useMutation({
    mutationFn: (value: string) => {
      const t = targets.find((x) => x.value === value);
      if (!t) throw new Error('Pick an item.');
      return api(`/programs/${programId}/lines/${row.lineId}/rows/${row.id}`, { method: 'PATCH', body: { ...targetBody(t), version: row.version } });
    },
    onSuccess: async () => {
      await Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
      onDone?.();
    },
  });
  return (
    <select
      className={`field item-select${save.isError ? ' bad' : ''}`}
      aria-label={`Item for ${row.code}`}
      title={save.error instanceof Error ? save.error.message : `Items priced the same way (${ROW_SHAPE_LABELS[row.shape]})`}
      value={targets.some((t) => t.value === current) ? current : ''}
      disabled={save.isPending || !targets.length}
      onChange={(e) => save.mutate(e.target.value)}
    >
      <option value="" disabled>
        {targets.length ? 'Choose its item…' : `No ${ROW_SHAPE_LABELS[row.shape]} item in the catalog`}
      </option>
      {targets.map((t) => (
        <option key={t.value} value={t.value}>
          {t.text}
        </option>
      ))}
    </select>
  );
}
