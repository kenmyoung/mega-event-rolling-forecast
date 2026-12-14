// Reads an uploaded .xlsx into plain grids of values. Formulas give their
// cached results; rich text and hyperlinks give their text.

import ExcelJS from 'exceljs';
import { HttpError } from '../http.js';

export type Cell = string | number | boolean | null;
export interface Sheet {
  /** The file the sheet came from. */
  file: string;
  name: string;
  rows: Cell[][];
}

const MAX_CELLS = 500_000;

export function columnLetter(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function columnIndex(letter: string): number {
  let n = 0;
  for (const ch of letter.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function plain(v: ExcelJS.CellValue): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return v;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return plain((v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
    if ('formula' in v || 'sharedFormula' in v) return null;
    if ('richText' in v) return (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join('');
    if ('text' in v) return String((v as ExcelJS.CellHyperlinkValue).text);
    if ('error' in v) return String((v as ExcelJS.CellErrorValue).error);
  }
  return String(v);
}

export async function readWorkbook(buffer: Buffer, file: string): Promise<Sheet[]> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new HttpError(400, 'This file could not be read as an Excel workbook (.xlsx)');
  }
  let cells = 0;
  const sheets: Sheet[] = [];
  wb.eachSheet((ws) => {
    const rows: Cell[][] = [];
    const width = ws.actualColumnCount;
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const values: Cell[] = [];
      for (let c = 1; c <= width; c++) {
        const cell = row.getCell(c);
        // A merged range holds its value once, in its top-left cell.
        values.push(cell.isMerged && cell.master.address !== cell.address ? null : plain(cell.value));
      }
      rows.push(values);
    }
    // Drop trailing empty rows.
    while (rows.length && rows[rows.length - 1]!.every((v) => v === null || v === '')) rows.pop();
    cells += rows.length * width;
    if (cells > MAX_CELLS) throw new HttpError(413, 'This workbook is too large to import');
    sheets.push({ file, name: ws.name, rows });
  });
  return sheets;
}

const TOP_ROWS = 15;

/** Headings and a few sample rows per sheet, so a person can map columns. */
export function describeSheets(sheets: Sheet[], sampleRows = 5) {
  return sheets.map((s) => {
    const headerRow = guessHeaderRow(s.rows);
    const header = s.rows[headerRow - 1] ?? [];
    return {
      file: s.file,
      name: s.name,
      rowCount: s.rows.length,
      headerRow,
      columns: header.map((h, i) => ({ letter: columnLetter(i), heading: h === null ? '' : String(h) })),
      sample: s.rows.slice(headerRow, headerRow + sampleRows),
      /** The first rows as they are, so headings can be read from another row than the guess. */
      top: s.rows.slice(0, TOP_ROWS),
    };
  });
}

/** The first of the top 30 rows with the most text cells is taken as the header row. */
function guessHeaderRow(rows: Cell[][]): number {
  let best = 0;
  let bestCount = 0;
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const count = rows[i]!.filter((v) => typeof v === 'string' && v.trim() !== '').length;
    if (count > bestCount) {
      best = i;
      bestCount = count;
    }
  }
  return best + 1;
}
