// Data protection: every release's database, loaded at the schema it had,
// must survive all later migrations with its data intact and the app working.
// Fixtures live in test-data/upgrade (one per release, never edited).

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it } from 'vitest';
import { dayRatesProblem, QUANTITY_TIERS, STARTER_BANDS, STARTER_ROLES } from '@rolling-forecast/domain';
import { readBands } from '../src/access.js';
import { buildApp } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { seedDemo } from '../src/db/seed.js';
import { legacyPriceKeys, readDayPrices, readDaySettings } from '../src/rates/day-rates.js';
import { FIXTURES, load, MIGRATIONS, migrationsUpTo, tableNames, type Fixture } from './upgrade/fixture.js';

const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string }[] };
const fixtures = readdirSync(FIXTURES)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(FIXTURES, f), 'utf8')) as Fixture);

describe('upgrade fixtures', () => {
  it('exist for at least one release', () => expect(fixtures.length).toBeGreaterThan(0));
});

describe.each(fixtures.map((f) => [f.version, f] as const))('upgrading a v%s database', (_v, fixture) => {
  it('finds every migration it ran unchanged in the repository', () => {
    // Editing a migration that has shipped would leave existing databases on the old version of it.
    fixture.migrations.forEach((m, i) => {
      const entry = journal.entries[i];
      expect(entry, `migration ${i} was removed`).toBeDefined();
      const hash = createHash('sha256').update(readFileSync(join(MIGRATIONS, `${entry!.tag}.sql`), 'utf8')).digest('hex');
      expect(hash, `${entry!.tag}.sql changed after it shipped in v${fixture.version}. Add a new migration instead.`).toBe(m.hash);
    });
  });

  it('keeps every row through all later migrations, and the app works on it', async () => {
    const client = new PGlite();
    const db = drizzle(client, { schema }) as unknown as Db;
    const old = migrationsUpTo(fixture.migrations.length);
    try {
      await migrate(db as any, { migrationsFolder: old.folder });
    } finally {
      old.cleanup();
    }
    await load(client, fixture);
    await migrate(db as any, { migrationsFolder: MIGRATIONS });

    const tables = new Set(await tableNames(client));
    for (const [t, rows] of Object.entries(fixture.tables)) {
      expect(tables.has(t), `table ${t} was dropped`).toBe(true);
      const ids = rows.map((r) => r.id).filter((x) => x !== undefined);
      const n = (await client.query<{ n: number }>(`select count(*)::int as n from public."${t}"`)).rows[0]!.n;
      // A list gains the units and disciplines its items named and it lacked; no other table grows on upgrade.
      if (t === 'reference_items') expect(n, `rows in ${t}`).toBeGreaterThanOrEqual(rows.length);
      else expect(n, `rows in ${t}`).toBe(rows.length);
      if (ids.length) {
        const kept = (await client.query<{ n: number }>(`select count(*)::int as n from public."${t}" where id::text = any($1)`, [ids.map(String)])).rows[0]!.n;
        expect(kept, `ids kept in ${t}`).toBe(ids.length);
      }
    }

    // Venue phase dates became windows, and the managers carried over (v0.3.0).
    for (const v of fixture.tables.venues as { id: string; phase_dates?: Record<string, string>; cluster_manager_id?: string | null; installation_manager_id?: string | null }[]) {
      const [now] = (await client.query<{ windows: { label: string; start: string; end: string }[]; owner_id: string | null; install_manager_id: string | null }>('select windows, owner_id, install_manager_id from venues where id = $1', [v.id])).rows;
      if (v.cluster_manager_id !== undefined) expect(now!.owner_id).toBe(v.cluster_manager_id);
      if (v.installation_manager_id !== undefined) expect(now!.install_manager_id).toBe(v.installation_manager_id);
      const d = v.phase_dates ?? {};
      if (d.exclusiveUseStart && d.installStart && d.derigEnd) {
        expect(now!.windows[0]).toMatchObject({ label: 'Exclusive use', start: d.exclusiveUseStart, end: expect.any(String) });
        expect(now!.windows[0]!.end < d.installStart).toBe(true);
        expect(now!.windows.at(-1)!.end).toBe(d.derigEnd);
      }
    }

    // Roles became the program's own rows, and every member kept the rights their role carried.
    const ROLE_NAMES: Record<string, string> = {
      steering_committee: 'Steering Committee', program_director: 'Program Director', finance_lead: 'Finance / Commercial lead', area_manager: 'Production / Install / Logistics manager',
      venue_cluster_manager: 'Venue Owner', installation_manager: 'Install Manager', executive_viewer: 'Executive viewer', hr: 'HR',
    };
    for (const m of fixture.tables.program_members as { program_id: string; user_id: string; role: string }[]) {
      const held = (await client.query<{ name: string; venue_access: string; rights: string[] }>(
        `select r.name, r.venue_access, array(select right_key from role_rights x where x.role_id = r.id) as rights
         from program_members pm join roles r on r.id = pm.role_id and r.program_id = pm.program_id where pm.program_id = $1 and pm.user_id = $2`,
        [m.program_id, m.user_id],
      )).rows;
      const mine = held.find((h) => h.name === ROLE_NAMES[m.role]);
      expect(mine, `${m.role} membership`).toBeDefined();
      const starter = STARTER_ROLES.find((r) => r.name === mine!.name)!;
      expect(mine!.venue_access).toBe(starter.venueAccess);
      expect([...mine!.rights].sort(), `${m.role} rights`).toEqual([...starter.rights].sort());
    }
    // Tiers took the fixed names, and each kept the percentages it had under its old name.
    for (const p of fixture.tables.programs as { id: string; bands: Record<string, { tier: string; low: number; high: number }[]> }[]) {
      const now = await readBands(db, p.id);
      const was = (list: string, tier: string) => p.bands[list]!.find((b) => b.tier === tier)!;
      const pct = (b: { low: number; high: number }) => ({ low: b.low, high: b.high });
      expect(now.quantity.map((b) => b.tier)).toEqual([...QUANTITY_TIERS]);
      expect(pct(now.quantity[0]!)).toEqual(pct(was('quantity', 'Allowance')));
      expect(pct(now.quantity[1]!)).toEqual(pct(p.bands.quantity![1]!)); // Estimate takes the old second tier's
      expect(pct(now.quantity[2]!)).toEqual(pct(STARTER_BANDS.quantity[2]!)); // Submitted is new
      expect(pct(now.quantity[3]!)).toEqual(pct(was('quantity', 'Approved')));
      expect(pct(now.clientRate[0]!)).toEqual(pct(was('clientRate', 'Proposed')));
      expect(pct(now.supplierRate[0]!)).toEqual(pct(was('supplierRate', 'Fallback')));
      expect(pct(now.costCommitment[0]!)).toEqual(pct(was('lumpSum', 'Target margin')));
      expect(pct(now.costCommitment[1]!)).toEqual(pct(was('lumpSum', 'PO issued')));
      expect(now.revenueCommitment.map(pct)).toEqual(['Assumption', 'Budget approved', 'Fixed contract'].map((t) => pct(was('lumpSum', t))));
    }
    // Stored tier values were renamed, row for row.
    const oldSecond = (fixture.tables.programs as { bands: { quantity: { tier: string }[] } }[])[0]!.bands.quantity[1]!.tier;
    for (const r of fixture.tables.quantity_rows as { id: string; tier: string }[]) {
      const [now] = (await client.query<{ tier: string }>('select tier from quantity_rows where id = $1', [r.id])).rows;
      expect(now!.tier, `row ${r.id}`).toBe(r.tier === oldSecond ? 'Estimate' : r.tier);
    }
    for (const r of fixture.tables.client_rates as { id: string; agreement: string }[]) {
      const [now] = (await client.query<{ agreement: string }>('select agreement from client_rates where id = $1', [r.id])).rows;
      expect(now!.agreement, `client rate ${r.id}`).toBe(r.agreement === 'Proposed' ? 'Draft' : r.agreement);
    }

    // Lists (pass 2): categories became revenue categories and labor phases became phases, value for value.
    // Subcategories were removed: the rows are kept, marked deleted. Nothing joined the new lists by itself.
    type OldItem = { id: string; list: string; value: string; deleted_at: string | null };
    const nowItems = new Map((await client.query<{ id: string; list: string; value: string; deleted_at: string | null; retired_at: string | null }>('select id, list, value, deleted_at, retired_at from reference_items')).rows.map((r) => [r.id, r]));
    const LIST_NOW: Record<string, string> = { workstream: 'workstream', unit: 'unit', category: 'revenue_category', labor_phase: 'phase', subcategory: 'subcategory' };
    for (const old of fixture.tables.reference_items as OldItem[]) {
      const now = nowItems.get(old.id)!;
      expect(now.list, `${old.list} ${old.value}`).toBe(LIST_NOW[old.list]);
      expect(now.value).toBe(old.value.trim());
      expect(now.retired_at).toBeNull();
      if (old.list === 'subcategory') expect(now.deleted_at).not.toBeNull();
      else expect(now.deleted_at === null).toBe(old.deleted_at === null);
    }
    expect([...nowItems.values()].some((r) => r.list === 'expense_category' || r.list === 'cluster')).toBe(false);

    // Catalog (pass 5): every item links to the unit and discipline it named, and to its margin. The
    // Disciplines list gained exactly the names the items used.
    type OldCatalogItem = { id: string; program_id: string; code: string; unit: string; discipline: string; fallback_margin_key: string };
    const oldItems = fixture.tables.catalog_items as OldCatalogItem[];
    for (const old of oldItems) {
      const [now] = (await client.query<{ unit: string | null; discipline: string | null; margin: string | null }>(
        `select u.value as unit, d.value as discipline, m.key as margin from catalog_items c
         left join reference_items u on u.id = c.unit_id and u.list = 'unit' and u.program_id = c.program_id
         left join reference_items d on d.id = c.discipline_id and d.list = 'discipline' and d.program_id = c.program_id
         left join assumption_defs m on m.id = c.estimated_margin_id where c.id = $1`,
        [old.id],
      )).rows;
      expect(now, `item ${old.code}`).toEqual({ unit: old.unit, discipline: old.discipline || null, margin: old.fallback_margin_key || null });
    }
    expect([...nowItems.values()].filter((r) => r.list === 'discipline').map((r) => r.value).sort()).toEqual([...new Set(oldItems.map((i) => i.discipline).filter(Boolean))].sort());
    for (const old of fixture.tables.mix_profiles as { id: string; unit: string }[]) {
      const [now] = (await client.query<{ unit: string | null }>(`select u.value as unit from mix_profiles m left join reference_items u on u.id = m.unit_id where m.id = $1`, [old.id])).rows;
      expect(now!.unit).toBe(old.unit || null);
    }

    // Assumptions (pass 3): each became one record with its versions beneath. Its purpose comes from where it is used.
    type OldAssumption = { id: string; program_id: string; key: string; description: string; unit: string };
    const oldAssumptions = fixture.tables.assumptions as OldAssumption[];
    const lineKeys = fixture.tables.forecast_lines as { revenue_assumption_key: string; margin_assumption_key: string }[];
    const itemKeys = fixture.tables.catalog_items as { fallback_margin_key: string }[];
    for (const old of oldAssumptions) {
      const [now] = (await client.query<{ key: string; description: string; purpose: string; value_type: string; version_key: string }>(
        'select d.key, d.description, d.purpose, d.value_type, a.key as version_key from assumptions a join assumption_defs d on d.id = a.def_id where a.id = $1',
        [old.id],
      )).rows;
      expect(now, `assumption ${old.key}`).toMatchObject({ key: old.key, version_key: old.key, description: old.description });
      const asMargin = lineKeys.some((l) => l.margin_assumption_key === old.key) || itemKeys.some((i) => i.fallback_margin_key === old.key);
      const asRevenue = lineKeys.some((l) => l.revenue_assumption_key === old.key);
      if (asMargin) expect(now).toMatchObject({ purpose: 'Margin', value_type: 'Percentage' });
      else if (asRevenue) expect(now).toMatchObject({ purpose: 'Revenue estimate', value_type: 'Money' });
    }
    const defCount = (await client.query<{ n: number }>('select count(*)::int as n from assumption_defs')).rows[0]!.n;
    expect(defCount).toBe(new Set(oldAssumptions.map((a) => `${a.program_id}|${a.key}`)).size);

    // Seeding again leaves the existing program alone.
    expect(await seedDemo(db)).toEqual({ skipped: true });

    const app = await buildApp({ db, authMode: 'dev', sessionSecret: 'test' });
    try {
      const program = fixture.tables.programs![0] as { id: string };
      const users = (await app.inject({ url: '/auth/dev-users' })).json() as { id: string; email: string }[];
      const director = users.find((u) => u.email.startsWith('director'))!;
      const login = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: director.id } });
      const cookies = { rf_session: login.cookies.find((c) => c.name === 'rf_session')!.value };
      for (const path of ['/cockpit', '/venues', '/lines', '/snapshots', '/risks', '/contingency', '/imports', '/team']) {
        const res = await app.inject({ url: `/programs/${program.id}${path}`, cookies });
        expect(res.statusCode, `${path}: ${res.body.slice(0, 200)}`).toBe(200);
      }
      const listed = (await app.inject({ url: `/programs/${program.id}/assumptions`, cookies })).json() as { key: string; misused: string }[];
      expect(listed.map((a) => a.key).sort()).toEqual((fixture.tables.assumptions as { key: string; status: string; deleted_at: string | null }[]).filter((a) => a.status === 'Active' && !a.deleted_at).map((a) => a.key).sort());
      expect(listed.filter((a) => a.misused)).toEqual([]);
      const lines = (await app.inject({ url: `/programs/${program.id}/lines`, cookies })).json() as unknown[];
      expect(lines).toHaveLength(fixture.tables.forecast_lines!.length);
      // New writes still work (sequences moved past the loaded ids).
      const s = await app.inject({ method: 'POST', url: `/programs/${program.id}/snapshots`, payload: { label: 'After upgrade' }, cookies });
      expect(s.statusCode).toBe(201);
    } finally {
      await app.close();
      await client.close();
    }
  }, 60_000); // Applies every migration on PGlite and loads each screen: well past the 5 s default on CI runners.
});

describe('upgrading lists that would break the new rules', () => {
  it('keeps one of two names that differ only by capitals, and sets aside a list the app does not have', async () => {
    const fixture = fixtures.at(-1)!;
    const client = new PGlite();
    const db = drizzle(client, { schema }) as unknown as Db;
    const old = migrationsUpTo(fixture.migrations.length);
    try {
      await migrate(db as any, { migrationsFolder: old.folder });
    } finally {
      old.cleanup();
    }
    await load(client, fixture);
    const programId = (fixture.tables.programs as { id: string }[])[0]!.id;
    const first = (fixture.tables.reference_items as { list: string; value: string; sort_order: number }[]).find((r) => r.list === 'unit')!;
    await client.query(`insert into reference_items (program_id, list, value, sort_order) values ($1, 'unit', $2, 99), ($1, 'unit', $3, 98), ($1, 'colours', 'Red', 0)`, [programId, first.value.toUpperCase() + ' ', ` ${first.value}`]);
    try {
      await migrate(db as any, { migrationsFolder: MIGRATIONS });
      const rows = (await client.query<{ list: string; value: string; deleted_at: string | null; delete_reason: string | null }>(`select list, value, deleted_at, delete_reason from reference_items where program_id = $1 and (lower(value) = lower($2) or value = 'Red') order by sort_order`, [programId, first.value])).rows;
      const live = rows.filter((r) => !r.deleted_at);
      expect(live).toEqual([{ list: 'unit', value: first.value, deleted_at: null, delete_reason: null }]);
      expect(rows.filter((r) => r.deleted_at).map((r) => r.delete_reason).sort()).toEqual(['Not a list the app has: colours', 'Same name as another value in the list', 'Same name as another value in the list']);
    } finally {
      await client.close();
    }
  }, 60_000);
});

describe('upgrading assumptions from before purposes and owners', () => {
  it('reads each purpose from its use, links owner and unit by name, and keeps every version', async () => {
    const fixture = fixtures.at(-1)!;
    const client = new PGlite();
    const db = drizzle(client, { schema }) as unknown as Db;
    const upTo = async (n: number) => {
      const m = migrationsUpTo(n);
      try {
        await migrate(db as any, { migrationsFolder: m.folder });
      } finally {
        m.cleanup();
      }
    };
    await upTo(fixture.migrations.length);
    await load(client, fixture);
    // The schema as it stood just before assumptions changed.
    await upTo(journal.entries.findIndex((e) => e.tag === '0021_assumptions'));
    const programId = (fixture.tables.programs as { id: string }[])[0]!.id;
    const member = (await client.query<{ id: string; display_name: string }>('select u.id, u.display_name from users u join program_members m on m.user_id = u.id where m.program_id = $1 limit 1', [programId])).rows[0]!;
    const unit = (await client.query<{ id: string; value: string }>(`select id, value from reference_items where program_id = $1 and list = 'unit' and deleted_at is null limit 1`, [programId])).rows[0]!;
    const line = (fixture.tables.forecast_lines as { id: string }[])[0]!;
    const add = (key: string, versionNo: number, status: string, o: { driver?: string; unit?: string; owner?: string; description?: string; deleted?: boolean } = {}) =>
      client.query(
        `insert into assumptions (program_id, key, version_no, status, value, driver_type, unit, owner, description, deleted_at) values ($1, $2, $3, $4, 0.5, $5, $6, $7, $8, $9)`,
        [programId, key, versionNo, status, o.driver ?? '', o.unit ?? '', o.owner ?? '', o.description ?? '', o.deleted ? new Date().toISOString() : null],
      );
    // Named as an uplift by the overnight shift; its owner is typed as a name.
    await add('UP-NIGHT', 1, 'Active', { driver: 'Rate', unit: '%', owner: ` ${member.display_name.toUpperCase()} ` });
    await client.query(`update programs set day_rates = $2 where id = $1`, [programId, JSON.stringify({ dayTypes: [], holidays: [], overnight: { clientUpliftId: 'UP-NIGHT' } })]);
    // Labelled a margin but used as a line's revenue estimate: the use decides.
    await add('MIXED', 1, 'Active', { driver: 'Margin %', unit: 'USD' });
    await client.query(`update forecast_lines set revenue_assumption_key = 'MIXED' where id = $1`, [line.id]);
    // Used by nothing, with a unit from the Units list and an owner nobody on the team matches.
    await add('LOOSE', 1, 'Active', { unit: unit.value.toUpperCase(), owner: 'Someone who left' });
    // Several versions: the newest live one describes it. A status the app never wrote becomes history.
    await add('MANY', 1, 'Draft', { description: 'First', driver: 'Unit cost' });
    await add('MANY', 2, 'Active', { description: 'Current', driver: 'Unit cost' });
    await add('MANY', 3, 'Proposed', { description: 'Discarded', driver: 'Unit cost', deleted: true });
    // Only ever a discarded proposal.
    await add('GONE', 1, 'Proposed', { deleted: true });
    const before = (await client.query<{ n: number }>('select count(*)::int as n from assumptions')).rows[0]!.n;
    try {
      await migrate(db as any, { migrationsFolder: MIGRATIONS });
      expect((await client.query<{ n: number }>('select count(*)::int as n from assumptions')).rows[0]!.n).toBe(before);
      const defs = new Map(
        (await client.query<{ key: string; purpose: string; value_type: string; description: string; owner_id: string | null; per_unit_id: string | null; deleted_at: string | null }>(
          'select key, purpose, value_type, description, owner_id, per_unit_id, deleted_at from assumption_defs where program_id = $1',
          [programId],
        )).rows.map((d) => [d.key, d]),
      );
      expect(defs.get('UP-NIGHT')).toMatchObject({ purpose: 'Labor uplift', value_type: 'Percentage', owner_id: member.id, per_unit_id: null });
      expect(defs.get('MIXED')).toMatchObject({ purpose: 'Revenue estimate', value_type: 'Money', owner_id: null });
      expect(defs.get('LOOSE')).toMatchObject({ purpose: 'Other', value_type: 'Number', owner_id: null, per_unit_id: unit.id, deleted_at: null });
      expect(defs.get('MANY')).toMatchObject({ purpose: 'Unit cost', value_type: 'Money', description: 'Current' });
      expect(defs.get('GONE')!.deleted_at).not.toBeNull();
      const many = (await client.query<{ version_no: number; status: string }>(`select version_no, status from assumptions where program_id = $1 and key = 'MANY' order by version_no`, [programId])).rows;
      expect(many).toEqual([{ version_no: 1, status: 'Superseded' }, { version_no: 2, status: 'Active' }, { version_no: 3, status: 'Proposed' }]);
    } finally {
      await client.close();
    }
  }, 60_000);
});

describe('upgrading day types from before they were records', () => {
  it('gives each weekday to the first day type that covered it, links uplifts and prices, and keeps what a removed day type left behind', async () => {
    const fixture = fixtures.at(-1)!;
    const client = new PGlite();
    const db = drizzle(client, { schema }) as unknown as Db;
    const upTo = async (n: number) => {
      const m = migrationsUpTo(n);
      try {
        await migrate(db as any, { migrationsFolder: m.folder });
      } finally {
        m.cleanup();
      }
    };
    await upTo(fixture.migrations.length);
    await load(client, fixture);
    // The schema as it stood just before day types changed.
    await upTo(journal.entries.findIndex((e) => e.tag === '0022_day_types'));
    const programId = (fixture.tables.programs as { id: string }[])[0]!.id;
    const one = async <T>(sql: string, params: unknown[] = [programId]) => (await client.query<T>(sql, params)).rows[0]!;
    const def = await one<{ id: string }>(`insert into assumption_defs (program_id, key, description, purpose, value_type) values ($1, 'UP-SUN', 'Sunday uplift', 'Labor uplift', 'Percentage') returning id`);
    await client.query(`insert into assumptions (program_id, def_id, key, version_no, status, value) values ($1, $2, 'UP-SUN', 1, 'Active', 0.5)`, [programId, def.id]);
    await client.query(`update programs set day_rates = $2 where id = $1`, [
      programId,
      JSON.stringify({
        dayTypes: [
          { code: 'wknd', name: 'Weekend', weekdays: [6, 0], holidays: false },
          // Sunday was already covered by Weekend, so this one never applied.
          { code: 'sun', name: 'Sunday', weekdays: [0], holidays: false, clientUpliftId: 'UP-SUN' },
          { code: 'hol', name: 'Holiday', weekdays: [], holidays: true, supplierUpliftId: 'UP-SUN' },
          // The same name as the first, and a second claim on holidays.
          { code: 'mon', name: 'weekend', weekdays: [1], holidays: true },
        ],
        holidays: [{ date: '2030-07-04', name: 'Midsummer' }, { date: '2030-12-25', name: '' }],
        overnight: { clientUpliftId: 'UP-SUN' },
      }),
    ]);
    const rate = await one<{ id: string }>(`select id from client_rates where program_id = $1 and deleted_at is null limit 1`);
    await client.query(`update client_rates set day_prices = $2 where id = $1`, [rate.id, JSON.stringify({ wknd: 10, gone: 20, overnight: 30 })]);
    const quote = await one<{ id: string }>(`select id from supplier_rates where program_id = $1 limit 1`);
    await client.query(`update supplier_rates set day_prices = $2 where id = $1`, [quote.id, JSON.stringify({ hol: 5 })]);
    const row = await one<{ id: string }>(`select id from quantity_rows where program_id = $1 and discipline = 'labor' limit 1`);
    await client.query(`update quantity_rows set shift = 'Overnight' where id = $1`, [row.id]);
    const count = async (table: string) => (await client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;
    const before = { client_rates: await count('client_rates'), supplier_rates: await count('supplier_rates'), quantity_rows: await count('quantity_rows') };
    try {
      await migrate(db as any, { migrationsFolder: MIGRATIONS });
      expect({ client_rates: await count('client_rates'), supplier_rates: await count('supplier_rates'), quantity_rows: await count('quantity_rows') }).toEqual(before);

      const types = (await client.query<{ id: string; name: string; weekdays: number[]; holidays: boolean; retired: boolean; legacy_code: string; client_uplift_id: string | null; supplier_uplift_id: string | null }>(
        `select id, name, weekdays, holidays, retired_at is not null as retired, legacy_code, client_uplift_id, supplier_uplift_id from day_types where program_id = $1 order by sort_order`,
        [programId],
      )).rows;
      expect(types.map((t) => [t.name, t.weekdays, t.holidays, t.retired, t.legacy_code])).toEqual([
        ['Weekend', [0, 6], false, false, 'wknd'],
        ['Sunday', [], false, true, 'sun'],
        ['Holiday', [], true, false, 'hol'],
        ['weekend (mon)', [1], false, false, 'mon'],
        ['gone (removed earlier)', [], false, true, 'gone'],
      ]);
      expect(types[1]!.client_uplift_id).toBe(def.id);
      expect(types[2]!.supplier_uplift_id).toBe(def.id);
      // The set that came through passes the rules the app now applies.
      const settings = await readDaySettings(db, programId);
      expect(dayRatesProblem(settings)).toBeNull();
      expect(settings.holidays).toEqual([{ date: '2030-07-04', name: 'Midsummer' }, { date: '2030-12-25', name: '' }]);
      expect(settings.shifts.map((x) => [x.name, x.standard, x.clientUpliftId ?? null])).toEqual([['Day', true, null], ['Overnight', false, 'UP-SUN']]);
      const night = settings.shifts[1]!;
      const id = (code: string) => types.find((t) => t.legacy_code === code)!.id;
      // Every price is kept, each on its day type or shift.
      const prices = await readDayPrices(db, programId);
      expect(prices.client.get(rate.id)).toEqual({ [id('wknd')]: 10, [id('gone')]: 20, [night.id]: 30 });
      expect(prices.supplier.get(quote.id)).toEqual({ [id('hol')]: 5 });
      // Labor rows are on a shift; rows of other kinds have none.
      expect((await one<{ shift_id: string }>(`select shift_id from quantity_rows where id = $1`, [row.id])).shift_id).toBe(night.id);
      expect(await count(`quantity_rows where discipline = 'labor' and shift_id is null`)).toBe(0);
      expect(await count(`quantity_rows where discipline <> 'labor' and shift_id is not null`)).toBe(0);
      // Programs with no day types get their two shifts and nothing else.
      expect(await count('shifts')).toBe(2 * (await count('programs')));
      // A layout saved for the import still finds its columns by their old codes.
      const legacy = await legacyPriceKeys(db, programId);
      expect([legacy.get('wknd'), legacy.get('overnight')]).toEqual([id('wknd'), night.id]);
    } finally {
      await client.close();
    }
  }, 60_000);
});

describe('upgrading a catalog from before its fields were links', () => {
  it('links units, disciplines, margins and parents, adds what the lists lacked, and settles what would break the new rules', async () => {
    const fixture = fixtures.at(-1)!;
    const client = new PGlite();
    const db = drizzle(client, { schema }) as unknown as Db;
    const upTo = async (n: number) => {
      const m = migrationsUpTo(n);
      try {
        await migrate(db as any, { migrationsFolder: m.folder });
      } finally {
        m.cleanup();
      }
    };
    await upTo(fixture.migrations.length);
    await load(client, fixture);
    // The schema as it stood just before the catalog changed.
    await upTo(journal.entries.findIndex((e) => e.tag === '0023_catalog_links'));
    const programId = (fixture.tables.programs as { id: string }[])[0]!.id;
    const one = async <T>(sql: string, params: unknown[] = [programId]) => (await client.query<T>(sql, params)).rows[0]!;
    const count = async (table: string) => (await client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;

    // Units the list lacks (one differing from a list value only by capitals), a unit on a deleted item, a dangling margin key,
    // a variant, an item with no description, codes and supplier names that differ only by capitals, and two live quotes.
    const add = (code: string, unit: string, extra: Record<string, string> = {}) => {
      const cols = ['program_id', 'code', 'unit', ...Object.keys(extra)];
      return one<{ id: string }>(`insert into catalog_items (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, [programId, code, unit, ...Object.values(extra)]);
    };
    const roll = await add('UPG-ROLL', 'Roll ', { discipline: 'Finishing', description: '' });
    const each = await add('UPG-EACH', 'EACH', { fallback_margin_key: 'NO-SUCH-KEY' });
    const child = await add('UPG-ROLL-B', 'roll', { parent_code: 'UPG-ROLL', variant: 'B', discipline: 'finishing' });
    const gone = await add('UPG-GONE', 'crate');
    await client.query(`update catalog_items set deleted_at = now() where id = $1`, [gone.id]);
    const twin = await add('upg-each', 'each', { side: 'Sell' });
    await client.query(`update catalog_items set created_at = now() + interval '1 second' where id = $1`, [twin.id]);
    const line = await one<{ id: string }>(`select id from forecast_lines where program_id = $1 limit 1`);
    const row = await one<{ id: string }>(`insert into quantity_rows (program_id, line_id, discipline, code, tier, quantity) values ($1, $2, 'print', 'upg-each', 'Estimate', 3) returning id`, [programId, line.id]);
    await client.query(`insert into mix_profiles (program_id, code, unit) values ($1, 'UPG-MIX', 'bundle')`, [programId]);
    const sup = await one<{ id: string }>(`insert into suppliers (program_id, name) values ($1, 'Upgrade Supply') returning id`);
    const sup2 = await one<{ id: string }>(`insert into suppliers (program_id, name, created_at) values ($1, 'upgrade supply ', now() + interval '1 second') returning id`);
    const quote = (rate: number, at: string) => one<{ id: string }>(`insert into supplier_rates (program_id, supplier_id, item_id, status, rate, share, created_at) values ($1, $2, $3, 'Quoted', $4, 1, now() + $5::interval) returning id`, [programId, sup.id, roll.id, rate, at]);
    const older = await quote(10, '0 seconds');
    const newer = await quote(12, '5 seconds');
    const before = { catalog_items: await count('catalog_items'), mix_profiles: await count('mix_profiles'), suppliers: await count('suppliers'), supplier_rates: await count('supplier_rates'), quantity_rows: await count('quantity_rows') };
    try {
      await migrate(db as any, { migrationsFolder: MIGRATIONS });
      expect({ catalog_items: await count('catalog_items'), mix_profiles: await count('mix_profiles'), suppliers: await count('suppliers'), supplier_rates: await count('supplier_rates'), quantity_rows: await count('quantity_rows') }).toEqual(before);

      const item = (id: string) =>
        one<{ code: string; description: string; unit: string | null; discipline: string | null; margin: string | null; parent: string | null }>(
          `select c.code, c.description, u.value as unit, d.value as discipline, m.key as margin, p.code as parent from catalog_items c
           left join reference_items u on u.id = c.unit_id left join reference_items d on d.id = c.discipline_id
           left join assumption_defs m on m.id = c.estimated_margin_id left join catalog_items p on p.id = c.parent_id where c.id = $1`,
          [id],
        );
      // "Roll " and "roll" are one new unit; "EACH" is the list's own "each".
      expect(await item(roll.id)).toEqual({ code: 'UPG-ROLL', description: 'UPG-ROLL', unit: 'Roll', discipline: 'Finishing', margin: null, parent: null });
      expect(await item(child.id)).toMatchObject({ unit: 'Roll', discipline: 'Finishing', parent: 'UPG-ROLL' });
      expect(await item(each.id)).toMatchObject({ unit: 'each', margin: null });
      expect((await item(gone.id)).unit).toBe('crate');
      const units = (await client.query<{ value: string }>(`select value from reference_items where program_id = $1 and list = 'unit' and deleted_at is null`, [programId])).rows.map((r) => r.value);
      expect(units.filter((u) => u.toLowerCase() === 'roll')).toEqual(['Roll']);
      expect(units.filter((u) => u.toLowerCase() === 'each')).toEqual(['each']);
      expect(units).toEqual(expect.arrayContaining(['crate', 'bundle']));
      expect((await one<{ unit: string }>(`select u.value as unit from mix_profiles m join reference_items u on u.id = m.unit_id where m.code = 'UPG-MIX'`, [])).unit).toBe('bundle');

      // The later of two codes that differed only by capitals took a number, and its row went with it.
      expect((await item(twin.id)).code).toBe('upg-each (2)');
      expect((await one<{ code: string }>(`select code from quantity_rows where id = $1`, [row.id])).code).toBe('upg-each (2)');
      expect((await one<{ name: string }>(`select name from suppliers where id = $1`, [sup2.id])).name).toBe('upgrade supply (2)');
      // The newer of two live quotes stays live; the older is kept, Expired.
      expect((await one<{ status: string }>(`select status from supplier_rates where id = $1`, [newer.id])).status).toBe('Quoted');
      expect((await one<{ status: string }>(`select status from supplier_rates where id = $1`, [older.id])).status).toBe('Expired');
    } finally {
      await client.close();
    }
  });
});
