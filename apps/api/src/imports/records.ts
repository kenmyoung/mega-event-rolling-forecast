// Plans a tabular import of purchase orders, supplier invoices or client
// commitments from a finance-system export (CMT-03, INT-02). The column
// layout comes from a mapping, so a new export format needs a new mapping,
// not new code.
//
// Rows are matched to existing records by their number (PO number, invoice
// number within its PO, commitment reference): new numbers are created,
// changed ones are updated, identical ones are left alone. Records missing
// from the file are not touched; an export does not have to be complete.

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { COMMITMENT_TYPES, PO_STATUSES, type RecordImportMapping } from '@rolling-forecast/domain';
import type { Db } from '../db/client.js';
import { clientCommitments, forecastLines, purchaseOrders, supplierInvoices } from '../db/schema.js';
import type { LogEntry } from './rate-card.js';
import { columnIndex, type Cell, type Sheet } from './workbook.js';

type Kind = RecordImportMapping['kind'];
type Value = string | number | null;

interface FieldSpec {
  type: 'text' | 'amount' | 'date' | 'line' | 'po' | 'choice';
  required?: boolean;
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
    supplier: { type: 'text', fallback: '' },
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
    line: { type: 'line', required: true },
    type: { type: 'choice', required: true, choices: COMMITMENT_TYPES },
    amount: { type: 'amount', required: true },
    date: { type: 'date', fallback: null },
    note: { type: 'text', fallback: '' },
  },
};

export interface CurrentRecords {
  /** Line code → line id. */
  lines: Map<string, string>;
  /** Existing records by key, with their comparable fields. */
  existing: Map<string, { id: string; version: number; fields: Record<string, Value> }>;
  /** PO number → { id, amount, status, invoiced } (invoices only). */
  pos: Map<string, { id: string; amount: number; status: string; invoiced: number }>;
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
  log: LogEntry[];
  summary: { rowsRead: number; created: number; updated: number; unchanged: number; skipped: number; warnings: number; errors: number; total: number };
}

const keyField = (kind: Kind) => Object.keys(RECORD_FIELDS[kind])[0]!;
const recordKey = (kind: Kind, f: Record<string, Value>) => (kind === 'supplier_invoices' ? `${f.poNumber}|${f.invoiceNumber}` : String(f[keyField(kind)]));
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

export function planRecords(sheets: Sheet[], mapping: RecordImportMapping, current: CurrentRecords): RecordPlan {
  const { kind } = mapping;
  const specs = RECORD_FIELDS[kind];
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
  if (!sheet || log.some((l) => l.level === 'error')) return finish();

  const seen = new Map<string, number>();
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
          fields[field] = text;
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
        case 'choice': {
          const match = spec.choices!.find((c) => c.toLowerCase() === text.toLowerCase());
          if (!match) { err(rowNo, key0, `${key0}: '${field}' value '${text}' is not one of ${spec.choices!.join(', ')}`); bad = true; }
          else fields[field] = match;
          break;
        }
        case 'line':
          if (!current.lines.has(text)) { err(rowNo, key0, `${key0}: forecast line ${text} does not exist`, 'unknown_item'); bad = true; }
          else fields[field] = text;
          break;
        case 'po':
          if (!current.pos.has(text)) { err(rowNo, key0, `${key0}: purchase order ${text} does not exist`, 'unknown_item'); bad = true; }
          else fields[field] = text;
          break;
      }
    }
    if (bad) { skipped++; continue; }
    const key = recordKey(kind, fields);
    const label = kind === 'supplier_invoices' ? `${fields.invoiceNumber} on ${fields.poNumber}` : key;
    if (seen.has(key)) {
      err(rowNo, key, `${label} appears twice in the file (rows ${seen.get(key)} and ${rowNo})`, 'duplicate_code');
      skipped++;
      continue;
    }
    seen.set(key, rowNo);

    if (kind === 'supplier_invoices') {
      const po = current.pos.get(String(fields.poNumber))!;
      if (po.status === 'Cancelled') warn(rowNo, key, `${label}: the purchase order is cancelled`);
      invoicedInFile.set(String(fields.poNumber), (invoicedInFile.get(String(fields.poNumber)) ?? 0) + Number(fields.amount));
      if (!firstRow.has(String(fields.poNumber))) firstRow.set(String(fields.poNumber), rowNo);
    }

    const existing = current.existing.get(key);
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
    records.push({ key, action: 'update', id: existing.id, version: existing.version, fields: update, changed, before: Object.fromEntries(changed.map((f): [string, Value] => [f, existing.fields[f] ?? null])), row: rowNo });
    log.push({ level: 'info', type: 'changed', sheet: mapping.sheet, row: rowNo, code: key, message: `${label}: ${changed.map((f) => `${f} ${existing.fields[f] ?? '–'} → ${fields[f] ?? '–'}`).join(', ')}` });
  }

  // Invoiced beyond the PO's value, counting invoices already stored but not in this file.
  if (kind === 'supplier_invoices') {
    for (const [poNumber, inFile] of invoicedInFile) {
      const po = current.pos.get(poNumber)!;
      const storedNotInFile = [...current.existing.entries()]
        .filter(([k]) => k.startsWith(`${poNumber}|`) && !seen.has(k))
        .reduce((s, [, e]) => s + Number(e.fields.amount), 0);
      const total = inFile + storedNotInFile;
      if (total > po.amount) warn(firstRow.get(poNumber)!, poNumber, `${poNumber} is invoiced ${fmt(total)} against a PO value of ${fmt(po.amount)}`, 'over_invoiced');
    }
  }
  return finish();

  function finish(): RecordPlan {
    const created = records.filter((r) => r.action === 'create').length;
    const updated = records.length - created;
    return {
      kind,
      records,
      log,
      summary: {
        rowsRead, created, updated, unchanged, skipped,
        warnings: log.filter((l) => l.level === 'warning').length,
        errors: log.filter((l) => l.level === 'error').length,
        total: records.reduce((s, r) => s + Number(r.fields.amount ?? 0), 0),
      },
    };
  }
}

// ------------------------------------------------------------- data access

const num = (v: string | null) => Number(v ?? 0);

export async function currentRecords(db: Db, programId: string, kind: Kind): Promise<CurrentRecords> {
  const lineRows = await db.select({ id: forecastLines.id, code: forecastLines.code }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt)));
  const lines = new Map(lineRows.map((l) => [l.code, l.id]));
  const codeOf = new Map(lineRows.map((l) => [l.id, l.code]));
  const existing: CurrentRecords['existing'] = new Map();
  const pos: CurrentRecords['pos'] = new Map();

  if (kind === 'client_commitments') {
    const rows = await db.select().from(clientCommitments).where(and(eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt)));
    for (const c of rows) {
      existing.set(c.reference, { id: c.id, version: c.version, fields: { reference: c.reference, line: codeOf.get(c.lineId) ?? '', type: c.type, amount: num(c.amount), date: c.date, note: c.note } });
    }
  } else {
    const poRows = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.programId, programId), isNull(purchaseOrders.deletedAt)));
    if (kind === 'purchase_orders') {
      for (const p of poRows) {
        existing.set(p.poNumber, {
          id: p.id, version: p.version,
          fields: { poNumber: p.poNumber, line: codeOf.get(p.lineId) ?? '', amount: num(p.amount), supplier: p.supplier, status: p.status, sellValueCovered: num(p.sellValueCovered), issuedOn: p.issuedOn, note: p.note },
        });
      }
    } else {
      const invoices = poRows.length
        ? await db.select().from(supplierInvoices).where(and(inArray(supplierInvoices.purchaseOrderId, poRows.map((p) => p.id)), isNull(supplierInvoices.deletedAt)))
        : [];
      const numberOf = new Map(poRows.map((p) => [p.id, p.poNumber]));
      const invoiced = new Map<string, number>();
      for (const i of invoices) {
        const poNumber = numberOf.get(i.purchaseOrderId)!;
        invoiced.set(poNumber, (invoiced.get(poNumber) ?? 0) + num(i.amount));
        existing.set(`${poNumber}|${i.invoiceNumber}`, { id: i.id, version: i.version, fields: { invoiceNumber: i.invoiceNumber, poNumber, amount: num(i.amount), invoicedOn: i.invoicedOn, note: i.note } });
      }
      for (const p of poRows) pos.set(p.poNumber, { id: p.id, amount: num(p.amount), status: p.status, invoiced: invoiced.get(p.poNumber) ?? 0 });
    }
  }
  return { lines, existing, pos };
}

const TABLES = { purchase_orders: purchaseOrders, supplier_invoices: supplierInvoices, client_commitments: clientCommitments } as const;
const ENTITY = { purchase_orders: 'purchase_order', supplier_invoices: 'supplier_invoice', client_commitments: 'client_commitment' } as const;

/** Column values for a planned record; for updates, only the fields it carries. */
function columnsFor(kind: Kind, f: Record<string, Value>, current: CurrentRecords): Record<string, unknown> {
  const s = (v: Value | undefined) => (v === null || v === undefined ? '' : String(v));
  const map: Record<string, [string, (v: Value) => unknown]> =
    kind === 'purchase_orders'
      ? { poNumber: ['poNumber', s], line: ['lineId', (v) => current.lines.get(s(v))], amount: ['amount', s], supplier: ['supplier', s], status: ['status', s], sellValueCovered: ['sellValueCovered', s], issuedOn: ['issuedOn', (v) => v], note: ['note', s] }
      : kind === 'supplier_invoices'
        ? { poNumber: ['purchaseOrderId', (v) => current.pos.get(s(v))!.id], invoiceNumber: ['invoiceNumber', s], amount: ['amount', s], invoicedOn: ['invoicedOn', (v) => v], note: ['note', s] }
        : { reference: ['reference', s], line: ['lineId', (v) => current.lines.get(s(v))], type: ['type', s], amount: ['amount', s], date: ['date', (v) => v], note: ['note', s] };
  const out: Record<string, unknown> = {};
  for (const [field, [column, convert]] of Object.entries(map)) if (field in f) out[column] = convert(f[field] ?? null);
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
  for (const r of plan.records) {
    const values = columnsFor(plan.kind, r.fields, current);
    if (r.action === 'create') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [row] = await tx.insert(table as any).values({ ...values, programId, createdBy: actorId, updatedBy: actorId }).returning({ id: (table as typeof purchaseOrders).id });
      created.push(row!.id);
    } else {
      const t = table as typeof purchaseOrders;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [row] = await tx.update(t).set({ ...(values as any), version: sql`${t.version} + 1`, updatedAt: new Date(), updatedBy: actorId }).where(and(eq(t.id, r.id!), eq(t.version, r.version!))).returning({ id: t.id });
      if (!row) throw new Error(`Record ${r.key} changed during import`);
      updated.push(row.id);
    }
  }
  return { entity: ENTITY[plan.kind], created, updated };
}
