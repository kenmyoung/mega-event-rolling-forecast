// Reads a team staffing sheet laid out as a weekly headcount grid: one row per
// position, an area column carried down, and one column per week whose
// heading is the week's first date. Totals rows are skipped. Rows after a
// cell reading "Excluded" are returned but marked excluded.

import type { Cell, Sheet } from './workbook.js';

export interface SheetPosition {
  row: number;
  area: string;
  title: string;
  /** Rate shown on the sheet, for comparing with the rate card. */
  sheetRate: number | null;
  /** Days shown on the sheet, if it has a days column. */
  sheetDays: number | null;
  weeks: Record<string, number>;
  /** Headcount-weeks in the profile. */
  headcountWeeks: number;
  excluded: boolean;
  warning: string;
}

export interface TeamSheet {
  sheet: string;
  weekColumns: number;
  firstWeek: string | null;
  lastWeek: string | null;
  positions: SheetPosition[];
  /** Why the sheet could not be read, when it has no weekly grid. */
  problem?: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const text = (c: Cell) => (c === null || c === undefined ? '' : String(c).trim());
const num = (c: Cell) => (typeof c === 'number' ? c : typeof c === 'string' && c.trim() !== '' && Number.isFinite(Number(c.replace(/,/g, ''))) ? Number(c.replace(/,/g, '')) : null);
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

export function readTeamSheet(sheet: Sheet): TeamSheet {
  const rows = sheet.rows;
  // The week header: the row with the most ISO-date cells (at least 4).
  let headerRow = -1;
  let best = 3;
  rows.forEach((r, i) => {
    const n = r.filter((c) => typeof c === 'string' && ISO.test(c)).length;
    if (n > best) {
      best = n;
      headerRow = i;
    }
  });
  const empty = { sheet: sheet.name, weekColumns: 0, firstWeek: null, lastWeek: null, positions: [] };
  if (headerRow < 0) return { ...empty, problem: 'No row of week dates found' };
  const weekCols = rows[headerRow]!.map((c, i) => (typeof c === 'string' && ISO.test(c) ? [i, c] as const : null)).filter((x): x is readonly [number, string] => !!x);

  // Column headings: the row near the header naming the position column.
  const firstWeekCol = weekCols[0]![0];
  let labelRow = -1;
  for (let i = Math.max(0, headerRow - 3); i <= Math.min(rows.length - 1, headerRow + 3); i++) {
    if (rows[i]!.slice(0, firstWeekCol).some((c) => /position|role|title/i.test(text(c)))) {
      labelRow = i;
      break;
    }
  }
  const labels = labelRow >= 0 ? rows[labelRow]!.slice(0, firstWeekCol).map((c) => text(c).toLowerCase()) : [];
  const find = (re: RegExp, fallback: number) => {
    const i = labels.findIndex((l) => re.test(l));
    return i >= 0 ? i : fallback;
  };
  const areaCol = find(/area|department|team|workstream/, 0);
  const titleCol = find(/position|role|title/, 1);
  const rateCol = find(/rate/, -1);
  const daysCol = find(/^days$/, -1);

  const positions: SheetPosition[] = [];
  let area = '';
  let excluded = false;
  for (let i = Math.max(headerRow, labelRow) + 1; i < rows.length; i++) {
    const r = rows[i]!;
    const a = clean(text(r[areaCol] ?? null));
    const t = clean(text(r[titleCol] ?? null));
    if (r.slice(0, firstWeekCol).some((c) => /^excluded$/i.test(text(c)))) excluded = true;
    if (a && !/total/i.test(a) && !/^excluded$/i.test(a)) area = a;
    if (!t || /total/i.test(t) || /total/i.test(a)) continue;
    const weeks: Record<string, number> = {};
    let headcountWeeks = 0;
    for (const [col, week] of weekCols) {
      const n = num(r[col] ?? null);
      if (n !== null && n > 0) {
        weeks[week] = n;
        headcountWeeks += n;
      }
    }
    const sheetDays = daysCol >= 0 ? num(r[daysCol] ?? null) : null;
    const sheetRate = rateCol >= 0 ? num(r[rateCol] ?? null) : null;
    let warning = '';
    if (!headcountWeeks && sheetDays) warning = `${sheetDays} days on the sheet but no weekly headcount. Add weeks by hand.`;
    else if (!headcountWeeks) warning = 'No headcount on the sheet';
    positions.push({ row: i + 1, area, title: t, sheetRate, sheetDays, weeks, headcountWeeks, excluded, warning });
  }
  return { sheet: sheet.name, weekColumns: weekCols.length, firstWeek: weekCols[0]![1], lastWeek: weekCols[weekCols.length - 1]![1], positions };
}
