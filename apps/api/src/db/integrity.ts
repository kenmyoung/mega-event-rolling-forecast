// The integrity check (pnpm db:check): counts what the database itself cannot
// check. Foreign keys hold every link, but a removed record is only marked
// (deleted_at), so a live record can still point at it; a link can reach a
// record of another program; and some rules span records. The expected answer
// is 0. It never blocks: it lists what it finds, so it can be put right.
//
// It runs after every database update, restore and import commit. System
// admins see a notice on the programs page while the count is above 0.

import { sql } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { IMPORT_KINDS, IMPORT_STATUSES, SNAPSHOT_KINDS } from '@rolling-forecast/domain';
import type { Db } from './client.js';
import * as schema from './schema.js';

export interface IntegrityFinding {
  key: string;
  /** What was found, in a sentence: "Quantity rows that link to a removed catalog item". */
  label: string;
  count: number;
  /** Up to EXAMPLES of the records, by table and id. */
  examples: { table: string; id: string }[];
}
export interface IntegrityReport {
  checkedAt: string;
  total: number;
  findings: IntegrityFinding[];
}

const EXAMPLES = 20;

/**
 * Records that keep history: they may name anything, removed or not, and are
 * never themselves a live record that points somewhere wrong.
 */
const HISTORY = new Set(['audit_events', 'rate_changes', 'snapshots', 'imports']);

/**
 * A table with no deleted_at of its own is live while the record it belongs to
 * is: a mix's components with the mix, a role's rights with the role.
 */
const BELONGS_TO: Record<string, string[]> = {
  mix_components: ['mix_id'],
  rate_day_prices: ['client_rate_id', 'supplier_rate_id'],
  role_rights: ['role_id'],
  supplier_assignment_shares: ['assignment_id'],
  team_one_time_rule_positions: ['rule_id'],
};

/**
 * Links that may point at a removed record on purpose. A removed parent takes
 * its parts with it from view, so a part need not be removed itself; a link
 * that records where something came from keeps naming it.
 */
const MAY_NAME_REMOVED = new Set([
  // Parts of a record: hidden with it.
  'assumptions.def_id', 'client_rates.item_id', 'supplier_rates.item_id', 'recipes.client_item_id', 'quantity_rows.line_id', 'expense_rows.line_id',
  'venue_windows.venue_id', 'supplier_invoices.purchase_order_id', 'contingency_drawdowns.risk_id', 'team_people.position_id', 'team_actuals.position_id',
  'team_actuals.person_id', 'team_one_time_entries.person_id', 'team_one_time_entries.rule_id',
  // Where a record came from.
  'quantity_rows.held_from', 'team_people.replaces_id', 'team_people.moved_from_id',
]);

const LABELS: Record<string, string> = {
  assumption_defs: 'Assumptions', assumptions: 'Assumption versions', catalog_items: 'Catalog items', client_commitments: 'Client invoices', client_rates: 'Client rates',
  contingency_drawdowns: 'Contingency drawdowns', day_types: 'Day types', expense_rows: 'Cost rows', forecast_lines: 'Forecast lines', holidays: 'Holidays',
  mix_components: 'Mix components', mix_profiles: 'Mixes', program_members: 'Program members', purchase_orders: 'Purchase orders', quantity_rows: 'Quantity rows',
  rate_day_prices: 'Day prices', recipes: 'Recipe lines', reference_items: 'List values', risks: 'Risks', role_rights: 'Role rights', roles: 'Roles', shifts: 'Shifts',
  supplier_assignment_shares: 'Supplier assignment shares', supplier_assignments: 'Supplier assignments', supplier_invoices: 'Supplier invoices',
  supplier_rates: 'Supplier quotes', suppliers: 'Suppliers', team_actuals: 'Payroll actuals', team_one_time_entries: "People's one-time costs",
  team_one_time_rule_positions: 'One-time cost position picks', team_one_time_rules: 'One-time costs', team_people: 'People', team_positions: 'Team positions',
  team_workstreams: 'Workstream teams', venue_windows: 'Venue windows', venues: 'Venues', programs: 'Programs', users: 'Users', rate_changes: 'Recorded rate changes',
};
const SINGULAR: Record<string, string> = { mix_profiles: 'mix', team_people: 'person', assumptions: 'assumption version' };
const one = (table: string) => SINGULAR[table] ?? (LABELS[table] ?? table).replace(/s$/, '').toLowerCase();
const a = (table: string) => `${/^[aeiou]/.test(one(table)) ? 'an' : 'a'} ${one(table)}`;

interface Check {
  key: string;
  label: string;
  table: string;
  /** Selects the ids of the records it finds, as "id". */
  query: string;
}

/** The checks that follow from the schema: live records pointing at removed ones, and links across programs. */
export function linkChecks(): Check[] {
  const tables = (Object.values(schema) as unknown[]).filter((t): t is PgTable => t instanceof PgTable).map((t) => getTableConfig(t));
  const soft = new Set(tables.filter((c) => c.columns.some((x) => x.name === 'deleted_at')).map((c) => c.name));
  const scoped = new Set(tables.filter((c) => c.columns.some((x) => x.name === 'program_id')).map((c) => c.name));
  const checks: Check[] = [];
  for (const c of tables) {
    if (HISTORY.has(c.name)) continue;
    if (!c.columns.some((x) => x.name === 'id')) continue;
    // Where a record is live: its own deleted_at, or the record it belongs to.
    const owners = BELONGS_TO[c.name] ?? [];
    const ownerJoins = owners.map((col) => {
      const fk = c.foreignKeys.find((f) => f.reference().columns.length === 1 && f.reference().columns[0]!.name === col)!;
      return { col, table: getTableConfig(fk.reference().foreignTable).name };
    });
    const live = soft.has(c.name)
      ? 't.deleted_at is null'
      : ownerJoins.length
        ? `(${ownerJoins.map((o) => `exists (select 1 from "${o.table}" o where o.id = t."${o.col}" and o.deleted_at is null)`).join(' or ')})`
        : 'true';
    for (const fk of c.foreignKeys) {
      const ref = fk.reference();
      const target = getTableConfig(ref.foreignTable).name;
      const cols = ref.columns.map((x) => x.name);
      const on = cols.map((col, i) => `r."${ref.foreignColumns[i]!.name}" = t."${col}"`).join(' and ');
      const name = `${c.name}.${cols.filter((x) => x !== 'program_id').join('+')}`;
      if (target === 'programs' || target === 'users' || owners.includes(cols[0]!)) continue;
      if (soft.has(target) && !MAY_NAME_REMOVED.has(name)) {
        checks.push({
          key: `removed:${name}`,
          label: `${LABELS[c.name] ?? c.name} that link to a removed ${one(target)} (${cols.filter((x) => x !== 'program_id').join(', ')})`,
          table: c.name,
          query: `select t.id from "${c.name}" t join "${target}" r on ${on} where ${live} and r.deleted_at is not null`,
        });
      }
      if (scoped.has(c.name) && scoped.has(target) && !cols.includes('program_id')) {
        checks.push({
          key: `program:${name}`,
          label: `${LABELS[c.name] ?? c.name} that link to ${a(target)} of another program (${cols.join(', ')})`,
          table: c.name,
          query: `select t.id from "${c.name}" t join "${target}" r on ${on} where r.program_id <> t.program_id`,
        });
      }
    }
  }
  return checks;
}

const list = (values: readonly string[]) => values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ');

/** Rules that span records, which no single check constraint can hold. */
export const RULE_CHECKS: Check[] = [
  {
    key: 'person-replaces-other-position',
    label: 'People who replace someone on another position',
    table: 'team_people',
    query: `select p.id from team_people p join team_people r on r.id = p.replaces_id where p.deleted_at is null and r.position_id <> p.position_id`,
  },
  {
    key: 'position-without-team',
    label: 'Team positions whose workstream has no live team on the team plan',
    table: 'team_positions',
    query: `select p.id from team_positions p where p.deleted_at is null
      and not exists (select 1 from team_workstreams w where w.workstream_id = p.workstream_id and w.program_id = p.program_id and w.deleted_at is null)`,
  },
  {
    key: 'approved-copy-removed-item',
    label: "Team positions whose approved copy names a removed or missing charge-out role",
    table: 'team_positions',
    query: `select p.id from team_positions p where p.deleted_at is null and p.approved->>'roleItemId' is not null
      and not exists (select 1 from catalog_items i where i.id::text = p.approved->>'roleItemId' and i.deleted_at is null and i.program_id = p.program_id)`,
  },
  {
    key: 'approved-copy-without-revision',
    label: 'Team positions that keep an approved copy while their team has no revision open',
    table: 'team_positions',
    query: `select p.id from team_positions p where p.deleted_at is null and p.approved is not null
      and not exists (select 1 from team_workstreams w where w.workstream_id = p.workstream_id and w.program_id = p.program_id and w.deleted_at is null and w.revision is not null)`,
  },
  {
    key: 'held-rows-without-revision',
    label: 'Quantity rows held as approved on a line with no revision open',
    table: 'quantity_rows',
    query: `select q.id from quantity_rows q join forecast_lines l on l.id = q.line_id where q.deleted_at is null and l.deleted_at is null and q.held and l.revision is null`,
  },
  {
    key: 'row-window-other-venue',
    label: "Quantity rows placed on a window of another venue than their line's",
    table: 'quantity_rows',
    query: `select q.id from quantity_rows q join forecast_lines l on l.id = q.line_id join venue_windows w on w.id = q.window_id
      where q.deleted_at is null and l.deleted_at is null and w.venue_id <> l.venue_id`,
  },
  {
    key: 'invoice-on-expense-line',
    label: 'Client invoices on an Expense line, which earns no revenue',
    table: 'client_commitments',
    query: `select c.id from client_commitments c join forecast_lines l on l.id = c.line_id where c.deleted_at is null and l.deleted_at is null and l.model = 'Expense'`,
  },
  {
    key: 'import-outside-lists',
    label: 'Imports whose kind or status is not in its system list',
    table: 'imports',
    query: `select id from imports where kind not in (${list(IMPORT_KINDS)}) or status not in (${list(IMPORT_STATUSES)})`,
  },
  {
    key: 'snapshot-outside-lists',
    label: 'Snapshots whose kind is not in its system list, or month-end snapshots without a YYYY-MM month',
    table: 'snapshots',
    query: `select id from snapshots where kind not in (${list(SNAPSHOT_KINDS)}) or (kind = 'month_end' and (period is null or period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'))`,
  },
];

/** Runs every check. Reads only. */
export async function integrityCheck(db: Db): Promise<IntegrityReport> {
  const findings: IntegrityFinding[] = [];
  for (const c of [...linkChecks(), ...RULE_CHECKS]) {
    const rows = (await db.execute(sql.raw(`${c.query} order by 1 limit 1000`))).rows as { id: string }[];
    if (!rows.length) continue;
    const n = rows.length < 1000 ? rows.length : ((await db.execute(sql.raw(`select count(*)::int as n from (${c.query}) x`))).rows as { n: number }[])[0]!.n;
    findings.push({ key: c.key, label: c.label, count: n, examples: rows.slice(0, EXAMPLES).map((r) => ({ table: c.table, id: String(r.id) })) });
  }
  return { checkedAt: new Date().toISOString(), total: findings.reduce((s, f) => s + f.count, 0), findings };
}

/** The report as lines of text, for the command line and the import load log. */
export function describeReport(r: IntegrityReport): string[] {
  if (!r.total) return ['Integrity check: nothing to put right.'];
  return [
    `Integrity check: ${r.total} ${r.total === 1 ? 'record needs' : 'records need'} putting right.`,
    ...r.findings.flatMap((f) => [`  ${f.label}: ${f.count}`, ...f.examples.map((e) => `    ${e.table} ${e.id}`), ...(f.count > f.examples.length ? [`    and ${f.count - f.examples.length} more`] : [])]),
  ];
}
