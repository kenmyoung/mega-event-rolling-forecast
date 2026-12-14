// State for the rate-card column picker: what each sheet's columns hold, read
// from a stored or suggested mapping when there is one, otherwise guessed from
// the headings. Turns the picks into the mapping the preview takes.

import {
  periodIn,
  picksFromSheetMapping,
  sheetMappingFromPicks,
  suggestColumns,
  suggestRole,
  type ColumnPick,
  type ColumnRole,
  type DayTypeRef,
  type RoleKind,
  type SheetPicks,
} from '@rolling-forecast/domain';
import type { AssumptionRow, Cell, SheetInfo } from './api';

export interface PickerState {
  agreement: 'Proposed' | 'Submitted' | 'Agreed';
  /** Mapping-wide settings kept from a stored mapping (duplicates, rounding, note). */
  keep: Record<string, unknown>;
  /** For new items on every loaded sheet: used where a row has no discipline of its own, and the margin used when there is no supplier cost. */
  newItems: { discipline: string; fallbackMarginKey: string };
  sheets: SheetPicks[];
}

const key = (s: { sheet: string; file?: string }) => `${s.file ?? ''}/${s.sheet}`;
const text = (v: Cell | undefined) => (v === null || v === undefined ? '' : String(v).trim());
const letter = (i: number) => {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

/** A sheet's columns with their headings on the chosen row. */
export function headingsAt(sheet: SheetInfo, headerRow: number): { letter: string; heading: string }[] {
  if (headerRow === sheet.headerRow) return sheet.columns;
  if (!sheet.top || headerRow > sheet.top.length) return sheet.columns.map((c) => ({ ...c, heading: '' }));
  const width = Math.max(sheet.columns.length, ...sheet.top.map((r) => r.length));
  const row = sheet.top[headerRow - 1] ?? [];
  return Array.from({ length: width }, (_, i) => ({ letter: letter(i), heading: text(row[i]) }));
}

/** Up to three sample values per column, from the rows under the chosen heading row. */
export function samplesAt(sheet: SheetInfo, headerRow: number): string[][] {
  const rows = headerRow === sheet.headerRow ? sheet.sample : (sheet.top ?? []).slice(headerRow);
  const width = Math.max(sheet.columns.length, ...rows.map((r) => r.length));
  return Array.from({ length: width }, (_, i) => rows.map((r) => text(r[i])).filter(Boolean).slice(0, 3));
}

/** Picks guessed from a sheet's headings. A sheet is loaded when it has a code column and a price. */
export function guessedPicks(sheet: SheetInfo, dayTypes: DayTypeRef[], headerRow = sheet.headerRow, manyFiles = false): SheetPicks {
  const columns = suggestColumns(headingsAt(sheet, headerRow), dayTypes);
  const has = (k: RoleKind) => columns.some((c) => c.role.role === k);
  const priced = columns.some((c) => !['ignore', 'code', 'description', 'unit', 'discipline', 'tier'].includes(c.role.role));
  return {
    sheet: sheet.name,
    ...(manyFiles ? { file: sheet.file } : {}),
    headerRow,
    include: has('code') && priced,
    kind: 'client',
    supplier: '',
    supplierStatus: 'Quoted',
    columns,
  };
}

interface StoredMapping {
  agreement?: PickerState['agreement'];
  sheets?: Parameters<typeof picksFromSheetMapping>[0][];
  [k: string]: unknown;
}

/**
 * The picker's starting state. A stored or suggested mapping is shown as
 * picks; sheets it does not load are guessed but left out. Null when the
 * mapping uses something the picker cannot show.
 */
export function initialPicker(sheets: SheetInfo[], dayTypes: DayTypeRef[], given: unknown): PickerState | null {
  const manyFiles = new Set(sheets.map((s) => s.file)).size > 1;
  const g = given as StoredMapping | null;
  if (!g?.sheets?.length) return { agreement: 'Submitted', keep: {}, newItems: { discipline: '', fallbackMarginKey: '' }, sheets: sheets.map((s) => guessedPicks(s, dayTypes, s.headerRow, manyFiles)) };
  const fromMapping: SheetPicks[] = [];
  for (const m of g.sheets) {
    const sheet = sheets.find((s) => s.name === m.sheet && (m.file === undefined || s.file === m.file));
    if (!sheet) return null;
    const picks = picksFromSheetMapping(m, headingsAt(sheet, m.headerRow).map((c) => c.letter));
    if (!picks) return null;
    fromMapping.push({ ...picks, ...(manyFiles ? { file: sheet.file } : {}) });
  }
  const others = sheets.filter((s) => !fromMapping.some((p) => p.sheet === s.name && (p.file === undefined || p.file === s.file))).map((s) => ({ ...guessedPicks(s, dayTypes, s.headerRow, manyFiles), include: false }));
  const { agreement, sheets: _s, ...keep } = g;
  const defaults = (g.sheets.find((m) => m.defaults)?.defaults ?? {}) as { discipline?: string; fallbackMarginKey?: string };
  return { agreement: agreement ?? 'Submitted', keep, newItems: { discipline: defaults.discipline ?? '', fallbackMarginKey: defaults.fallbackMarginKey ?? '' }, sheets: [...fromMapping, ...others] };
}

/** The role a column gets when someone picks a kind in the dropdown, filled in from its heading where that helps. */
export function roleFor(kind: RoleKind, heading: string, dayTypes: DayTypeRef[]): ColumnRole {
  if (kind === 'period') return { role: 'period', ...(periodIn(heading) ?? { name: heading.trim().slice(0, 40) || 'Period', days: 7 }) };
  if (kind === 'dayPrice') {
    const s = suggestRole(heading, dayTypes);
    return { role: 'dayPrice', dayTypes: s.role === 'dayPrice' ? s.dayTypes : [] };
  }
  if (kind === 'variant') return { role: 'variant', name: heading.trim().slice(0, 100), suffix: '' };
  return { role: kind } as ColumnRole;
}

/** Replaces one column's pick. */
export const setPick = (s: SheetPicks, letter: string, role: ColumnRole): SheetPicks => ({
  ...s,
  columns: s.columns.some((c) => c.letter === letter) ? s.columns.map((c): ColumnPick => (c.letter === letter ? { letter, role, ...(c.keep && c.role.role === role.role ? { keep: c.keep } : {}) } : c)) : [...s.columns, { letter, role }],
});

/** The body for the preview: the loaded sheets, in the order shown. */
export function previewBody(state: PickerState) {
  const { discipline, fallbackMarginKey } = state.newItems;
  return {
    ...state.keep,
    agreement: state.agreement,
    sheets: state.sheets
      .filter((s) => s.include)
      .map((s) => {
        const m = sheetMappingFromPicks(s);
        return { ...m, defaults: { ...((m.defaults as object | undefined) ?? {}), discipline: discipline.trim(), fallbackMarginKey: fallbackMarginKey.trim() } };
      }),
  };
}

export { key as sheetKey };

/**
 * Assumptions to offer as a fallback margin: those whose driver type says
 * margin, or every key when none does. The key already chosen is always offered.
 */
export function marginChoices(rows: AssumptionRow[], current: string): { key: string; label: string }[] {
  const live = rows.map((r) => ({ key: r.key, v: r.active ?? r.proposed })).filter((r) => r.v);
  const margins = live.filter((r) => /margin/i.test(r.v!.driverType));
  const pool = margins.length ? margins : live;
  const out = pool
    .map((r) => {
      const pct = r.v!.value <= 1 && r.v!.value >= -1 ? `${Math.round(r.v!.value * 1000) / 10}%` : String(r.v!.value);
      const what = r.v!.description ? ` · ${r.v!.description}` : '';
      return { key: r.key, label: `${r.key} (${pct})${what}` };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  if (current && !out.some((o) => o.key === current)) out.unshift({ key: current, label: `${current} (not an assumption)` });
  return out;
}
