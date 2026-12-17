// Plans a tabular import of purchase orders, supplier invoices or client
// invoices from a finance-system export (CMT-03, INT-02), of cost rows on
// expense lines, or of people's one-time team costs (overrides and amounts
// paid). The column
// layout comes from a mapping, so a new export format needs a new mapping,
// not new code.
//
// Rows are matched to existing records by their number (PO number, invoice
// number within its PO, client invoice reference, each compared ignoring
// capitals and end spaces; a cost row by its line and description; a one-time
// cost by its person and rule): new numbers are created, changed ones are
// updated, identical ones are left alone. Records missing from the file are
// not touched; an export does not have to be complete.
//
// Line codes are compared the same way. A client invoice names a line or a
// workstream's team, one of the two. A one-time cost finds its person by name,
// with the position code when the name is on more than one position.
//
// A purchase order names its supplier as Suppliers spells it. A name Suppliers
// lack is listed in the preview and added with the load when the person may
// maintain the catalog; otherwise its rows are held back. The import kind for
// client invoices keeps the key it had (client_commitments), so layouts saved
// under it keep working, and a saved "type" column is ignored.

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { EXPENSE_BASES, listKey, numberKey, PO_DESCRIPTION_MAX, PO_STATUSES, type RecordImportMapping } from '@rolling-forecast/domain';
import type { Db } from '../db/client.js';
import { clientCommitments, expenseRows, forecastLines, purchaseOrders, referenceItems, supplierInvoices, teamOneTimeEntries, teamOneTimeRules, teamPeople, teamPositions, teamWorkstreams } from '../db/schema.js';
import { readCostRows } from '../forecast/line-records.js';
import { supplierRefs, suppliersByName, type SupplierRef } from '../forecast/order-records.js';
import type { LogEntry } from './rate-card.js';
import { columnIndex, type Cell, type Sheet } from './workbook.js';

type Kind = RecordImportMapping['kind'];
type Value = string | number | null;

interface FieldSpec {
  type: 'text' | 'amount' | 'date' | 'month' | 'line' | 'expenseLine' | 'workstream' | 'po' | 'person' | 'position' | 'rule' | 'choice' | 'unit' | 'supplier';
  required?: boolean;
  /** The longest a text may be. */
  max?: number;
  choices?: readonly string[];
  /** Becomes this field's default when the mapping gives no column or default. */
  fallback?: Value;
}

/** The fields each kind understands. The first field is the record's number. */
export const RECORD_FIELDS: Record<Kind, Record<string, FieldSpec>> = {
  purchase_orders: {
    poNumber: { type: 'text', required: true },
    line: { type: 'line', required: true },
    amount: { type: 'amount', required: true },
    /** A new order needs one; a row for an order the program has can leave it empty. */
    supplier: { type: 'supplier', fallback: '' },
    description: { type: 'text', fallback: '', max: PO_DESCRIPTION_MAX },
    status: { type: 'choice', choices: PO_STATUSES, fallback: 'Open' },
    sellValueCovered: { type: 'amount', fallback: 0 },
    issuedOn: { type: 'date', fallback: null },
    note: { type: 'text', fallback: '' },
  },
  supplier_invoices: {
    invoiceNumber: { type: 'text', required: true },
    poNumber: { type: 'po', required: true },
    amount: { type: 'amount', required: true },
    invoicedOn: { type: 'date', fallback: null },
    note: { type: 'text', fallback: '' },
  },
  client_commitments: {
    reference: { type: 'text', required: true },
    /** A line's code or a workstream with a team on the team plan: one of the two on each row. */
    line: { type: 'line', fallback: '' },
    workstream: { type: 'workstream', fallback: '' },
    amount: { type: 'amount', required: true },
    date: { type: 'date', fallback: null },
    note: { type: 'text', fallback: '' },
  },
  expense_rows: {
    line: { type: 'expenseLine', required: true },
    description: { type: 'text', required: true },
    quantity: { type: 'amount', fallback: 1 },
    unit: { type: 'unit', fallback: '' },
    unitCost: { type: 'amount', required: true },
    basis: { type: 'choice', choices: EXPENSE_BASES, fallback: 'Estimated' },
    month: { type: 'month', fallback: null },
    note: { type: 'text', fallback: '' },
  },
  one_time_costs: {
    person: { type: 'person', required: true },
    /** The person's position code; needed only when the name is on more than one position. */
    position: { type: 'position', fallback: '' },
    rule: { type: 'rule', required: true },
    /** The person's amount instead of the rule's; blank = the rule's. */
    override: { type: 'amount', fallback: null },
    actual: { type: 'amount', fallback: null },
    actualMonth: { type: 'month', fallback: null },
    note: { type: 'text', fallback: '' },
  },
};

/** Words a sheet may use for a choice, beside the stored values. */
const CHOICE_ALIASES: Record<string, string> = { estimate: 'Estimated', fallback: 'Estimated' };

export interface CurrentRecords {
  /** Line code key (capitals and end spaces ignored) → the line. */
  lines: Map<string, { id: string; code: string }>;
  /** Existing records by key, with their comparable fields. */
  existing: Map<string, { id: string; version: number; fields: Record<string, Value> }>;
  /** PO number key → the order as stored (invoices only). */
  pos: Map<string, { id: string; poNumber: string; amount: number; status: string; invoiced: number; supplierId: string | null }>;
  /** Supplier id and invoice number key → the PO number that invoice is on (invoices only). */
  invoiceOwners?: Map<string, string>;
  /** Code keys of Expense lines (cost rows and client invoices). */
  expenseLines?: Set<string>;
  /** Workstream name key → its team on the team plan (client invoices only). */
  teams?: Map<string, { id: string; name: string }>;
  /** Supplier name key → the supplier (purchase orders only). */
  suppliers?: Map<string, SupplierRef>;
  /** Whether the person loading may add suppliers (purchase orders only). */
  maySuppliers?: boolean;
  /** Unit name (lower case) → the Units list value (cost rows only). */
  units?: Map<string, { id: string; value: string }>;
  /** Person name (lower case) → everyone of that name, each with their position's code (one-time costs only). */
  people?: Map<string, { id: string; name: string; position: string }[]>;
  /** Rule name (lower case) → { id, name } (one-time costs only). */
  rules?: Map<string, { id: string; name: string }>;
}

export interface PlannedRecord {
  key: string;
  action: 'create' | 'update';
  /** The existing record and its version, for updates. */
  id: string | null;
  version: number | null;
  fields: Record<string, Value>;
  changed: string[];
  /** The stored values of the changed fields, so a preview goes stale if they move. */
  before: Record<string, Value>;
  row: number;
}

export interface RecordPlan {
  kind: Kind;
  records: PlannedRecord[];
  /** Suppliers the file names that Suppliers lack, as first spelled: the load adds them. */
  newSuppliers?: string[];
  log: LogEntry[];
  summary: { rowsRead: number; created: number; updated: number; unchanged: number; skipped: number; warnings: number; errors: number; total: number };
}

const keyField = (kind: Kind) => Object.keys(RECORD_FIELDS[kind])[0]!;
const recordKey = (kind: Kind, f: Record<string, Value>) =>
  kind === 'supplier_invoices'
    ? `${f.poNumber}|${f.invoiceNumber}`
    : kind === 'expense_rows'
      ? `${f.line}|${f.description}`
      : kind === 'one_time_costs'
        ? `${f.person}|${f.position}|${f.rule}`
        : String(f[keyField(kind)]);
/** The key a row is matched by: the numbers people type are compared ignoring capitals and end spaces. */
const matchKey = (kind: Kind, f: Record<string, Value>) =>
  kind === 'supplier_invoices'
    ? `${numberKey(String(f.poNumber))}|${numberKey(String(f.invoiceNumber))}`
    : kind === 'purchase_orders' || kind === 'client_commitments'
      ? numberKey(String(f[keyField(kind)]))
      : recordKey(kind, f);
const recordLabel = (kind: Kind, f: Record<string, Value>, key: string) =>
  kind === 'supplier_invoices' ? `${f.invoiceNumber} on ${f.poNumber}` : kind === 'expense_rows' ? `${f.line}: ${f.description}` : kind === 'one_time_costs' ? `${f.person} (${f.position}): ${f.rule}` : key;
/** What a record is worth, for the import's total. */
const recordValue = (kind: Kind, f: Record<string, Value>) =>
  kind === 'expense_rows' ? Number(f.quantity ?? 1) * Number(f.unitCost ?? 0) : kind === 'one_time_costs' ? Number(f.actual ?? f.override ?? 0) : Number(f.amount ?? 0);
const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** "1,250.50", "$1,250", "(300)" and 1250.5 all read as numbers. */
export function parseAmount(v: Cell): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.trim();
  const negative = /^\(.*\)$/.test(s);
  s = s.replace(/^\(|\)$/g, '').replace(/[,\s]/g, '').replace(/^[^\d.-]+/, '');
  if (!/^-?\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  return negative ? -n : n;
}

/** ISO dates (2030-04-01, or with a time) and Excel serial numbers. Ambiguous forms like 04/05/2030 are refused. */
export function parseDate(v: Cell): string | null | undefined {
  if (v === null || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(v.trim())) {
    const d = v.trim().slice(0, 10);
    return Number.isNaN(Date.parse(d)) ? undefined : d;
  }
  return undefined;
}

export function planRecords(sheets: Sheet[], given: RecordImportMapping, current: CurrentRecords): RecordPlan {
  const { kind } = given;
  // A client invoice has no type any more. A layout saved when it had one still loads: the column is ignored.
  const without = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).filter(([f]) => f !== 'type'));
  const mapping = kind === 'client_commitments' ? { ...given, columns: without(given.columns), defaults: without(given.defaults) } : given;
  const specs = RECORD_FIELDS[kind];
  const newSuppliers = new Map<string, string>();
  const log: LogEntry[] = [];
  const records: PlannedRecord[] = [];
  let rowsRead = 0;
  let unchanged = 0;
  let skipped = 0;
  const err = (row: number | null, code: string, message: string, type: LogEntry['type'] = 'invalid') => log.push({ level: 'error', type, sheet: mapping.sheet, row, code, message });
  const warn = (row: number, code: string, message: string, type: LogEntry['type'] = 'invalid') => log.push({ level: 'warning', type, sheet: mapping.sheet, row, code, message });

  const sheet = sheets.find((s) => s.name === mapping.sheet && (mapping.file === undefined || s.file === mapping.file));
  if (!sheet) err(null, '', `Sheet '${mapping.sheet}' is not in ${mapping.file ?? 'the uploaded file'}`, 'missing_sheet');
  for (const field of Object.keys(mapping.columns)) if (!specs[field]) err(null, '', `'${field}' is not a field for ${kind.replace(/_/g, ' ')}. Use: ${Object.keys(specs).join(', ')}`, 'mapping');
  for (const [field, spec] of Object.entries(specs)) {
    if (spec.required && !mapping.columns[field] && mapping.defaults[field] === undefined) err(null, '', `Map a column for '${field}'`, 'mapping');
  }
  const supplies = (field: string) => !!mapping.columns[field] || mapping.defaults[field] !== undefined;
  if (kind === 'client_commitments' && !supplies('line') && !supplies('workstream')) err(null, '', `Map a column for 'line' or 'workstream'`, 'mapping');
  if (!sheet || log.some((l) => l.level === 'error')) return finish();

  const seen = new Map<string, number>();
  const fileInvoiceOwners = new Map<string, string>();
  const invoicedInFile = new Map<string, number>();
  const firstRow = new Map<string, number>();
  for (let i = mapping.headerRow; i < sheet.rows.length; i++) {
    const cells = sheet.rows[i]!;
    const rowNo = i + 1;
    const raw = (field: string): Cell => {
      const col = mapping.columns[field];
      if (col) {
        const v = cells[columnIndex(col)] ?? null;
        if (v !== null && v !== '') return v;
      }
      return mapping.defaults[field] ?? null;
    };
    if (Object.keys(mapping.columns).every((f) => { const v = cells[columnIndex(mapping.columns[f]!)]; return v === null || v === undefined || v === ''; })) continue;
    rowsRead++;
    const key0 = String(raw(keyField(kind)) ?? '').trim();
    const fields: Record<string, Value> = {};
    let bad = false;
    for (const [field, spec] of Object.entries(specs)) {
      const v = raw(field);
      const blank = v === null || (typeof v === 'string' && v.trim() === '');
      if (blank) {
        if (spec.required) { err(rowNo, key0, `${key0 || `Row ${rowNo}`}: '${field}' is empty`); bad = true; }
        else fields[field] = spec.fallback ?? null;
        continue;
      }
      const text = String(v).trim();
      switch (spec.type) {
        case 'text':
          if (spec.max && text.length > spec.max) { err(rowNo, key0, `${key0}: '${field}' is longer than ${spec.max} characters`); bad = true; }
          else fields[field] = text;
          break;
        case 'supplier':
          // As Suppliers spells it; a name they lack is kept as typed and settled below.
          fields[field] = current.suppliers?.get(numberKey(text))?.name ?? text;
          break;
        case 'amount': {
          const n = parseAmount(v);
          if (n === null) { err(rowNo, key0, `${key0}: '${field}' value '${text}' is not a number`); bad = true; }
          else fields[field] = Math.round(n * 100) / 100;
          break;
        }
        case 'date': {
          const d = parseDate(v);
          if (d === undefined) { err(rowNo, key0, `${key0}: '${field}' value '${text}' is not a date. Use YYYY-MM-DD.`); bad = true; }
          else fields[field] = d;
          break;
        }
        case 'month': {
          const d = parseDate(v);
          const m = /^\d{4}-\d{2}$/.test(text) ? text : d ? d.slice(0, 7) : null;
          if (!m || Number(m.slice(5)) < 1 || Number(m.slice(5)) > 12) { err(rowNo, key0, `${key0}: '${field}' value '${text}' is not a month. Use YYYY-MM.`); bad = true; }
          else fields[field] = m;
          break;
        }
        case 'expenseLine': {
          // Line codes are compared ignoring capitals and end spaces; the line keeps the spelling it has.
          const line = current.lines.get(numberKey(text));
          if (!line) { err(rowNo, key0, `${key0}: forecast line ${text} does not exist`, 'unknown_item'); bad = true; }
          else if (!current.expenseLines?.has(numberKey(text))) { err(rowNo, key0, `${key0}: forecast line ${line.code} is not an expense line`, 'invalid'); bad = true; }
          else fields[field] = line.code;
          break;
        }
        case 'workstream': {
          const team = current.teams?.get(listKey(text));
          if (!team) { err(rowNo, key0, `${key0}: ${text} is not a workstream with a team on the team plan`, 'unknown_item'); bad = true; }
          else fields[field] = team.name;
          break;
        }
        case 'unit': {
          // A cost row's unit is a value of the Units list, spelled as the list spells it.
          const u = current.units?.get(text.toLowerCase());
          if (!u) { err(rowNo, key0, `${key0}: '${text}' is not in the Units list. Add it on Program setup first.`, 'unknown_item'); bad = true; }
          else fields[field] = u.value;
          break;
        }
        case 'person':
        case 'position':
          // Settled together once the row is read: a name, and a position code where the name is on more than one.
          fields[field] = text;
          break;
        case 'rule': {
          const r = current.rules?.get(text.toLowerCase());
          if (!r) { err(rowNo, key0, `${key0}: there is no one-time cost called ${text}. Use: ${[...(current.rules?.values() ?? [])].map((x) => x.name).join(', ')}`, 'unknown_item'); bad = true; }
          else fields[field] = r.name;
          break;
        }
        case 'choice': {
          const alias = CHOICE_ALIASES[text.toLowerCase()];
          const match = spec.choices!.find((c) => c.toLowerCase() === text.toLowerCase() || c === alias);
          if (!match) { err(rowNo, key0, `${key0}: '${field}' value '${text}' is not one of ${spec.choices!.join(', ')}`); bad = true; }
          else fields[field] = match;
          break;
        }
        case 'line': {
          const line = current.lines.get(numberKey(text));
          if (!line) { err(rowNo, key0, `${key0}: forecast line ${text} does not exist`, 'unknown_item'); bad = true; }
          else fields[field] = line.code;
          break;
        }
        case 'po': {
          const po = current.pos.get(numberKey(text));
          if (!po) { err(rowNo, key0, `${key0}: purchase order ${text} does not exist`, 'unknown_item'); bad = true; }
          else fields[field] = po.poNumber;
          break;
        }
      }
    }
    if (!bad && kind === 'client_commitments' && !fields.line === !fields.workstream) {
      err(rowNo, key0, `${key0}: give a line or a workstream, ${fields.line ? 'not both' : 'one of the two'}`);
      bad = true;
    }
    if (!bad && kind === 'one_time_costs') {
      const named = current.people?.get(String(fields.person).toLowerCase()) ?? [];
      const code = String(fields.position ?? '');
      const on = code ? named.filter((p) => numberKey(p.position) === numberKey(code)) : named;
      const positions = [...new Set(on.map((p) => p.position))];
      const problem = !named.length
        ? `no one called ${fields.person} is on the team plan`
        : !on.length
          ? `${named[0]!.name} is not on position ${code}. ${named.length === 1 ? 'Their position is' : 'Their positions are'} ${[...new Set(named.map((p) => p.position))].join(', ')}.`
          : positions.length > 1
            ? `${named[0]!.name} is on more than one position (${positions.join(', ')}). Map the position code too.`
            : on.length > 1
              ? `more than one person called ${named[0]!.name} is on ${positions[0]}. Rename one on the team plan first.`
              : '';
      if (problem) {
        err(rowNo, key0, `${key0}: ${problem}`, named.length && on.length ? 'invalid' : 'unknown_item');
        bad = true;
      } else Object.assign(fields, { person: on[0]!.name, position: on[0]!.position });
    }
    if (bad) { skipped++; continue; }
    const match = matchKey(kind, fields);
    const existing = current.existing.get(match);
    // A number the program has keeps the spelling it is stored with.
    if (existing && (kind === 'purchase_orders' || kind === 'supplier_invoices' || kind === 'client_commitments')) fields[keyField(kind)] = existing.fields[keyField(kind)] ?? null;
    const key = recordKey(kind, fields);
    const label = recordLabel(kind, fields, key);
    if (seen.has(match)) {
      err(rowNo, key, `${label} appears twice in the file (rows ${seen.get(match)} and ${rowNo})`, 'duplicate_code');
      skipped++;
      continue;
    }
    seen.set(match, rowNo);

    if (kind === 'client_commitments' && fields.line && current.expenseLines?.has(numberKey(String(fields.line))) && existing?.fields.line !== fields.line) {
      // A client invoice sits on a line that earns revenue. One already on an Expense line stays until it is moved.
      err(rowNo, key, `${label}: ${fields.line} is an Expense line, which earns no revenue. Use a Rate card or Fixed line.`);
      skipped++;
      continue;
    }

    if (kind === 'purchase_orders') {
      const name = String(fields.supplier ?? '');
      const known = current.suppliers?.get(numberKey(name));
      if (!name) {
        // An empty supplier never clears the one an order has.
        if (!existing) { err(rowNo, key, `${label}: a new purchase order needs a supplier`); skipped++; continue; }
        fields.supplier = existing.fields.supplier ?? '';
      } else if (known?.retired && existing?.fields.supplier !== known.name) {
        err(rowNo, key, `${label}: ${known.name} is retired. Restore it on Suppliers to use it on a purchase order.`);
        skipped++;
        continue;
      } else if (!known) {
        if (!current.maySuppliers) {
          warn(rowNo, key, `${label}: ${name} is not in Suppliers, and adding a supplier needs the right to maintain the catalog. This row is held back.`, 'unknown_item');
          skipped++;
          continue;
        }
        // The first spelling in the file is the one added.
        const first = newSuppliers.get(numberKey(name)) ?? name;
        newSuppliers.set(numberKey(name), first);
        fields.supplier = first;
      }
    }

    if (kind === 'supplier_invoices') {
      const po = current.pos.get(numberKey(String(fields.poNumber)))!;
      // One supplier's invoice number is entered once, whichever of its orders it is on.
      if (po.supplierId) {
        const owner = `${po.supplierId}|${numberKey(String(fields.invoiceNumber))}`;
        const other = [current.invoiceOwners?.get(owner), fileInvoiceOwners.get(owner)].find((n) => n !== undefined && numberKey(n) !== numberKey(po.poNumber));
        if (other) {
          err(rowNo, key, `${label}: this invoice number is already on ${other}, another order for the same supplier`, 'duplicate_code');
          skipped++;
          continue;
        }
        fileInvoiceOwners.set(owner, po.poNumber);
      }
      if (po.status === 'Cancelled') warn(rowNo, key, `${label}: the purchase order is cancelled`);
      invoicedInFile.set(String(fields.poNumber), (invoicedInFile.get(String(fields.poNumber)) ?? 0) + Number(fields.amount));
      if (!firstRow.has(String(fields.poNumber))) firstRow.set(String(fields.poNumber), rowNo);
    }

    if (!existing) {
      records.push({ key, action: 'create', id: null, version: null, fields, changed: [], before: {}, row: rowNo });
      continue;
    }
    // Only fields the file supplies can change an existing record.
    const supplied = Object.keys(specs).filter((f) => mapping.columns[f] || mapping.defaults[f] !== undefined);
    const changed = supplied.filter((f) => existing.fields[f] !== fields[f]);
    if (!changed.length) { unchanged++; continue; }
    // An update writes only the fields the file supplies, so values entered by hand elsewhere stay.
    const update = Object.fromEntries(supplied.map((f): [string, Value] => [f, fields[f] ?? null]));
    if (kind === 'supplier_invoices') update.poNumber = fields.poNumber ?? null;
    if (kind === 'one_time_costs') Object.assign(update, { person: fields.person ?? null, position: fields.position ?? null, rule: fields.rule ?? null });
    records.push({ key, action: 'update', id: existing.id, version: existing.version, fields: update, changed, before: Object.fromEntries(changed.map((f): [string, Value] => [f, existing.fields[f] ?? null])), row: rowNo });
    log.push({ level: 'info', type: 'changed', sheet: mapping.sheet, row: rowNo, code: key, message: `${label}: ${changed.map((f) => `${f} ${existing.fields[f] ?? '–'} → ${fields[f] ?? '–'}`).join(', ')}` });
  }

  // Invoiced beyond the PO's value, counting invoices already stored but not in this file.
  if (kind === 'supplier_invoices') {
    for (const [poNumber, inFile] of invoicedInFile) {
      const po = current.pos.get(numberKey(poNumber))!;
      const storedNotInFile = [...current.existing.entries()]
        .filter(([k]) => k.startsWith(`${numberKey(poNumber)}|`) && !seen.has(k))
        .reduce((s, [, e]) => s + Number(e.fields.amount), 0);
      const total = inFile + storedNotInFile;
      if (total > po.amount) warn(firstRow.get(poNumber)!, poNumber, `${poNumber} is invoiced ${fmt(total)} against a PO value of ${fmt(po.amount)}`, 'over_invoiced');
    }
  }
  for (const name of newSuppliers.values()) log.push({ level: 'info', type: 'new_supplier', sheet: mapping.sheet, row: null, code: name, message: `${name} is not in Suppliers. Loading adds it as a supplier.` });
  return finish();

  function finish(): RecordPlan {
    const created = records.filter((r) => r.action === 'create').length;
    const updated = records.length - created;
    return {
      kind,
      records,
      ...(kind === 'purchase_orders' ? { newSuppliers: [...newSuppliers.values()] } : {}),
      log,
      summary: {
        rowsRead, created, updated, unchanged, skipped,
        warnings: log.filter((l) => l.level === 'warning').length,
        errors: log.filter((l) => l.level === 'error').length,
        total: records.reduce((s, r) => s + recordValue(kind, r.fields), 0),
      },
    };
  }
}

// ------------------------------------------------------------- data access

const num = (v: string | null) => Number(v ?? 0);

export async function currentRecords(db: Db, programId: string, kind: Kind, o: { maySuppliers?: boolean } = {}): Promise<CurrentRecords> {
  const lineRows = await db.select({ id: forecastLines.id, code: forecastLines.code }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt)));
  const lines = new Map(lineRows.map((l) => [numberKey(l.code), l]));
  const codeOf = new Map(lineRows.map((l) => [l.id, l.code]));
  const existing: CurrentRecords['existing'] = new Map();
  const pos: CurrentRecords['pos'] = new Map();

  if (kind === 'expense_rows') {
    const expense = await db.select({ id: forecastLines.id, code: forecastLines.code }).from(forecastLines).where(and(eq(forecastLines.programId, programId), eq(forecastLines.model, 'Expense'), isNull(forecastLines.deletedAt)));
    const [rows, unitRows] = await Promise.all([
      readCostRows(db, programId),
      db.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'unit'), isNull(referenceItems.deletedAt))),
    ]);
    for (const r of rows) {
      const line = codeOf.get(r.lineId);
      if (!line) continue;
      const fields = { line, description: r.description, quantity: num(r.quantity), unit: r.unit, unitCost: num(r.unitCost), basis: r.basis, month: r.month, note: r.note };
      existing.set(recordKey(kind, fields), { id: r.id, version: r.version, fields });
    }
    return { lines, existing, pos, expenseLines: new Set(expense.map((l) => numberKey(l.code))), units: new Map(unitRows.map((u) => [u.value.trim().toLowerCase(), u])) };
  }
  if (kind === 'one_time_costs') {
    const peopleRows = await db
      .select({ id: teamPeople.id, name: teamPeople.name, position: teamPositions.code })
      .from(teamPeople)
      .innerJoin(teamPositions, eq(teamPositions.id, teamPeople.positionId))
      .where(and(eq(teamPeople.programId, programId), isNull(teamPeople.deletedAt)));
    // A Move leaves two records of the same name, one on each position.
    const people = new Map<string, { id: string; name: string; position: string }[]>();
    for (const x of peopleRows) {
      const k = x.name.trim().toLowerCase();
      people.set(k, [...(people.get(k) ?? []), { id: x.id, name: x.name.trim(), position: x.position }]);
    }
    const personOf = new Map(peopleRows.map((x) => [x.id, x]));
    const ruleRows = await db.select({ id: teamOneTimeRules.id, name: teamOneTimeRules.name }).from(teamOneTimeRules).where(and(eq(teamOneTimeRules.programId, programId), isNull(teamOneTimeRules.deletedAt)));
    const rules = new Map(ruleRows.map((r) => [r.name.trim().toLowerCase(), r]));
    const ruleOf = new Map(ruleRows.map((r) => [r.id, r.name]));
    const entries = await db.select().from(teamOneTimeEntries).where(and(eq(teamOneTimeEntries.programId, programId), isNull(teamOneTimeEntries.deletedAt)));
    for (const e of entries) {
      const person = personOf.get(e.personId);
      const rule = ruleOf.get(e.ruleId);
      if (!person || !rule) continue;
      const fields = { person: person.name.trim(), position: person.position, rule, override: e.amount === null ? null : num(e.amount), actual: e.actual === null ? null : num(e.actual), actualMonth: e.actualMonth, note: e.note };
      existing.set(recordKey(kind, fields), { id: e.id, version: e.version, fields });
    }
    return { lines, existing, pos, people, rules };
  }
  if (kind === 'client_commitments') {
    const [rows, expense, teamRows] = await Promise.all([
      db.select().from(clientCommitments).where(and(eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt))),
      db.select({ code: forecastLines.code }).from(forecastLines).where(and(eq(forecastLines.programId, programId), eq(forecastLines.model, 'Expense'), isNull(forecastLines.deletedAt))),
      db
        .select({ id: teamWorkstreams.id, name: referenceItems.value })
        .from(teamWorkstreams)
        .innerJoin(referenceItems, eq(referenceItems.id, teamWorkstreams.workstreamId))
        .where(and(eq(teamWorkstreams.programId, programId), isNull(teamWorkstreams.deletedAt))),
    ]);
    const teamName = new Map(teamRows.map((t) => [t.id, t.name]));
    // An invoice sits on a line or on a workstream's team.
    for (const c of rows) {
      existing.set(numberKey(c.reference), {
        id: c.id, version: c.version,
        fields: { reference: c.reference, line: c.lineId ? (codeOf.get(c.lineId) ?? '') : '', workstream: c.teamId ? (teamName.get(c.teamId) ?? '') : '', amount: num(c.amount), date: c.date, note: c.note },
      });
    }
    return { lines, existing, pos, expenseLines: new Set(expense.map((l) => numberKey(l.code))), teams: new Map(teamRows.map((t) => [listKey(t.name), t])) };
  } else {
    const poRows = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.programId, programId), isNull(purchaseOrders.deletedAt)));
    if (kind === 'purchase_orders') {
      const supplierOf = await supplierRefs(db, programId);
      for (const p of poRows) {
        existing.set(numberKey(p.poNumber), {
          id: p.id, version: p.version,
          fields: {
            poNumber: p.poNumber, line: codeOf.get(p.lineId) ?? '', amount: num(p.amount), supplier: (p.supplierId && supplierOf.get(p.supplierId)?.name) || '', description: p.description,
            status: p.status, sellValueCovered: num(p.sellValueCovered), issuedOn: p.issuedOn, note: p.note,
          },
        });
      }
      return { lines, existing, pos, suppliers: new Map([...supplierOf.values()].map((x) => [numberKey(x.name), x])), maySuppliers: !!o.maySuppliers };
    } else {
      const invoices = poRows.length
        ? await db.select().from(supplierInvoices).where(and(inArray(supplierInvoices.purchaseOrderId, poRows.map((p) => p.id)), isNull(supplierInvoices.deletedAt)))
        : [];
      const orderOf = new Map(poRows.map((p) => [p.id, p]));
      const invoiced = new Map<string, number>();
      const invoiceOwners = new Map<string, string>();
      for (const i of invoices) {
        const order = orderOf.get(i.purchaseOrderId)!;
        const poNumber = order.poNumber;
        invoiced.set(poNumber, (invoiced.get(poNumber) ?? 0) + num(i.amount));
        if (order.supplierId) invoiceOwners.set(`${order.supplierId}|${numberKey(i.invoiceNumber)}`, poNumber);
        existing.set(`${numberKey(poNumber)}|${numberKey(i.invoiceNumber)}`, { id: i.id, version: i.version, fields: { invoiceNumber: i.invoiceNumber, poNumber, amount: num(i.amount), invoicedOn: i.invoicedOn, note: i.note } });
      }
      for (const p of poRows) pos.set(numberKey(p.poNumber), { id: p.id, poNumber: p.poNumber, amount: num(p.amount), status: p.status, invoiced: invoiced.get(p.poNumber) ?? 0, supplierId: p.supplierId });
      return { lines, existing, pos, invoiceOwners };
    }
  }
  return { lines, existing, pos };
}

const TABLES = { purchase_orders: purchaseOrders, supplier_invoices: supplierInvoices, client_commitments: clientCommitments, expense_rows: expenseRows, one_time_costs: teamOneTimeEntries } as const;
const ENTITY = { purchase_orders: 'purchase_order', supplier_invoices: 'supplier_invoice', client_commitments: 'client_commitment', expense_rows: 'expense_row', one_time_costs: 'team_one_time_entry' } as const;

/** Column values for a planned record; for updates, only the fields it carries. */
function columnsFor(kind: Kind, f: Record<string, Value>, current: CurrentRecords): Record<string, unknown> {
  const s = (v: Value | undefined) => (v === null || v === undefined ? '' : String(v));
  const lineId = (v: Value) => current.lines.get(numberKey(s(v)))?.id;
  const map: Record<string, [string, (v: Value) => unknown]> =
    kind === 'purchase_orders'
      ? { poNumber: ['poNumber', s], line: ['lineId', (v) => lineId(v)], amount: ['amount', s], supplier: ['supplierId', (v) => current.suppliers?.get(numberKey(s(v)))?.id ?? null], description: ['description', s], status: ['status', s], sellValueCovered: ['sellValueCovered', s], issuedOn: ['issuedOn', (v) => v], note: ['note', s] }
      : kind === 'supplier_invoices'
        ? { poNumber: ['purchaseOrderId', (v) => current.pos.get(numberKey(s(v)))!.id], invoiceNumber: ['invoiceNumber', s], amount: ['amount', s], invoicedOn: ['invoicedOn', (v) => v], note: ['note', s] }
        : kind === 'client_commitments'
          ? { reference: ['reference', s], amount: ['amount', s], date: ['date', (v) => v], note: ['note', s] }
          : kind === 'expense_rows'
            ? { line: ['lineId', (v) => lineId(v)], description: ['description', s], quantity: ['quantity', s], unit: ['unitId', (v) => current.units?.get(s(v).trim().toLowerCase())?.id ?? null], unitCost: ['unitCost', s], basis: ['basis', s], month: ['month', (v) => v], note: ['note', s] }
            : {
                person: ['personId', (v) => current.people!.get(s(v).toLowerCase())!.find((p) => p.position === s(f.position))!.id],
                rule: ['ruleId', (v) => current.rules!.get(s(v).toLowerCase())!.id],
                override: ['amount', (v) => (v === null ? null : String(v))],
                actual: ['actual', (v) => (v === null ? null : String(v))],
                actualMonth: ['actualMonth', (v) => v],
                note: ['note', s],
              };
  const out: Record<string, unknown> = {};
  for (const [field, [column, convert]] of Object.entries(map)) if (field in f) out[column] = convert(f[field] ?? null);
  // A client invoice moves to the line or the team the file names, leaving the other.
  if (kind === 'client_commitments' && ('line' in f || 'workstream' in f)) {
    if (s(f.line)) Object.assign(out, { lineId: lineId(f.line ?? null), teamId: null });
    else if (s(f.workstream)) Object.assign(out, { lineId: null, teamId: current.teams?.get(listKey(s(f.workstream)))?.id ?? null });
  }
  // A typed unit cost from the file replaces an assumption the row was using.
  if (kind === 'expense_rows' && 'unitCost' in f) out.unitCostAssumptionId = null;
  return out;
}

/**
 * Writes the plan. Run inside a transaction, after re-planning against the
 * current data. Returns the ids written, for the audit trail.
 */
export async function applyRecordPlan(tx: Db, o: { programId: string; actorId: string; plan: RecordPlan; current: CurrentRecords }) {
  const { programId, actorId, plan, current } = o;
  const table = TABLES[plan.kind];
  const created: string[] = [];
  const updated: string[] = [];
  // Suppliers the file names that the program lacked join Suppliers first, each with its own entry in the audit trail.
  if (plan.kind === 'purchase_orders' && plan.newSuppliers?.length) {
    if (!current.maySuppliers) throw new Error('Adding suppliers needs the right to maintain the catalog');
    const ids = await suppliersByName(tx, programId, actorId, plan.newSuppliers);
    const all = await supplierRefs(tx, programId);
    current.suppliers = new Map([...ids].flatMap(([k, id]) => (all.has(id) ? [[k, all.get(id)!] as const] : [])));
  }
  for (const r of plan.records) {
    const values = columnsFor(plan.kind, r.fields, current);
    if (r.action === 'create') {
      // New cost rows go after the rows a line already has, in file order.
      const order = plan.kind === 'expense_rows' ? { sortOrder: current.existing.size + created.length + 1 } : {};
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [row] = await tx.insert(table as any).values({ ...values, ...order, programId, createdBy: actorId, updatedBy: actorId }).returning({ id: (table as typeof purchaseOrders).id });
      created.push(row!.id);
    } else {
      const t = table as typeof purchaseOrders;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [row] = await tx.update(t).set({ ...(values as any), version: sql`${t.version} + 1`, updatedAt: new Date(), updatedBy: actorId }).where(and(eq(t.id, r.id!), eq(t.version, r.version!))).returning({ id: t.id });
      if (!row) throw new Error(`Record ${r.key} changed during import`);
      updated.push(row.id);
    }
  }
  return { entity: ENTITY[plan.kind], created, updated, ...(plan.newSuppliers?.length ? { suppliersAdded: plan.newSuppliers } : {}) };
}
