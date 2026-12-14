import { describe, expect, it } from 'vitest';
import type { RecordField, SheetInfo } from './api';
import { guessColumns, missingFields, recordPreviewBody, startingMapping } from './import-mapping';

const sheet = (name: string, headings: string[], headerRow = 1): SheetInfo => ({
  file: 'export.xlsx',
  name,
  rowCount: 10,
  headerRow,
  columns: headings.map((heading, i) => ({ letter: String.fromCharCode(65 + i), heading })),
  sample: [],
});

const PO_FIELDS: RecordField[] = [
  { field: 'poNumber', type: 'text', required: true, choices: null },
  { field: 'line', type: 'line', required: true, choices: null },
  { field: 'amount', type: 'amount', required: true, choices: null },
  { field: 'supplier', type: 'text', required: false, choices: null },
  { field: 'status', type: 'choice', required: false, choices: ['Open', 'Closed'] },
  { field: 'issuedOn', type: 'date', required: false, choices: null },
];

describe('guessColumns', () => {
  it('matches common finance-export headings, each column once', () => {
    const s = sheet('POs', ['PO No.', 'Vendor Name', 'Forecast line code', 'Net Value', 'PO Date', 'Status', 'Description']);
    expect(guessColumns(s, PO_FIELDS)).toEqual({ poNumber: 'A', supplier: 'B', line: 'C', amount: 'D', issuedOn: 'E', status: 'F' });
  });

  it('leaves a field unmapped when nothing fits', () => {
    expect(guessColumns(sheet('POs', ['Order', 'Something']), PO_FIELDS)).toEqual({});
  });
});

describe('startingMapping', () => {
  const sheets = [sheet('First', ['PO Number', 'Line', 'Amount'], 3), sheet('Second', ['x'])];

  it('keeps a suggested mapping whose sheet is present', () => {
    const m = startingMapping(sheets, PO_FIELDS, { sheet: 'Second', headerRow: 2, columns: { poNumber: 'A' }, defaults: { status: 'Open' } });
    expect(m).toMatchObject({ sheet: 'Second', headerRow: 2, columns: { poNumber: 'A' }, defaults: { status: 'Open' } });
  });

  it('guesses on the first sheet otherwise', () => {
    const m = startingMapping(sheets, PO_FIELDS, { sheet: 'Gone', headerRow: 1, columns: {} });
    expect(m).toMatchObject({ sheet: 'First', headerRow: 3, columns: { poNumber: 'A', line: 'B', amount: 'C' } });
  });
});

describe('missingFields and recordPreviewBody', () => {
  it('a default covers a required field; blanks are dropped from the body', () => {
    const m = { sheet: 'S', headerRow: 1, columns: { poNumber: 'A', line: '', supplier: 'B' }, defaults: { line: 'L-1', supplier: 'ignored', status: '' } };
    expect(missingFields(m, PO_FIELDS)).toEqual(['amount']);
    expect(recordPreviewBody(m)).toEqual({ sheet: 'S', headerRow: 1, columns: { poNumber: 'A', supplier: 'B' }, defaults: { line: 'L-1' }, note: '' });
  });
});

