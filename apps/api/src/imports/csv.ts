// Reads a CSV file (RFC 4180: quoted fields, doubled quotes, CRLF or LF) into
// the same grid shape as a workbook sheet. Numbers stay as text; the planner
// parses them, so "1,250.00" and "$1,250" read the same as in a workbook.

import { HttpError } from '../http.js';
import type { Cell, Sheet } from './workbook.js';

const MAX_CELLS = 500_000;
export const CSV_SHEET = 'CSV';

export function readCsv(buffer: Buffer, file: string): Sheet[] {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.includes('\u0000')) throw new HttpError(400, 'This file could not be read as CSV text');
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let field = '';
  let quoted = false;
  let cells = 0;
  const endField = () => {
    const v = field.trim();
    row.push(v === '' ? null : v);
    field = '';
  };
  const endRow = () => {
    endField();
    rows.push(row);
    cells += row.length;
    if (cells > MAX_CELLS) throw new HttpError(413, 'This file is too large to import');
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field.trim() === '') { field = ''; quoted = true; }
    else if (ch === ',') endField();
    else if (ch === '\n') endRow();
    else if (ch === '\r') { if (text[i + 1] !== '\n') endRow(); }
    else field += ch;
  }
  if (quoted) throw new HttpError(400, 'This CSV file has an unclosed quote');
  if (field !== '' || row.length) endRow();
  while (rows.length && rows[rows.length - 1]!.every((v) => v === null)) rows.pop();
  const width = Math.max(0, ...rows.map((r) => r.length));
  for (const r of rows) while (r.length < width) r.push(null);
  return [{ file, name: CSV_SHEET, rows }];
}
