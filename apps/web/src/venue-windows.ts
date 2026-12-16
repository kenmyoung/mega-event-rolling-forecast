// Editing rules for a venue's windows, kept apart from the page so they can be tested.

import { windowOverlaps } from '@rolling-forecast/domain';
import type { VenueWindow } from './api';

let next = 0;
export const newKey = () => `new-${++next}`;

/** A window as typed. `key` is stable while editing; `id` is set once saved. */
export interface WindowRow {
  key: string;
  id?: string;
  label: string;
  /** '' for a window with no phase. */
  phaseId: string;
  start: string;
  end: string;
  /** Labor rows placed on the saved window. */
  placed: number;
}

export const blankWindow = (): WindowRow => ({ key: newKey(), label: '', phaseId: '', start: '', end: '', placed: 0 });

export const toWindowRows = (list: VenueWindow[]): WindowRow[] =>
  list.map((w) => ({ key: w.id, id: w.id, label: w.label, phaseId: w.phaseId ?? '', start: w.start, end: w.end, placed: w.rows ?? 0 }));

/** A row as the API takes it. */
export const toWindowBody = (r: WindowRow) => ({ ...(r.id ? { id: r.id } : {}), label: r.label.trim(), phaseId: r.phaseId || null, start: r.start, end: r.end });

/** Why a window's phase is held, or it cannot be removed: labor rows are placed on it. Null when it is free. */
export function windowHold(r: WindowRow, saved: readonly VenueWindow[]): string | null {
  if (!r.placed) return null;
  const was = saved.find((w) => w.id === r.id);
  return `${r.placed === 1 ? '1 labor row is' : `${r.placed} labor rows are`} on ${was?.label ?? 'this window'}`;
}

/** The problem with each row that blocks saving, by row key. */
export function windowErrors(rows: readonly WindowRow[]): Map<string, string> {
  const out = new Map<string, string>();
  const seen = new Set<string>();
  for (const r of rows) {
    const label = r.label.trim();
    if (!label) out.set(r.key, 'Give the window a name');
    else if (seen.has(label.toLowerCase())) out.set(r.key, `Another window is already called ${label}`);
    else if (!r.start || !r.end) out.set(r.key, 'Enter a start and an end date');
    else if (r.end < r.start) out.set(r.key, 'End is before start');
    if (label) seen.add(label.toLowerCase());
  }
  return out;
}

/** A quiet note for rows that share days with another window: "Overlaps Install". */
export function overlapNotes(rows: readonly WindowRow[]): Map<string, string> {
  const named = rows.map((r) => ({ id: r.key, label: r.label.trim() || 'an unnamed window', start: r.start, end: r.end }));
  return new Map([...windowOverlaps(named)].map(([k, labels]) => [k, `Overlaps ${labels.join(', ')}`]));
}

/** Moves one row up (-1) or down (+1); out-of-range moves change nothing. */
export function moveRow<T>(rows: readonly T[], index: number, delta: number): T[] {
  const to = index + delta;
  if (index < 0 || index >= rows.length || to < 0 || to >= rows.length) return [...rows];
  const out = [...rows];
  const [r] = out.splice(index, 1);
  out.splice(to, 0, r!);
  return out;
}

export const daysIn = (start: string, end: string) => (start && end && end >= start ? Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1 : null);
