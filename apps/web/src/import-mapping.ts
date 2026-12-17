// Column guesses for the import screen. A guess is only a starting point: the
// person checks every field before previewing, and a program's last committed
// mapping, when the API suggests one, wins over any guess.

import type { RecordField, RecordMapping, SheetInfo } from './api';

/** Lowercase letters and digits only, so "PO No." and "po_no" compare equal. */
export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** "poNumber" → "po number". */
const words = (field: string) => field.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();

/** Common headings in finance-system exports for each record field. */
const SYNONYMS: Record<string, string[]> = {
  poNumber: ['po', 'po number', 'po no', 'po num', 'purchase order', 'purchase order number', 'order number'],
  invoiceNumber: ['invoice', 'invoice number', 'invoice no', 'invoice num', 'inv no'],
  reference: ['reference', 'ref', 'invoice', 'invoice number', 'invoice no', 'invoice reference', 'commitment reference'],
  line: ['line', 'line code', 'forecast line', 'forecast line code'],
  amount: ['amount', 'value', 'total', 'net amount', 'net value', 'po value', 'invoice amount'],
  supplier: ['supplier', 'vendor', 'supplier name', 'vendor name'],
  status: ['status', 'po status'],
  sellValueCovered: ['revenue covered', 'sell value covered', 'sell value', 'covered sell value', 'covered revenue'],
  description: ['description', 'po description', 'order description', 'item description'],
  issuedOn: ['issued on', 'issued', 'issue date', 'po date', 'order date'],
  invoicedOn: ['invoiced on', 'invoice date', 'invoiced'],
  date: ['date', 'invoice date'],
  note: ['note', 'notes', 'comment', 'comments', 'memo'],
};

/**
 * Guesses a column for each field from the headings: an exact match on a
 * known heading first, then a heading that starts with one. Each column is
 * used once.
 */
export function guessColumns(sheet: SheetInfo, fields: RecordField[]): Record<string, string> {
  const used = new Set<string>();
  const out: Record<string, string> = {};
  const headings = sheet.columns.filter((c) => c.heading.trim()).map((c) => ({ letter: c.letter, key: norm(c.heading) }));
  const candidates = (field: string) => [...new Set([...(SYNONYMS[field] ?? []), words(field)].map(norm))];
  for (const pass of ['exact', 'prefix'] as const) {
    for (const { field } of fields) {
      if (out[field]) continue;
      const names = candidates(field);
      const hit = headings.find((h) => !used.has(h.letter) && names.some((n) => (pass === 'exact' ? h.key === n : n.length >= 4 && h.key.startsWith(n))));
      if (hit) {
        out[field] = hit.letter;
        used.add(hit.letter);
      }
    }
  }
  return out;
}

/** The mapping to start from: the stored or suggested one when it fits these sheets, otherwise a guess on the first sheet. */
export function startingMapping(sheets: SheetInfo[], fields: RecordField[], given: unknown): RecordMapping {
  const g = given as Partial<RecordMapping> | null;
  if (g?.sheet && sheets.some((s) => s.name === g.sheet)) {
    return { sheet: g.sheet, headerRow: g.headerRow ?? 1, columns: { ...(g.columns ?? {}) }, defaults: { ...(g.defaults ?? {}) }, note: g.note ?? '' };
  }
  const sheet = sheets[0];
  if (!sheet) return { sheet: '', headerRow: 1, columns: {}, defaults: {}, note: '' };
  return { sheet: sheet.name, headerRow: sheet.headerRow, columns: guessColumns(sheet, fields), defaults: {}, note: '' };
}

/** Required fields that have neither a column nor a default. */
export function missingFields(m: RecordMapping, fields: RecordField[]): string[] {
  return fields.filter((f) => f.required && !m.columns[f.field] && (m.defaults[f.field] === undefined || m.defaults[f.field] === '')).map((f) => f.field);
}

/** The body for a record preview: empty columns and defaults left out. */
export function recordPreviewBody(m: RecordMapping) {
  const columns = Object.fromEntries(Object.entries(m.columns).filter(([, v]) => v));
  const defaults = Object.fromEntries(Object.entries(m.defaults).filter(([k, v]) => v !== '' && !columns[k]));
  return { sheet: m.sheet, headerRow: m.headerRow, columns, defaults, note: m.note ?? '' };
}
