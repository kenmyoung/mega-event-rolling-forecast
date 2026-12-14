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
  reference: ['reference', 'ref', 'commitment', 'commitment reference', 'contract reference'],
  line: ['line', 'line code', 'forecast line', 'forecast line code'],
  amount: ['amount', 'value', 'total', 'net amount', 'net value', 'po value', 'invoice amount'],
  supplier: ['supplier', 'vendor', 'supplier name', 'vendor name'],
  status: ['status', 'po status'],
  sellValueCovered: ['sell value covered', 'sell value', 'covered sell value'],
  issuedOn: ['issued on', 'issued', 'issue date', 'po date', 'order date'],
  invoicedOn: ['invoiced on', 'invoice date', 'invoiced'],
  type: ['type', 'commitment type'],
  date: ['date', 'commitment date'],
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

/**
 * A rate-card mapping to edit, for a first import with no history: every
 * sheet with a code column, client side, the first price-like column as the
 * rate. The person edits it before previewing.
 */
export function starterRateCardMapping(sheets: SheetInfo[]) {
  const find = (s: SheetInfo, ...names: string[]) => s.columns.find((c) => names.some((n) => norm(c.heading).includes(n)))?.letter;
  const mapped = sheets
    .map((s) => {
      const code = find(s, 'code', 'item', 'ref');
      if (!code) return null;
      const description = find(s, 'description', 'desc', 'name');
      const unit = find(s, 'unit', 'uom');
      const rate = find(s, 'price', 'rate', 'cost');
      return {
        ...(new Set(sheets.map((x) => x.file)).size > 1 ? { file: s.file } : {}),
        sheet: s.name,
        headerRow: s.headerRow,
        kind: 'client',
        columns: { code, ...(description ? { description: [description] } : {}), ...(unit ? { unit } : {}) },
        rates: [{ column: rate ?? '' }],
      };
    })
    .filter((x) => x !== null);
  return { agreement: 'Submitted', onDuplicate: 'suffix', note: '', sheets: mapped };
}

/** Keys in the order a person reads a mapping; stored mappings come back with keys reordered. */
const KEY_ORDER = ['agreement', 'onDuplicate', 'roundTo', 'note', 'file', 'sheet', 'label', 'headerRow', 'kind', 'supplier', 'supplierStatus', 'columns', 'code', 'description', 'unit', 'discipline', 'share', 'tier', 'rates', 'column', 'suffix', 'variant', 'orColumn', 'onlyIfDifferent', 'dayTypes', 'period', 'name', 'days', 'charge', 'codePattern', 'exclude', 'zeroMeansNotOffered', 'defaults', 'pricing', 'rules', 'sheets'];

export function readable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(readable);
  if (!v || typeof v !== 'object') return v;
  const rank = (k: string) => (KEY_ORDER.includes(k) ? KEY_ORDER.indexOf(k) : KEY_ORDER.length);
  return Object.fromEntries(
    Object.entries(v)
      .sort(([a], [b]) => rank(a) - rank(b))
      .map(([k, x]) => [k, readable(x)]),
  );
}
