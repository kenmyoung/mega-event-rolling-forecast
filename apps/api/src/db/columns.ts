// What every column of the database is. Each is one of:
//   key        the record's own id
//   link       a foreign key to another table's record
//   list       a system list or a rule the database checks (a check constraint)
//   value      a number, date, flag or time, or text and JSON listed below as typed or worked out
//   exception  kept as it is on purpose, for a reason given below
//
// A text, JSON or id column that is none of these fails the schema guard test
// (test/schema-guard.test.ts), so a new column cannot copy a list value or name a
// record by text without someone deciding that is right. docs/DATA_DICTIONARY.md
// is generated from this (pnpm db:dictionary).

import { getTableConfig, PgDialect, PgTable, type PgColumn } from 'drizzle-orm/pg-core';
import * as schema from './schema.js';

/** Text and JSON that people type, or that the app works out: names, codes, numbers people quote, notes, dates and months held as text. */
export const VALUE_COLUMNS: Record<string, readonly string[]> = {
  assumption_defs: ['key', 'description'],
  assumptions: ['note'],
  catalog_items: ['code', 'description', 'variant'],
  client_commitments: ['reference', 'note'],
  client_rates: ['rental'],
  contingency_drawdowns: ['number', 'note', 'decision_note'],
  day_types: ['name', 'weekdays'],
  expense_rows: ['description', 'month', 'note'],
  forecast_lines: ['code', 'description', 'start_month', 'end_month', 'note'],
  holidays: ['name'],
  imports: ['file_name', 'sha256'],
  mix_profiles: ['code', 'description'],
  programs: ['code', 'name', 'client', 'currency'],
  purchase_orders: ['po_number', 'description', 'note'],
  quantity_rows: ['daily', 'note'],
  rate_changes: ['note'],
  reference_items: ['value'],
  risks: ['code', 'title', 'trigger', 'response'],
  roles: ['name'],
  shifts: ['name'],
  snapshots: ['label', 'period'],
  supplier_invoices: ['invoice_number', 'note'],
  supplier_rates: ['rental', 'reference'],
  suppliers: ['name', 'description', 'address'],
  team_actuals: ['month', 'source'],
  team_one_time_entries: ['actual_month', 'note'],
  team_one_time_rules: ['name', 'note'],
  team_people: ['name', 'start_date', 'end_date', 'note'],
  team_positions: ['code', 'title', 'bonus_month', 'uncharged_windows', 'weeks', 'open_seats_from', 'note'],
  users: ['email', 'display_name', 'external_id'],
  venue_windows: ['label'],
  venues: ['code', 'name', 'address_line1', 'address_line2', 'city', 'region', 'postal_code', 'country', 'contact_name', 'contact_phone', 'contact_email'],
};
/** Columns every record that can be removed carries. */
const RECORD_KEEPING = ['delete_reason'];

/** The short, named list of columns kept as they are on purpose. */
export const EXCEPTIONS: Record<string, { group: string; why: string }> = {
  'audit_events.entity': { group: 'Audit trail', why: 'Names what changed; the trail outlives the records it names.' },
  'audit_events.entity_id': { group: 'Audit trail', why: 'The changed record’s id, of any table, so it is not a link.' },
  'audit_events.action': { group: 'Audit trail', why: 'What was done, as the app recorded it.' },
  'audit_events.before': { group: 'Audit trail', why: 'The record’s fields before the change.' },
  'audit_events.after': { group: 'Audit trail', why: 'The record’s fields after the change.' },
  'rate_changes.kind': { group: 'Audit trail', why: 'What a recorded rate change was, as the app recorded it.' },
  'rate_changes.detail': { group: 'Audit trail', why: 'What a recorded rate change held.' },
  'snapshots.input': { group: 'Snapshot copies', why: 'The forecast’s input as it was, frozen with its names.' },
  'snapshots.result': { group: 'Snapshot copies', why: 'The forecast’s result as it was, frozen with its names.' },
  'snapshots.links': { group: 'Snapshot copies', why: 'Each line’s workstream and venue ids when the snapshot was taken, for comparing by link.' },
  'imports.sheets': { group: 'Import file contents', why: 'The uploaded file’s cells, as read.' },
  'imports.mapping': { group: 'Import file contents', why: 'The column layout used to read the file; its names are matched at preview.' },
  'imports.plan': { group: 'Import file contents', why: 'The previewed changes and the load log.' },
  'quantity_rows.legacy_code': { group: 'Codes kept from old data', why: 'A code typed before rows linked to the catalog that names no item.' },
  'team_positions.legacy_role_code': { group: 'Codes kept from old data', why: 'A charge-out role typed before it was a link that names no item.' },
  'day_types.legacy_code': { group: 'Codes kept from old data', why: 'The code a day type had before it was a record, so saved import layouts still find it.' },
  'shifts.legacy_code': { group: 'Codes kept from old data', why: 'The code a shift had before it was a record, so saved import layouts still find it.' },
  'team_positions.approved': { group: 'Approved copies', why: 'What the client approved, kept while a revision is open. pnpm db:check checks the role it names.' },
};

export type ColumnKind = 'key' | 'link' | 'list' | 'value' | 'exception';
export interface ColumnInfo {
  name: string;
  type: string;
  required: boolean;
  kind: ColumnKind;
  /** For a link: the table it links to. For a list: its values, where the check names them. For an exception: its group and reason. */
  detail: string;
}
export interface TableInfo {
  name: string;
  columns: ColumnInfo[];
  primaryKey: string[];
  unique: string[];
  checks: string[];
}

const dialect = new PgDialect();
const PLAIN = new Set(['PgNumeric', 'PgInteger', 'PgBoolean', 'PgTimestamp', 'PgDate', 'PgDateString', 'PgSerial', 'PgBigInt53', 'PgDoublePrecision', 'PgReal']);

export const allTables = () => (Object.values(schema) as unknown[]).filter((t): t is PgTable => t instanceof PgTable).map((t) => getTableConfig(t)).sort((a, b) => a.name.localeCompare(b.name));

/** The values a check names for a column: `"col" in ('a', 'b')` and `"col" = 'a'`. */
function listedValues(checks: string[], column: string): string[] | null {
  const found: string[] = [];
  let checked = false;
  for (const s of checks) {
    for (const m of s.matchAll(new RegExp(`"${column}" in \\(([^)]*)\\)`, 'g'))) {
      checked = true;
      found.push(...[...m[1]!.matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1]!.replace(/''/g, "'")));
    }
    for (const m of s.matchAll(new RegExp(`"${column}" = '((?:[^']|'')*)'`, 'g'))) {
      checked = true;
      found.push(m[1]!.replace(/''/g, "'"));
    }
  }
  return checked ? [...new Set(found)] : null;
}

/** Every table and column with its kind. Throws on a column it cannot place, naming it. */
export function describeSchema(): { tables: TableInfo[]; unplaced: string[]; stale: string[] } {
  const unplaced: string[] = [];
  const used = new Set<string>();
  const tables = allTables().map((c): TableInfo => {
    const checks = c.checks.map((ch) => dialect.sqlToQuery(ch.value).sql);
    const linkOf = new Map<string, string>();
    for (const fk of c.foreignKeys) {
      const ref = fk.reference();
      const target = getTableConfig(ref.foreignTable).name;
      for (const col of ref.columns) linkOf.set(col.name, linkOf.has(col.name) && col.name === 'program_id' ? linkOf.get(col.name)! : target);
    }
    const pk = c.primaryKeys.length ? c.primaryKeys[0]!.columns.map((x) => x.name) : c.columns.filter((x) => x.primary).map((x) => x.name);
    const columns = c.columns.map((col: PgColumn): ColumnInfo => {
      const id = `${c.name}.${col.name}`;
      const base = { name: col.name, type: col.getSQLType(), required: col.notNull };
      const exception = EXCEPTIONS[id];
      const asValue = (VALUE_COLUMNS[c.name] ?? []).includes(col.name);
      if (exception) used.add(id);
      if (asValue) used.add(id);
      if (col.primary && col.name === 'id') return { ...base, kind: 'key', detail: '' };
      if (linkOf.has(col.name)) return { ...base, kind: 'link', detail: linkOf.get(col.name)! };
      const listed = listedValues(checks, col.name);
      if (listed && !asValue && !exception) return { ...base, kind: 'list', detail: listed.join(', ') };
      if (exception) return { ...base, kind: 'exception', detail: `${exception.group}: ${exception.why}` };
      if (asValue || PLAIN.has(col.columnType) || RECORD_KEEPING.includes(col.name)) return { ...base, kind: 'value', detail: '' };
      unplaced.push(`${id} (${col.getSQLType()})`);
      return { ...base, kind: 'value', detail: '' };
    });
    const unique = c.indexes.filter((i) => i.config.unique).map((i) => i.config.name ?? '').filter(Boolean).sort();
    return { name: c.name, columns, primaryKey: pk, unique, checks: c.checks.map((ch) => ch.name).sort() };
  });
  const stale = [...Object.entries(VALUE_COLUMNS).flatMap(([t, cols]) => cols.map((col) => `${t}.${col}`)), ...Object.keys(EXCEPTIONS)].filter((id) => !used.has(id));
  return { tables, unplaced, stale };
}
