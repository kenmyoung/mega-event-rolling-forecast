// A number field with −/+ that saves one quantity field of a row on blur.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { FORECAST_KEYS } from '../queries';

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

/** A labor row's shift: Day, or Overnight (priced at the higher of the day's and the overnight price). Saves on change. */
export function ShiftSelect({ row, programId, disabled }: { row: EditableRow & { shift?: 'Day' | 'Overnight' }; programId: string; disabled: boolean }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (shift: string) => api(`/programs/${programId}/lines/${row.lineId}/rows/${row.id}`, { method: 'PATCH', body: { shift, version: row.version } }),
    onSettled: async () => {
      await Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  return (
    <select
      className={`field shift-select${save.isError ? ' bad' : ''}`}
      aria-label="Shift"
      title={save.error instanceof Error ? save.error.message : 'Overnight rows take the overnight price, or the day’s price when that is higher'}
      value={row.shift ?? 'Day'}
      disabled={disabled || save.isPending}
      onChange={(e) => save.mutate(e.target.value)}
    >
      <option value="Day">Day shift</option>
      <option value="Overnight">Overnight</option>
    </select>
  );
}
