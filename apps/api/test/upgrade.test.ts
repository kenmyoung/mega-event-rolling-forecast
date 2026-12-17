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
      const [held] = (await client.query<{ owner_id: string | null; install_manager_id: string | null }>('select owner_id, install_manager_id from venues where id = $1', [v.id])).rows;
      // Windows are records of their own now, in the order the venue had them.
      const windows = (await client.query<{ label: string; start: string; end: string }>(
        `select label, to_char(starts_on, 'YYYY-MM-DD') as start, to_char(ends_on, 'YYYY-MM-DD') as "end" from venue_windows where venue_id = $1 order by sort_order`, [v.id],
      )).rows;
      const now = { ...held!, windows };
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
      // The revenue commitment percentages, read by nothing since line maturity, are removed in 0030.
      const kept = (await client.query<{ n: number }>("select count(*)::int as n from tier_bands where program_id = $1 and list not in ('quantity', 'clientRate', 'supplierRate', 'costCommitment')", [p.id])).rows[0]!.n;
      expect(kept).toBe(0);
    }
    // A row's own tier was renamed with the rest, then read by nothing once the line held the tier, and removed in 0030.
    expect((await client.query("select 1 from information_schema.columns where table_name = 'quantity_rows' and column_name = 'tier'")).rows).toHaveLength(0);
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
    expect([...nowItems.values()].some((r) => r.list === 'expense_category')).toBe(false);
    // Clusters (pass 6): the list holds the clusters the venues named and no others, and each venue links to its own.
    const oldVenues = fixture.tables.venues as { id: string; cluster?: string }[];
    const named = new Set(oldVenues.map((v) => (v.cluster ?? '').trim().toLowerCase()).filter(Boolean));
    expect(new Set([...nowItems.values()].filter((r) => r.list === 'cluster').map((r) => r.value.toLowerCase()))).toEqual(named);
    for (const v of oldVenues) {
      const [now] = (await client.query<{ cluster: string | null }>('select c.value as cluster from venues v left join reference_items c on c.id = v.cluster_id where v.id = $1', [v.id])).rows;
      expect((now!.cluster ?? '').toLowerCase(), `venue ${v.id}`).toBe((v.cluster ?? '').trim().toLowerCase());
    }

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
      // (A row's kind is now the pricing model of its item: a row on a Labor item is a labor row.)
      expect(await count(`quantity_rows q join catalog_items i on i.id = q.item_id where (i.pricing = 'Labor') <> (q.shift_id is not null)`)).toBe(0);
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
      expect((await one<{ code: string }>(`select i.code from quantity_rows q join catalog_items i on i.id = q.item_id where q.id = $1`, [row.id])).code).toBe('upg-each (2)');
      expect((await one<{ name: string }>(`select name from suppliers where id = $1`, [sup2.id])).name).toBe('upgrade supply (2)');
      // The newer of two live quotes stays live; the older is kept, Expired.
      expect((await one<{ status: string }>(`select status from supplier_rates where id = $1`, [newer.id])).status).toBe('Quoted');
      expect((await one<{ status: string }>(`select status from supplier_rates where id = $1`, [older.id])).status).toBe('Expired');
    } finally {
      await client.close();
    }
  });
});

describe('upgrading venues from before clusters and windows were links', () => {
  it('links clusters, turns windows into records with their phases, places labor rows where they were, and settles what would break the new rules', async () => {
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
    // The schema as it stood just before venues changed.
    await upTo(journal.entries.findIndex((e) => e.tag === '0024_venue_records'));
    const programId = (fixture.tables.programs as { id: string }[])[0]!.id;
    const one = async <T>(sql: string, params: unknown[] = [programId]) => (await client.query<T>(sql, params)).rows[0]!;
    const all = async <T>(sql: string, params: unknown[] = [programId]) => (await client.query<T>(sql, params)).rows;
    const count = async (table: string) => (await client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;

    // Phases and a cluster the lists have, so the new links have something to find.
    for (const [list, value] of [['phase', 'Install'], ['phase', 'Derig'], ['phase', 'Install prep'], ['cluster', 'Harbour']] as const) {
      await client.query(
        `insert into reference_items (program_id, list, value) select $1, $2, $3 where not exists (select 1 from reference_items where program_id = $1 and list = $2 and lower(btrim(value)) = lower($3) and deleted_at is null)`,
        [programId, list, value],
      );
    }
    const keep = '11111111-1111-4111-8111-111111111111';
    const windows = [
      { id: keep, label: 'Exclusive use period', start: '2030-05-01', end: '2030-07-20' },
      { id: 'w2', label: 'Install prep week', start: '2030-05-02', end: '2030-05-03' },
      { id: 'w3', label: 'Install', start: '2030-05-04', end: '2030-05-20' },
      { id: 'w4', label: 'install ', start: '2030-06-01', end: '2030-06-02' },
      { id: 'w5', label: 'Backwards', start: '2030-06-10', end: '2030-06-01' },
      { id: 'w6', label: 'No such day', start: '2030-02-31', end: '2030-03-02' },
      { id: 'w7', label: 'Derig', start: '2030-07-01', end: '2030-07-10' },
    ];
    const add = (code: string, name: string, extra: Record<string, unknown> = {}) => {
      const cols = ['program_id', 'code', 'name', ...Object.keys(extra)];
      return one<{ id: string }>(`insert into venues (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, [programId, code, name, ...Object.values(extra)]);
    };
    const hall = await add('UPG-HALL', 'Upgrade Hall', { cluster: ' harbour', windows: JSON.stringify(windows), plan_status: 'approved' });
    const twin = await add('upg-hall ', 'upgrade hall', { cluster: 'Uptown ', created_at: new Date(Date.now() + 1000).toISOString() });
    const other = await add('UPG-OTHER', 'Upgrade Other', { cluster: 'uptown' });
    const shared = await all<{ id: string }>(`select id from venues where program_id = $1 and is_shared and deleted_at is null order by created_at, id`);
    const extra = await add('UPG-SHARED', 'Upgrade Shared', { is_shared: true, created_at: new Date(Date.now() + 2000).toISOString() });

    const shift = await one<{ id: string }>(`select id from shifts where program_id = $1 and standard`);
    const line = await one<{ id: string }>(
      `insert into forecast_lines (program_id, code, venue_id, workstream, category) values ($1, 'UPG-L1', $2, 'Upgrade', 'Upgrade') returning id`, [programId, hall.id],
    );
    const labor = (phase: string) =>
      one<{ id: string }>(
        `insert into quantity_rows (program_id, line_id, discipline, code, tier, count, days, phase, shift_id) values ($1, $2, 'labor', 'UPG-LAB', 'Estimate', 2, 3, $3, $4) returning id`,
        [programId, line.id, phase, shift.id],
      );
    const onInstall = await labor(' INSTALL ');
    const onPrep = await labor('Install prep');
    const onDerig = await labor('derig and clear');
    const onUse = await labor('Exclusive');
    const nowhere = await labor('Travel');
    const before = { venues: await count('venues'), quantity_rows: await count('quantity_rows'), forecast_lines: await count('forecast_lines') };
    try {
      await migrate(db as any, { migrationsFolder: MIGRATIONS });
      expect({ venues: await count('venues'), quantity_rows: await count('quantity_rows'), forecast_lines: await count('forecast_lines') }).toEqual(before);

      const v = (id: string) =>
        one<{ code: string; name: string; cluster: string | null; is_shared: boolean; plan_status: string }>(
          `select v.code, v.name, c.value as cluster, v.is_shared, v.plan_status from venues v left join reference_items c on c.id = v.cluster_id where v.id = $1`, [id],
        );
      // The cluster the list had is linked whatever its capitals; one the list lacked is added once and shared.
      expect(await v(hall.id)).toEqual({ code: 'UPG-HALL', name: 'Upgrade Hall', cluster: 'Harbour', is_shared: false, plan_status: 'draft' });
      expect(await v(other.id)).toMatchObject({ cluster: 'Uptown' });
      const clusters = (await all<{ value: string }>(`select value from reference_items where program_id = $1 and list = 'cluster' and deleted_at is null`)).map((r) => r.value);
      expect(clusters.filter((c) => c.toLowerCase() === 'uptown')).toEqual(['Uptown']);
      // The later of two codes and names that differed only by capitals took a number.
      expect(await v(twin.id)).toMatchObject({ code: 'upg-hall (2)', name: 'upgrade hall (2)', cluster: 'Uptown' });
      // The earliest program-wide venue keeps the kind; a later one becomes an ordinary venue.
      const kinds = await all<{ id: string }>(`select id from venues where program_id = $1 and is_shared and deleted_at is null`);
      expect(kinds.map((k) => k.id)).toEqual([(shared[0] ?? extra).id]);

      // Windows keep their order, names and dates. The one with no real start day could not be carried; the reversed one ends on its start.
      const made = await all<{ id: string; label: string; phase: string | null; start: string; end: string }>(
        `select w.id, w.label, p.value as phase, to_char(w.starts_on, 'YYYY-MM-DD') as start, to_char(w.ends_on, 'YYYY-MM-DD') as "end"
         from venue_windows w left join reference_items p on p.id = w.phase_id where w.venue_id = $1 and w.deleted_at is null order by w.sort_order`,
        [hall.id],
      );
      expect(made.map((w) => [w.label, w.phase, w.start, w.end])).toEqual([
        ['Exclusive use period', null, '2030-05-01', '2030-07-20'],
        ['Install prep week', 'Install prep', '2030-05-02', '2030-05-03'],
        ['Install', 'Install', '2030-05-04', '2030-05-20'],
        ['install (2)', 'Install', '2030-06-01', '2030-06-02'],
        ['Backwards', null, '2030-06-10', '2030-06-10'],
        ['Derig', 'Derig', '2030-07-01', '2030-07-10'],
      ]);
      expect(made[0]!.id).toBe(keep);

      // Each labor row is on the window its phase found before, so its days and price are as they were.
      const windowOf = async (id: string) => (await one<{ label: string | null }>(`select w.label from quantity_rows q left join venue_windows w on w.id = q.window_id where q.id = $1`, [id])).label;
      // The old rule took the first window in the venue's order whose name starts with the phase, so both of these found "Install prep week".
      expect(await windowOf(onInstall.id)).toBe('Install prep week');
      expect(await windowOf(onPrep.id)).toBe('Install prep week');
      expect(await windowOf(onDerig.id)).toBe('Derig');
      // A row that found a window with no phase stays on it, so nothing reprices.
      expect(await windowOf(onUse.id)).toBe('Exclusive use period');
      expect(await windowOf(nowhere.id)).toBeNull();

      // The app reads the upgraded venue.
      const app = await buildApp({ db, authMode: 'dev', sessionSecret: 'test-secret' });
      try {
        const admin = (await client.query<{ id: string }>(`select id from users where is_system_admin limit 1`)).rows[0]!;
        const login = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: admin.id } });
        const cookies = { rf_session: login.cookies.find((c) => c.name === 'rf_session')!.value };
        const plan = await app.inject({ url: `/programs/${programId}/venues/${hall.id}/plan`, cookies });
        expect(plan.statusCode, plan.body).toBe(200);
        const rows = plan.json().rows as { id: string; byDay: Record<string, number> | null }[];
        expect(Object.keys(rows.find((r) => r.id === onInstall.id)!.byDay!)).toEqual(['2030-05-02', '2030-05-03', '2030-05-04']);
        expect(rows.find((r) => r.id === nowhere.id)!.byDay).toBeNull();
      } finally {
        await app.close();
      }
    } finally {
      await client.close();
    }
  }, 60_000);
});

describe('upgrading lines and quantity rows from before their fields were links', () => {
  it('links lines, rows and cost rows to what they named, gives each row the shape of its item, and settles what would break the new rules', async () => {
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
    // The schema as it stood just before lines and rows changed.
    await upTo(journal.entries.findIndex((e) => e.tag === '0025_line_links'));
    const programId = (fixture.tables.programs as { id: string }[])[0]!.id;
    const one = async <T>(sql: string, params: unknown[] = [programId]) => (await client.query<T>(sql, params)).rows[0]!;
    const count = async (table: string) => (await client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;

    const venue = await one<{ id: string }>(`select id from venues where program_id = $1 and not is_shared and deleted_at is null limit 1`);
    const member = await one<{ id: string; name: string }>(`select u.id, u.display_name as name from program_members m join users u on u.id = m.user_id where m.program_id = $1 limit 1`);
    const key = (await one<{ key: string }>(`select key from assumption_defs where program_id = $1 limit 1`)).key;
    const shift = await one<{ id: string }>(`select id from shifts where program_id = $1 and standard`);
    await client.query(`insert into reference_items (program_id, list, value) values ($1, 'revenue_category', 'Upgrade Works')`, [programId]);
    const each = await one<{ id: string }>(`insert into reference_items (program_id, list, value) values ($1, 'unit', 'upgrade each') returning id`);

    const line = (code: string, extra: Record<string, unknown>) => {
      const cols = ['program_id', 'venue_id', 'code', ...Object.keys(extra)];
      return one<{ id: string }>(`insert into forecast_lines (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, [programId, venue.id, code, ...Object.values(extra)]);
    };
    // A line whose workstream the list lacks, whose category the list has under other capitals, and whose owner is on the team.
    const a = await line('UPG7-A', { workstream: ' Upgrade stream', category: 'upgrade works ', subcategory: 'Dropped', owner: member.name.toUpperCase(), revenue_assumption_key: key, margin_assumption_key: 'NO-SUCH-KEY' });
    // An Expense line with nothing filled in, an owner nobody on the team has, and a code that differs only by capitals.
    const b = await line('upg7-a ', { workstream: '', category: '', owner: 'Nobody Here', model: 'Expense', created_at: new Date(Date.now() + 1000).toISOString() });
    // A commercial model the list does not have.
    const c = await line('UPG7-C', { workstream: 'upgrade stream', category: 'Upgrade works', model: 'Lump sum' });

    const item = (code: string, pricing: string) => one<{ id: string }>(`insert into catalog_items (program_id, code, description, unit_id, pricing) values ($1, $2, $2, $3, $4) returning id`, [programId, code, each.id, pricing]);
    const [unit, role, hire] = [await item('UPG7-UNIT', 'Unit'), await item('UPG7-ROLE', 'Unit'), await item('UPG7-HIRE', 'Rental')];
    const mix = await one<{ id: string }>(`insert into mix_profiles (program_id, code) values ($1, 'UPG7-MIX') returning id`);
    let order = 100;
    const row = (discipline: string, code: string, extra: Record<string, unknown>) => {
      const cols = ['program_id', 'line_id', 'discipline', 'code', 'tier', 'sort_order', ...Object.keys(extra)];
      return one<{ id: string }>(`insert into quantity_rows (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, [programId, a.id, discipline, code, 'Estimate', order++, ...Object.values(extra)]);
    };
    const rows = {
      print: await row('print', 'UPG7-UNIT', { quantity: 5 }),
      mixed: await row('print', 'UPG7-MIX', { quantity: 6 }),
      // Rows were priced by the exact code, so one that differs by capitals was not priced and still is not.
      loose: await row('print', 'upg7-unit', { quantity: 7 }),
      labor: await row('labor', 'UPG7-ROLE', { count: 2, days: 3, phase: ' Upgrade phase', shift_id: shift.id, uplift: 0.25, billable: false }),
      perUnit: await row('equipment', 'UPG7-UNIT', { count: 4, days: 2, daily: JSON.stringify({ '2030-05-01': 4, '2030-05-02': 3 }) }),
      hired: await row('equipment', 'UPG7-HIRE', { count: 2, days: 3 }),
      // An equipment row on an item that labor rows use: the item becomes a Labor item and the row takes its shape.
      odd: await row('equipment', 'UPG7-ROLE', { count: 3, days: 5 }),
      unknown: await row('equipment', 'UPG7-NOPE', { count: 8, days: 2 }),
    };
    const cost = (description: string, extra: Record<string, unknown>) => {
      const cols = ['program_id', 'line_id', 'description', ...Object.keys(extra)];
      return one<{ id: string }>(`insert into expense_rows (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, [programId, b.id, description, ...Object.values(extra)]);
    };
    const trips = await cost('Trips', { unit: 'Upgrade trip ', unit_cost_assumption_key: key });
    // A key that names no assumption costed its row at nothing, whatever unit cost was typed beside it.
    const plain = await cost('Plain', { unit: 'UPGRADE EACH', unit_cost: 12, unit_cost_assumption_key: 'NO-SUCH-KEY' });
    const bare = await cost('Bare', { unit_cost: 5 });

    const tables = ['forecast_lines', 'quantity_rows', 'expense_rows', 'catalog_items', 'mix_profiles'];
    const counts = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(t)])));
    const before = await counts();
    try {
      await migrate(db as any, { migrationsFolder: MIGRATIONS });
      expect(await counts()).toEqual(before);

      const l = (id: string) =>
        one<{ code: string; model: string; workstream: string; revenue: string | null; expense: string | null; owner: string | null; rev: string | null; margin: string | null }>(
          `select l.code, l.model, w.value as workstream, r.value as revenue, e.value as expense, l.owner_id as owner, ra.key as rev, ma.key as margin from forecast_lines l
           join reference_items w on w.id = l.workstream_id and w.list = 'workstream' left join reference_items r on r.id = l.revenue_category_id and r.list = 'revenue_category'
           left join reference_items e on e.id = l.expense_category_id and e.list = 'expense_category'
           left join assumption_defs ra on ra.id = l.revenue_assumption_id left join assumption_defs ma on ma.id = l.margin_assumption_id where l.id = $1`, [id],
        );
      // The workstream the list lacked is added once; the category links to the value the list had; the owner is the team member; a key that named nothing is cleared.
      expect(await l(a.id)).toEqual({ code: 'UPG7-A', model: 'Rate card', workstream: 'Upgrade stream', revenue: 'Upgrade Works', expense: null, owner: member.id, rev: key, margin: null });
      // An Expense line's category is an Expense category. A line with nothing gets "Unassigned"; the later of two codes takes a number.
      expect(await l(b.id)).toEqual({ code: 'upg7-a (2)', model: 'Expense', workstream: 'Unassigned', revenue: null, expense: 'Unassigned', owner: null, rev: null, margin: null });
      expect(await l(c.id)).toMatchObject({ model: 'Rate card', workstream: 'Upgrade stream', revenue: 'Upgrade Works' });
      const listed = async (list: string, like: string) =>
        (await client.query<{ value: string }>(`select value from reference_items where program_id = $1 and list = $2 and deleted_at is null and lower(value) like $3 order by value`, [programId, list, like])).rows.map((r) => r.value);
      expect(await listed('workstream', 'upgrade%')).toEqual(['Upgrade stream']);
      expect(await listed('revenue_category', 'upgrade%')).toEqual(['Upgrade Works']);
      expect(await listed('expense_category', 'unassigned')).toEqual(['Unassigned']);
      // Codes are now unique whatever their capitals.
      await expect(client.query(`update forecast_lines set code = 'UPG7-a' where id = $1`, [c.id])).rejects.toThrow(/forecast_lines_code_live/);

      const q = (id: string) =>
        one<{ item: string | null; mix: string | null; legacy: string | null; quantity: string | null; count: string | null; days: string | null; daily: unknown; shift: string | null; phase: string | null; uplift: string; billable: boolean }>(
          `select i.code as item, m.code as mix, q.legacy_code as legacy, q.quantity, q.count, q.days, q.daily, q.shift_id as shift, p.value as phase, q.uplift, q.billable from quantity_rows q
           left join catalog_items i on i.id = q.item_id left join mix_profiles m on m.id = q.mix_id left join reference_items p on p.id = q.phase_id and p.list = 'phase' where q.id = $1`, [id],
        );
      const n = (v: string | null) => (v === null ? null : Number(v));
      const shape = async (id: string) => {
        const r = await q(id);
        return { item: r.item, mix: r.mix, legacy: r.legacy, quantity: n(r.quantity), count: n(r.count), days: n(r.days), daily: r.daily, labor: r.shift === shift.id, phase: r.phase };
      };
      const none = { item: null, mix: null, legacy: null, quantity: null, count: null, days: null, daily: null, labor: false, phase: null };
      expect(await shape(rows.print.id)).toEqual({ ...none, item: 'UPG7-UNIT', quantity: 5 });
      expect(await shape(rows.mixed.id)).toEqual({ ...none, mix: 'UPG7-MIX', quantity: 6 });
      expect(await shape(rows.loose.id)).toEqual({ ...none, legacy: 'upg7-unit', quantity: 7 });
      // The labor row keeps everything it had, its old uplift included, and links to its phase, which the list gains.
      expect(await shape(rows.labor.id)).toEqual({ ...none, item: 'UPG7-ROLE', count: 2, days: 3, labor: true, phase: 'Upgrade phase' });
      expect(await q(rows.labor.id)).toMatchObject({ uplift: '0.25', billable: false });
      expect((await one<{ pricing: string }>(`select pricing from catalog_items where id = $1`, [role.id])).pricing).toBe('Labor');
      expect((await one<{ pricing: string }>(`select pricing from catalog_items where id = $1`, [unit.id])).pricing).toBe('Unit');
      // Equipment priced per unit was charged once per unit: it becomes a plain quantity of its units, with no days.
      expect(await shape(rows.perUnit.id)).toEqual({ ...none, item: 'UPG7-UNIT', quantity: 4 });
      expect(await shape(rows.hired.id)).toEqual({ ...none, item: 'UPG7-HIRE', count: 2, days: 3 });
      // Charged once per unit before, so as a labor row it is that many people for one day.
      expect(await shape(rows.odd.id)).toEqual({ ...none, item: 'UPG7-ROLE', count: 3, days: 1, labor: true });
      expect(await shape(rows.unknown.id)).toEqual({ ...none, legacy: 'UPG7-NOPE', quantity: 8 });
      expect(await count(`quantity_rows where (item_id is not null)::int + (mix_id is not null)::int + (legacy_code is not null)::int <> 1`)).toBe(0);

      const e = (id: string) =>
        one<{ unit: string | null; key: string | null; cost: number }>(
          `select u.value as unit, d.key, x.unit_cost::float as cost from expense_rows x left join reference_items u on u.id = x.unit_id and u.list = 'unit' left join assumption_defs d on d.id = x.unit_cost_assumption_id where x.id = $1`, [id],
        );
      expect(await e(trips.id)).toEqual({ unit: 'Upgrade trip', key, cost: 0 });
      // The dangling key is cleared and the row stays costed at nothing, as it was.
      expect(await e(plain.id)).toEqual({ unit: 'upgrade each', key: null, cost: 0 });
      expect(await e(bare.id)).toEqual({ unit: null, key: null, cost: 5 });

      // The app reads the upgraded line: names through the links, each row in the shape of its item.
      const app = await buildApp({ db, authMode: 'dev', sessionSecret: 'test-secret' });
      try {
        const admin = (await client.query<{ id: string }>(`select id from users where is_system_admin limit 1`)).rows[0]!;
        const login = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: admin.id } });
        const cookies = { rf_session: login.cookies.find((x) => x.name === 'rf_session')!.value };
        const got = await app.inject({ url: `/programs/${programId}/lines/${a.id}`, cookies });
        expect(got.statusCode, got.body).toBe(200);
        expect(got.json()).toMatchObject({ code: 'UPG7-A', workstream: 'Upgrade stream', revenueCategory: 'Upgrade Works', owner: member.name, ownerLeft: false, revenueAssumptionKey: key, marginAssumptionKey: '' });
        expect((got.json().rows as { code: string; shape: string; inCatalog: boolean }[]).map((r) => [r.code, r.shape, r.inCatalog])).toEqual([
          ['UPG7-UNIT', 'quantity', true], ['UPG7-MIX', 'quantity', true], ['upg7-unit', 'quantity', false], ['UPG7-ROLE', 'labor', true],
          ['UPG7-UNIT', 'quantity', true], ['UPG7-HIRE', 'rental', true], ['UPG7-ROLE', 'labor', true], ['UPG7-NOPE', 'quantity', false],
        ]);
        // A row whose code matched nothing can be given its item, and is then priced.
        const loose = (got.json().rows as { id: string; version: number }[])[2]!;
        const fixed = await app.inject({ method: 'PATCH', url: `/programs/${programId}/lines/${a.id}/rows/${loose.id}`, payload: { itemId: unit.id, version: loose.version }, cookies });
        expect(fixed.json()).toMatchObject({ code: 'UPG7-UNIT', inCatalog: true, quantity: 7 });
        // The next line the app adds takes the next number after the codes it handed out before, whatever other codes there are.
        const lists = (await app.inject({ url: `/programs/${programId}/reference`, cookies })).json() as { id: string; list: string; value: string }[];
        const idOf = (list: string, value: string) => lists.find((r) => r.list === list && r.value === value)!.id;
        const made = await app.inject({ method: 'POST', url: `/programs/${programId}/lines`, payload: { venueId: venue.id, workstreamId: idOf('workstream', 'Upgrade stream'), revenueCategoryId: idOf('revenue_category', 'Upgrade Works') }, cookies });
        expect(made.statusCode, made.body).toBe(201);
        const top = Math.max(0, ...(fixture.tables.forecast_lines as { code: string }[]).map((x) => Number(/^L-(\d+)$/i.exec(x.code)?.[1] ?? 0)));
        expect(made.json().code).toBe(`L-${String(top + 1).padStart(3, '0')}`);
        expect((await app.inject({ url: `/programs/${programId}/cockpit`, cookies })).statusCode).toBe(200);
      } finally {
        await app.close();
      }
    } finally {
      await client.close();
    }
  }, 60_000);
});

describe('upgrading lines from before the tier was on the line', () => {
  it('gives each line the tier its rows or its venue plan had, turns a fixed contract into the amount, and keeps retired commitments as removed rows', async () => {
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
    // The schema as it stood just before line maturity.
    await upTo(journal.entries.findIndex((e) => e.tag === '0026_line_maturity'));
    const programId = (fixture.tables.programs as { id: string }[])[0]!.id;
    const one = async <T>(sql: string, params: unknown[] = [programId]) => (await client.query<T>(sql, params)).rows[0]!;
    const count = async (table: string) => (await client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;

    const stream = await one<{ id: string }>(`insert into reference_items (program_id, list, value) values ($1, 'workstream', 'Upgrade maturity') returning id`);
    const category = await one<{ id: string }>(`insert into reference_items (program_id, list, value) values ($1, 'revenue_category', 'Upgrade maturity') returning id`);
    const item = await one<{ id: string }>(`insert into catalog_items (program_id, code, description, pricing) values ($1, 'UPG8-UNIT', 'Upgrade unit', 'Unit') returning id`);
    const venueOf = (code: string, status: string, shared = false) =>
      one<{ id: string }>(`insert into venues (program_id, code, name, plan_status, is_shared) values ($1, $2, $2, $3, $4) returning id`, [programId, code, status, shared]);
    // The fixture's own program-wide venue stays the one; these are ordinary venues with a plan in each state.
    const [draft, submitted, signed] = [await venueOf('UPG8-D', 'draft'), await venueOf('UPG8-S', 'submitted'), await venueOf('UPG8-A', 'signed_off')];
    const shared = await one<{ id: string }>(`select id from venues where program_id = $1 and is_shared and deleted_at is null limit 1`);
    const line = (code: string, venueId: string, model = 'Rate card') =>
      one<{ id: string }>(`insert into forecast_lines (program_id, venue_id, code, workstream_id, revenue_category_id, model) values ($1, $2, $3, $4, $5, $6) returning id`, [programId, venueId, code, stream.id, category.id, model]);
    let order = 500;
    const row = (lineId: string, tier: string) =>
      one<{ id: string }>(`insert into quantity_rows (program_id, line_id, item_id, quantity, tier, sort_order) values ($1, $2, $3, 4, $4, $5) returning id`, [programId, lineId, item.id, tier, order++]);
    const commit = (lineId: string, reference: string, type: string, amount: number) =>
      one<{ id: string }>(`insert into client_commitments (program_id, reference, line_id, type, amount) values ($1, $2, $3, $4, $5) returning id`, [programId, reference, lineId, type, amount]);

    const lines = {
      // Rate-card lines at venues with a plan: with rows they are where the plan is, whatever tier each row had.
      draftRows: await line('UPG8-1', draft.id),
      submittedRows: await line('UPG8-2', submitted.id),
      signedRows: await line('UPG8-3', signed.id),
      // No rows: still an allowance, even on a signed-off plan.
      signedEmpty: await line('UPG8-4', signed.id),
      // The program-wide venue has no plan: the line takes its least firm row tier, never below Estimate.
      sharedMixed: await line('UPG8-5', shared.id),
      sharedActual: await line('UPG8-6', shared.id),
      sharedAllowance: await line('UPG8-7', shared.id),
      // Fixed lines: a contract with its approved change orders is the amount; without one the line is an allowance.
      fixedContract: await line('UPG8-8', draft.id, 'Fixed'),
      fixedBudget: await line('UPG8-9', draft.id, 'Fixed'),
    };
    await row(lines.draftRows.id, 'Allowance');
    await row(lines.draftRows.id, 'Approved');
    await row(lines.submittedRows.id, 'Estimate');
    await row(lines.signedRows.id, 'Allowance');
    await row(lines.sharedMixed.id, 'Approved');
    await row(lines.sharedMixed.id, 'Submitted');
    await row(lines.sharedActual.id, 'Actual');
    await row(lines.sharedActual.id, 'Approved');
    await row(lines.sharedAllowance.id, 'Allowance');
    // Rows left on a Fixed line stay, and stop counting.
    const fixedRow = await row(lines.fixedContract.id, 'Estimate');
    const kept = {
      contract: await commit(lines.fixedContract.id, 'UPG8-C1', 'Fixed Contract', 50000),
      changeOrder: await commit(lines.fixedContract.id, 'UPG8-C2', 'CO Approved', 5000),
      pending: await commit(lines.fixedContract.id, 'UPG8-C3', 'CO Pending', 900),
      invoice: await commit(lines.fixedContract.id, 'UPG8-C4', 'Invoice', 20000),
      budget: await commit(lines.fixedBudget.id, 'UPG8-C5', 'Budget Approved', 7000),
      rateBudget: await commit(lines.draftRows.id, 'UPG8-C6', 'Budget Approved', 100),
    };

    const tables = ['forecast_lines', 'quantity_rows', 'client_commitments', 'venues'];
    const counts = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(t)])));
    const before = await counts();
    try {
      await migrate(db as any, { migrationsFolder: MIGRATIONS });
      // Nothing is removed from the database.
      expect(await counts()).toEqual(before);

      const l = async (id: string) => {
        const r = await one<{ tier: string; revision: string | null; amount: string | null }>(`select tier, revision, amount from forecast_lines where id = $1`, [id]);
        return [r.tier, r.amount === null ? null : Number(r.amount)];
      };
      expect(await l(lines.draftRows.id)).toEqual(['Estimate', null]);
      expect(await l(lines.submittedRows.id)).toEqual(['Submitted', null]);
      expect(await l(lines.signedRows.id)).toEqual(['Approved', null]);
      expect(await l(lines.signedEmpty.id)).toEqual(['Allowance', null]);
      expect(await l(lines.sharedMixed.id)).toEqual(['Submitted', null]);
      expect(await l(lines.sharedActual.id)).toEqual(['Approved', null]);
      expect(await l(lines.sharedAllowance.id)).toEqual(['Estimate', null]);
      expect(await l(lines.fixedContract.id)).toEqual(['Approved', 55000]);
      expect(await l(lines.fixedBudget.id)).toEqual(['Allowance', null]);
      expect(await count(`forecast_lines where revision is not null or approved_amount is not null`)).toBe(0);
      expect(await count(`quantity_rows where held`)).toBe(0);

      // Budgets, contracts and change orders are kept as removed rows with the reason; invoices stay live.
      const c = (id: string) => one<{ live: boolean; reason: string | null; type: string }>(`select deleted_at is null as live, delete_reason as reason, type from client_commitments where id = $1`, [id]);
      for (const k of ['contract', 'changeOrder', 'pending', 'budget', 'rateBudget'] as const) {
        expect(await c(kept[k].id), k).toMatchObject({ live: false, reason: 'Retired with line maturity: the only client record is an invoice.' });
      }
      expect(await c(kept.invoice.id)).toEqual({ live: true, reason: null, type: 'Invoice' });
      await expect(client.query(`update client_commitments set deleted_at = null where id = $1`, [kept.contract.id])).rejects.toThrow(/client_commitments_invoice_only/);

      // The app reads them: the fixed line counts its amount with the invoiced part as Actual, and its old rows are shown but can only be removed.
      const app = await buildApp({ db, authMode: 'dev', sessionSecret: 'test-secret' });
      try {
        const admin = (await client.query<{ id: string }>(`select id from users where is_system_admin limit 1`)).rows[0]!;
        const login = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: admin.id } });
        const cookies = { rf_session: login.cookies.find((x) => x.name === 'rf_session')!.value };
        const get = async (id: string) => (await app.inject({ url: `/programs/${programId}/lines/${id}`, cookies })).json();
        const fixed = await get(lines.fixedContract.id);
        expect(fixed).toMatchObject({ tier: 'Approved', amount: 55000, revenueBasis: 'Amount', revenueEac: 55000, clientInvoiced: 20000, rateCardRevenue: 0 });
        expect(fixed.rows).toHaveLength(1);
        const edit = await app.inject({ method: 'PATCH', url: `/programs/${programId}/lines/${lines.fixedContract.id}/rows/${fixedRow.id}`, payload: { quantity: 9, version: fixed.rows[0].version }, cookies });
        expect(edit.statusCode).toBe(400);
        const gone = await app.inject({ method: 'DELETE', url: `/programs/${programId}/lines/${lines.fixedContract.id}/rows/${fixedRow.id}`, payload: { reason: 'Fixed lines have no quantity rows', version: fixed.rows[0].version }, cookies });
        expect(gone.statusCode, gone.body).toBe(200);
        // A line that had only a client budget counts its revenue assumption again (it has none here).
        expect(await get(lines.fixedBudget.id)).toMatchObject({ tier: 'Allowance', revenueBasis: 'Assumption', revenueEac: 0 });
        expect(await get(lines.signedRows.id)).toMatchObject({ tier: 'Approved', onPlan: true, revenueBasis: 'Rate card', steps: [] });
        expect((await get(lines.sharedMixed.id)).steps.map((s: { step: string }) => s.step)).toEqual(['approve']);
        expect((await app.inject({ url: `/programs/${programId}/commitments`, cookies })).json().map((x: { reference: string }) => x.reference)).toContain('UPG8-C4');
        expect((await app.inject({ url: `/programs/${programId}/cockpit`, cookies })).statusCode).toBe(200);
      } finally {
        await app.close();
      }
    } finally {
      await client.close();
    }
  }, 60_000);
});

describe('upgrading purchase orders, invoices, risks and drawdowns from before they were links', () => {
  it('links orders to supplier records and risks to their owners, numbers the drawdowns, and settles what would break the new rules', async () => {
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
    // The schema as it stood just before orders and risks were linked.
    await upTo(journal.entries.findIndex((e) => e.tag === '0027_order_risk_links'));
    const programId = (fixture.tables.programs as { id: string }[])[0]!.id;
    const one = async <T>(sql: string, params: unknown[] = [programId]) => (await client.query<T>(sql, params)).rows[0]!;
    const count = async (table: string) => (await client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;

    const stream = await one<{ id: string }>(`insert into reference_items (program_id, list, value) values ($1, 'workstream', 'Upgrade orders') returning id`);
    const category = await one<{ id: string }>(`insert into reference_items (program_id, list, value) values ($1, 'revenue_category', 'Upgrade orders') returning id`);
    const venue = await one<{ id: string }>(`select id from venues where program_id = $1 and deleted_at is null limit 1`);
    const line = await one<{ id: string }>(`insert into forecast_lines (program_id, venue_id, code, workstream_id, revenue_category_id, model) values ($1, $2, 'UPG9-1', $3, $4, 'Rate card') returning id`, [programId, venue.id, stream.id, category.id]);
    const member = await one<{ id: string; name: string }>(`select u.id, u.display_name as name from program_members m join users u on u.id = m.user_id where m.program_id = $1 order by u.id limit 1`);

    // Suppliers the program has: one live, one retired, one removed.
    const supplierOf = (name: string, extra = '') => one<{ id: string }>(`insert into suppliers (program_id, name${extra ? ', ' + extra.split('=')[0] : ''}) values ($1, $2${extra ? ', now()' : ''}) returning id`, [programId, name]);
    const acme = await supplierOf('Upgrade Acme');
    const retired = await supplierOf('Upgrade Retired', 'retired_at=now()');
    const removed = await supplierOf('Upgrade Removed', 'deleted_at=now()');
    let n = 0;
    const order = (poNumber: string, supplier: string, status = 'Open', deleted = false) =>
      one<{ id: string }>(
        `insert into purchase_orders (program_id, po_number, supplier, line_id, status, amount, sell_value_covered, created_at, deleted_at) values ($1, $2, $3, $4, $5, 100, 150, now() + ($6 || ' seconds')::interval, $7) returning id`,
        [programId, poNumber, supplier, line.id, status, String(n++), deleted ? new Date() : null],
      );
    const orders = {
      // Matched to the supplier record by name, ignoring capitals and end spaces; retired suppliers are matched too.
      exact: await order('UPG9-P1', 'Upgrade Acme'),
      loose: await order('UPG9-P2', '  upgrade ACME '),
      retired: await order('UPG9-P3', 'Upgrade Retired'),
      // Names Suppliers lack are added once, however they were typed. A removed supplier is not brought back: a new record is added.
      fresh: await order('UPG9-P4', 'Upgrade New Vendor'),
      freshAgain: await order('UPG9-P5', 'upgrade new vendor'),
      wasRemoved: await order('UPG9-P6', 'Upgrade Removed'),
      // No supplier typed: left to be filled in.
      none: await order('UPG9-P7', '  '),
      // A status the app never wrote counted as Open; a number that differs only by capitals gets a number after it.
      oddStatus: await order('UPG9-P8', 'Upgrade Acme', 'Paid'),
      sameNumber: await order('upg9-p1 ', 'Upgrade Acme'),
      // A removed order links too, and its number is free.
      deleted: await order('UPG9-P1', 'Upgrade Acme', 'Open', true),
    };
    const invoice = (poId: string, number: string, at: number) =>
      one<{ id: string }>(`insert into supplier_invoices (program_id, purchase_order_id, invoice_number, amount, created_at) values ($1, $2, $3, 10, now() + ($4 || ' seconds')::interval) returning id`, [programId, poId, number, String(at)]);
    const invoices = { first: await invoice(orders.exact.id, 'UPG9-I1', 0), same: await invoice(orders.exact.id, 'upg9-i1', 1), otherOrder: await invoice(orders.loose.id, 'UPG9-I1', 2) };
    const clientInvoice = (reference: string, at: number) =>
      one<{ id: string }>(`insert into client_commitments (program_id, reference, line_id, type, amount, created_at) values ($1, $2, $3, 'Invoice', 5, now() + ($4 || ' seconds')::interval) returning id`, [programId, reference, line.id, String(at)]);
    const refs = { first: await clientInvoice('UPG9-C1', 0), same: await clientInvoice('Upg9-c1', 1) };

    const risk = (code: string, owner: string, status = 'Open') =>
      one<{ id: string }>(`insert into risks (program_id, code, title, status, probability, min_impact, likely_impact, max_impact, owner) values ($1, $2, $2, $3, 0.5, 1, 2, 3, $4) returning id`, [programId, code, status, owner]);
    const risks = {
      // An owner typed as someone on the team becomes a link; any other owner is left empty. Codes are kept.
      member: await risk('UPG9-WEATHER', ` ${member.name.toUpperCase()} `),
      stranger: await risk('R-007', 'Somebody Else'),
      oddStatus: await risk('UPG9-ODD', '', 'Parked'),
    };
    const draw = (status: string, at: number, deleted = false) =>
      one<{ id: string }>(
        `insert into contingency_drawdowns (program_id, risk_id, line_id, amount, date, status, created_at, deleted_at) values ($1, $2, $3, 10, '2030-01-01', $4, now() + ($5 || ' seconds')::interval, $6) returning id`,
        [programId, risks.member.id, line.id, status, String(at), deleted ? new Date() : null],
      );
    const had = await count(`contingency_drawdowns where program_id = '${programId}'`);
    const draws = { first: await draw('Approved', 100), removed: await draw('Pending', 101, true), odd: await draw('Parked', 102) };

    const tables = ['purchase_orders', 'supplier_invoices', 'client_commitments', 'risks', 'contingency_drawdowns'];
    const counts = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(t)])));
    const before = await counts();
    const suppliersBefore = await count('suppliers');
    try {
      await migrate(db as any, { migrationsFolder: MIGRATIONS });
      // Nothing is removed from the database; only the two suppliers the orders named and Suppliers lacked are added.
      expect(await counts()).toEqual(before);
      expect(await count('suppliers')).toBe(suppliersBefore + 2);

      const po = (id: string) => one<{ number: string; supplier: string | null; id: string | null; status: string; covered: string }>(
        `select p.po_number as number, s.name as supplier, p.supplier_id as id, p.status, p.sell_value_covered as covered from purchase_orders p left join suppliers s on s.id = p.supplier_id where p.id = $1`, [id]);
      expect(await po(orders.exact.id)).toMatchObject({ number: 'UPG9-P1', id: acme.id, covered: '150' });
      expect(await po(orders.loose.id)).toMatchObject({ id: acme.id });
      expect(await po(orders.retired.id)).toMatchObject({ id: retired.id });
      const fresh = await po(orders.fresh.id);
      expect(fresh.supplier).toBe('Upgrade New Vendor');
      expect((await po(orders.freshAgain.id)).id).toBe(fresh.id);
      const again = await po(orders.wasRemoved.id);
      expect(again.supplier).toBe('Upgrade Removed');
      expect(again.id).not.toBe(removed.id);
      expect(await po(orders.none.id)).toMatchObject({ id: null, supplier: null });
      expect(await po(orders.oddStatus.id)).toMatchObject({ status: 'Open' });
      expect(await po(orders.sameNumber.id)).toMatchObject({ number: 'upg9-p1 (2)', id: acme.id });
      expect(await po(orders.deleted.id)).toMatchObject({ number: 'UPG9-P1', id: acme.id });

      const text = async (table: string, column: string, id: string) => (await one<{ v: string }>(`select ${column} as v from ${table} where id = $1`, [id])).v;
      expect(await text('supplier_invoices', 'invoice_number', invoices.first.id)).toBe('UPG9-I1');
      expect(await text('supplier_invoices', 'invoice_number', invoices.same.id)).toBe('upg9-i1 (2)');
      // The same number on another order stays: the app holds that rule for what is entered from now on.
      expect(await text('supplier_invoices', 'invoice_number', invoices.otherOrder.id)).toBe('UPG9-I1');
      expect(await text('client_commitments', 'reference', refs.first.id)).toBe('UPG9-C1');
      expect(await text('client_commitments', 'reference', refs.same.id)).toBe('Upg9-c1 (2)');

      const r = (id: string) => one<{ code: string; owner: string | null; status: string }>(`select code, owner_id as owner, status from risks where id = $1`, [id]);
      expect(await r(risks.member.id)).toEqual({ code: 'UPG9-WEATHER', owner: member.id, status: 'Open' });
      expect(await r(risks.stranger.id)).toEqual({ code: 'R-007', owner: null, status: 'Open' });
      expect(await r(risks.oddStatus.id)).toMatchObject({ status: 'Closed' });

      // Drawdowns are numbered in the order they were logged, removed ones included, after any the program already had.
      const d = (id: string) => one<{ number: string; status: string }>(`select number, status from contingency_drawdowns where id = $1`, [id]);
      const num = (k: number) => `D-${String(had + k).padStart(3, '0')}`;
      expect(await d(draws.first.id)).toEqual({ number: num(1), status: 'Approved' });
      expect(await d(draws.removed.id)).toEqual({ number: num(2), status: 'Pending' });
      expect(await d(draws.odd.id)).toEqual({ number: num(3), status: 'Rejected' });

      // The app reads them, gives the next risk and drawdown the next numbers, and holds the new rules.
      const app = await buildApp({ db, authMode: 'dev', sessionSecret: 'test-secret' });
      try {
        const admin = (await client.query<{ id: string }>(`select id from users where is_system_admin limit 1`)).rows[0]!;
        const login = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: admin.id } });
        const cookies = { rf_session: login.cookies.find((x) => x.name === 'rf_session')!.value };
        const get = async (path: string) => (await app.inject({ url: `/programs/${programId}${path}`, cookies })).json();
        const post = (path: string, payload: unknown) => app.inject({ method: 'POST', url: `/programs/${programId}${path}`, payload: payload as object, cookies });
        const listed = (await get('/purchase-orders')).filter((p: { poNumber: string }) => p.poNumber.toLowerCase().startsWith('upg9'));
        expect(listed.map((p: { poNumber: string; supplier: string; supplierRetired: boolean }) => [p.poNumber, p.supplier, p.supplierRetired])).toEqual([
          ['UPG9-P1', 'Upgrade Acme', false], ['upg9-p1 (2)', 'Upgrade Acme', false], ['UPG9-P2', 'Upgrade Acme', false], ['UPG9-P3', 'Upgrade Retired', true], ['UPG9-P4', 'Upgrade New Vendor', false],
          ['UPG9-P5', 'Upgrade New Vendor', false], ['UPG9-P6', 'Upgrade Removed', false], ['UPG9-P7', '', false], ['UPG9-P8', 'Upgrade Acme', false],
        ]);
        expect((await get('/suppliers')).find((s: { id: string }) => s.id === acme.id)).toMatchObject({ orders: 4 });
        const seen = (await get('/risks')).find((x: { id: string }) => x.id === risks.member.id);
        expect(seen).toMatchObject({ code: 'UPG9-WEATHER', ownerId: member.id, owner: member.name, ownerLeft: false });
        // R-007 was typed before, so the next code the app gives is past it.
        const made = await post('/risks', { title: 'After the upgrade', probability: 0.1, min: 1, mostLikely: 2, max: 3 });
        expect(made.statusCode, made.body).toBe(201);
        expect(Number(made.json().code.slice(2))).toBeGreaterThanOrEqual(8);
        const drawn = await post('/drawdowns', { riskId: risks.member.id, lineId: line.id, amount: 0.01, date: '2030-01-02' });
        expect(drawn.statusCode, drawn.body).toBe(201);
        expect(drawn.json().number).toBe(num(4));
        expect((await post('/purchase-orders', { poNumber: 'UPG9-p2', supplierId: acme.id, lineId: line.id, amount: 1 })).statusCode).toBe(409);
        expect((await app.inject({ url: `/programs/${programId}/cockpit`, cookies })).statusCode).toBe(200);
      } finally {
        await app.close();
      }
    } finally {
      await client.close();
    }
  }, 60_000);
});

describe('upgrading supplier quotes from before a supplier assignment said who does the work', () => {
  it('turns the shares on quotes into assignments for the whole program, so every item costs what it did', async () => {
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
    // The schema as it stood while a quote still carried its share.
    await upTo(journal.entries.findIndex((e) => e.tag === '0028_supplier_assignments'));
    const programId = (fixture.tables.programs as { id: string }[])[0]!.id;
    const one = async <T>(sql: string, params: unknown[] = [programId]) => (await client.query<T>(sql, params)).rows[0]!;
    const count = async (table: string) => (await client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;

    const supplierOf = (name: string) => one<{ id: string }>(`insert into suppliers (program_id, name) values ($1, $2) returning id`, [programId, name]);
    const [a, b, c, gone] = [await supplierOf('Upgrade Split A'), await supplierOf('Upgrade Split B'), await supplierOf('Upgrade Split C'), await supplierOf('Upgrade Split Gone')];
    await client.query(`update suppliers set deleted_at = now() where id = $1`, [gone.id]);
    const itemOf = (code: string) => one<{ id: string }>(`insert into catalog_items (program_id, code, description) values ($1, $2, $2) returning id`, [programId, code]);
    const quote = (item: { id: string }, supplier: { id: string }, rate: number, share: number, status = 'Quoted', deleted = false) =>
      one<{ id: string }>(
        `insert into supplier_rates (program_id, supplier_id, item_id, status, rate, share, deleted_at) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [programId, supplier.id, item.id, status, rate, share, deleted ? new Date() : null],
      );
    const items = {
      // Two live quotes split 25 / 75: the blend was 10 × 0.25 + 20 × 0.75 = 17.5.
      split: await itemOf('UPG10-SPLIT'),
      // Shares that did not add up to 100% were blended by weight and flagged: (10 × 0.5 + 20 × 0.3) / 0.8 = 13.75.
      short: await itemOf('UPG10-SHORT'),
      // One live quote, whatever its share, was the item's rate: it needs no assignment.
      single: await itemOf('UPG10-SINGLE'),
      // An Expired quote, a removed quote and a removed supplier's quote never counted.
      oneLive: await itemOf('UPG10-ONE-LIVE'),
      // A live quote with no share was left out of the blend.
      zero: await itemOf('UPG10-ZERO'),
    };
    await quote(items.split, a, 10, 0.25);
    await quote(items.split, b, 20, 0.75, 'Signed');
    await quote(items.short, a, 10, 0.5);
    await quote(items.short, b, 20, 0.3);
    await quote(items.single, a, 30, 0.5);
    await quote(items.oneLive, a, 40, 1);
    await quote(items.oneLive, b, 99, 1, 'Expired');
    await quote(items.oneLive, c, 99, 1, 'Quoted', true);
    await quote(items.oneLive, gone, 99, 1);
    await quote(items.zero, a, 50, 1);
    await quote(items.zero, b, 99, 0);

    const quotesBefore = await count('supplier_rates');
    try {
      await upTo(journal.entries.findIndex((e) => e.tag === '0030_imports_snapshots_guards'));
      // No quote is removed and the share each carried is still stored, read by nothing until the column goes in 0030.
      expect(await count('supplier_rates')).toBe(quotesBefore);
      expect((await one<{ share: string }>(`select share from supplier_rates where item_id = $1 and supplier_id = $2`, [items.split.id, a.id])).share).toBe('0.25');
      await migrate(db as any, { migrationsFolder: MIGRATIONS });
      expect(await count('supplier_rates')).toBe(quotesBefore);

      const assigned = async (item: { id: string }) =>
        (
          await client.query<{ supplier: string; share: string; venue_id: string | null; line_id: string | null }>(
            `select s.name as supplier, x.share, a.venue_id, a.line_id from supplier_assignments a join supplier_assignment_shares x on x.assignment_id = a.id join suppliers s on s.id = x.supplier_id
             where a.item_id = $1 and a.deleted_at is null order by s.name`,
            [item.id],
          )
        ).rows.map((r) => [r.supplier, Number(r.share), r.venue_id, r.line_id]);
      // The shares are carried as they were stored, for the whole program.
      expect(await assigned(items.split)).toEqual([['Upgrade Split A', 0.25, null, null], ['Upgrade Split B', 0.75, null, null]]);
      expect(await assigned(items.short)).toEqual([['Upgrade Split A', 0.5, null, null], ['Upgrade Split B', 0.3, null, null]]);
      expect(await assigned(items.single)).toEqual([]);
      expect(await assigned(items.oneLive)).toEqual([]);
      expect(await assigned(items.zero)).toEqual([['Upgrade Split A', 1, null, null]]);

      // The app costs each item as it did before the upgrade.
      const app = await buildApp({ db, authMode: 'dev', sessionSecret: 'test-secret' });
      try {
        const admin = (await client.query<{ id: string }>(`select id from users where is_system_admin limit 1`)).rows[0]!;
        const login = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: admin.id } });
        const cookies = { rf_session: login.cookies.find((x) => x.name === 'rf_session')!.value };
        const get = async (path: string) => (await app.inject({ url: `/programs/${programId}${path}`, cookies })).json();
        const catalog = new Map<string, any>((await get('/catalog')).map((i: { code: string }) => [i.code, i]));
        expect(catalog.get('UPG10-SPLIT')).toMatchObject({ supplierRate: 17.5, supplierBasis: 'Quoted', costedVia: 'program', costedFrom: ['Upgrade Split A', 'Upgrade Split B'] });
        expect(catalog.get('UPG10-SHORT').supplierRate).toBeCloseTo(13.75, 9);
        expect(catalog.get('UPG10-SHORT').check).toBe('Assignment shares ≠ 100%');
        expect(catalog.get('UPG10-SINGLE')).toMatchObject({ supplierRate: 30, costedVia: 'quote', costedFrom: ['Upgrade Split A'] });
        expect(catalog.get('UPG10-ONE-LIVE')).toMatchObject({ supplierRate: 40, costedVia: 'quote' });
        expect(catalog.get('UPG10-ZERO')).toMatchObject({ supplierRate: 50, costedVia: 'program', costedFrom: ['Upgrade Split A'] });
        const listed = (await get('/supplier-assignments')).filter((x: { item: { code: string } | null }) => x.item?.code.startsWith('UPG10'));
        expect(listed.map((x: { item: { code: string }; place: string }) => [x.item.code, x.place]).sort()).toEqual([['UPG10-SHORT', 'program'], ['UPG10-SPLIT', 'program'], ['UPG10-ZERO', 'program']]);
        // A supplier carried onto an assignment is in use: it is retired, not deleted.
        expect((await get('/suppliers')).find((s: { id: string }) => s.id === b.id)).toMatchObject({ assignments: 2 });
      } finally {
        await app.close();
      }
    } finally {
      await client.close();
    }
  });
});

describe('upgrading the team plan from before its fields were links', () => {
  it('links workstreams, roles, assumptions and picked positions, gives each workstream a team, and keeps every typed value', async () => {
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
    // The schema as it stood while a position named its workstream, role and assumptions by text.
    await upTo(journal.entries.findIndex((e) => e.tag === '0029_team_links'));
    const programId = (fixture.tables.programs as { id: string }[])[0]!.id;
    const one = async <T>(sql: string, params: unknown[] = [programId]) => (await client.query<T>(sql, params)).rows[0]!;
    const rows = async <T>(sql: string, params: unknown[] = [programId]) => (await client.query<T>(sql, params)).rows;

    await client.query(`insert into reference_items (program_id, list, value, sort_order) values ($1, 'workstream', 'Upgrade Existing', 900)`, [programId]);
    const role = await one<{ id: string }>(`insert into catalog_items (program_id, code, description, pricing) values ($1, 'UPG11-ROLE', 'Upgrade role', 'Labor') returning id`);
    const def = await one<{ id: string }>(`insert into assumption_defs (program_id, key, description, purpose, value_type) values ($1, 'UPG11-BEN', 'Upgrade benefits', 'Team cost rate', 'Percentage') returning id`);
    // Each record a second after the last, so "the later one" is certain even when two inserts share a clock tick.
    let clock = Date.parse('2029-01-01T00:00:00Z');
    const tick = () => new Date((clock += 1000)).toISOString();
    const position = (code: string, area: string, tier: string, extra: { role?: string; benefits?: string; employment?: string } = {}) =>
      one<{ id: string }>(
        `insert into team_positions (program_id, code, area, title, employment, role_code, tier, benefits_assumption_key, weeks, created_at) values ($1, $2, $3, $2, $4, $5, $6, $7, '{"2029-06-04": 1}', $8) returning id`,
        [programId, code, area, extra.employment ?? 'Employee', extra.role ?? '', tier, extra.benefits ?? '', tick()],
      );
    const p1 = await position('UPG-1', 'Upgrade Team', 'Estimate', { role: 'UPG11-ROLE', benefits: 'UPG11-BEN' });
    const p2 = await position('UPG-2', ' upgrade existing', 'Actual', { role: 'NOPE', benefits: 'MISSING', employment: 'Temp' });
    const p3 = await position('UPG-3', '', 'Allowance');
    const p4 = await position('upg-1 ', 'upgrade team', 'Actual');
    const person = (name: string, start: string, extra: { end?: string; replaces?: string; status?: string; reason?: string } = {}) =>
      one<{ id: string }>(
        `insert into team_people (program_id, position_id, name, status, start_date, end_date, end_reason, replaces_id, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
        [programId, p1.id, name, extra.status ?? 'Confirmed', start, extra.end ?? null, extra.reason ?? '', extra.replaces ?? null, tick()],
      );
    const ann = await person('Ann', '2029-06-04', { end: '2029-06-08', reason: 'Quit' });
    const annAgain = await person(' ann', '2029-06-04', { status: 'Hired' });
    const bob = await person('Bob', '2029-06-11', { replaces: ann.id });
    const cid = await person('Cid', '2029-06-18', { replaces: ann.id });
    const dee = await person('Dee', '2029-06-18', { replaces: '00000000-0000-0000-0000-000000000000' });
    const rule = (name: string, extra: { basis?: string; applies?: string; key?: string; picks?: string[] } = {}) =>
      one<{ id: string }>(
        `insert into team_one_time_rules (program_id, name, basis, assumption_key, applies_to, position_ids, created_at) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [programId, name, extra.basis ?? 'Salary %', extra.key ?? '', extra.applies ?? 'All', JSON.stringify(extra.picks ?? []), tick()],
      );
    const onboard = await rule('Onboard', { key: 'UPG11-BEN', applies: 'Positions', picks: [p1.id, p2.id, '00000000-0000-0000-0000-000000000000'] });
    const onboardAgain = await rule('onboard ', { basis: 'Weird', applies: 'Some', key: 'NOTHING' });

    const positionsBefore = (await one<{ n: number }>(`select count(*)::int as n from team_positions`, [])).n;
    try {
      // The typed values are kept until 0030 removes the columns, read by nothing.
      await upTo(journal.entries.findIndex((e) => e.tag === '0030_imports_snapshots_guards'));
      expect((await one<{ n: number }>(`select count(*)::int as n from team_positions`, [])).n).toBe(positionsBefore);
      const pos = async (id: string) =>
        one<{ code: string; area: string; workstream: string; role_item_id: string | null; legacy_role_code: string | null; benefits_assumption_id: string | null; employment: string }>(
          `select p.code, p.area, w.value as workstream, p.role_item_id, p.legacy_role_code, p.benefits_assumption_id, p.employment from team_positions p join reference_items w on w.id = p.workstream_id where p.id = $1`,
          [id],
        );
      // A workstream the list lacked is added once; one it had under other capitals links to it; none becomes Unassigned. The typed name is kept.
      expect(await pos(p1.id)).toMatchObject({ code: 'UPG-1', area: 'Upgrade Team', workstream: 'Upgrade Team', role_item_id: role.id, legacy_role_code: null, benefits_assumption_id: def.id });
      expect(await pos(p2.id)).toMatchObject({ workstream: 'Upgrade Existing', role_item_id: null, legacy_role_code: 'NOPE', benefits_assumption_id: null, employment: 'Employee' });
      expect((await pos(p3.id)).workstream).toBe('Unassigned');
      // A code that differs only by capitals and end spaces gets a number.
      expect(await pos(p4.id)).toMatchObject({ code: 'upg-1 (2)', workstream: 'Upgrade Team' });
      expect((await rows<{ n: number }>(`select count(*)::int as n from reference_items where program_id = $1 and list = 'workstream' and lower(value) = 'upgrade team'`))[0]!.n).toBe(1);

      // Each workstream's team takes the least firm tier among its positions; Actual counts as Approved.
      const teams = new Map(
        (await rows<{ value: string; tier: string }>(`select w.value, t.tier from team_workstreams t join reference_items w on w.id = t.workstream_id where t.program_id = $1`)).map((t) => [t.value, t.tier]),
      );
      expect(teams.get('Upgrade Team')).toBe('Estimate');
      expect(teams.get('Upgrade Existing')).toBe('Approved');
      expect(teams.get('Unassigned')).toBe('Allowance');

      // People: list values, duplicates, and who replaces whom.
      const people = new Map((await rows<{ id: string; name: string; status: string; end_reason: string; replaces_id: string | null }>(`select id, name, status, end_reason, replaces_id from team_people where program_id = $1`)).map((x) => [x.id, x]));
      expect(people.get(ann.id)).toMatchObject({ name: 'Ann', end_reason: 'End of role' });
      expect(people.get(annAgain.id)).toMatchObject({ name: 'ann (2)', status: 'Confirmed' });
      expect(people.get(bob.id)!.replaces_id).toBe(ann.id);
      expect(people.get(cid.id)!.replaces_id).toBeNull();
      expect(people.get(dee.id)!.replaces_id).toBeNull();

      // One-time costs: names, list values, the assumption link and the picked positions.
      const rules = new Map((await rows<{ id: string; name: string; basis: string; applies_to: string; assumption_id: string | null }>(`select id, name, basis, applies_to, assumption_id from team_one_time_rules where program_id = $1`)).map((r) => [r.id, r]));
      expect(rules.get(onboard.id)).toMatchObject({ name: 'Onboard', assumption_id: def.id });
      expect(rules.get(onboardAgain.id)).toMatchObject({ name: 'onboard (2)', basis: 'Per person', applies_to: 'All', assumption_id: null });
      const picks = (await rows<{ position_id: string }>(`select position_id from team_one_time_rule_positions where rule_id = $1`, [onboard.id])).map((r) => r.position_id).sort();
      expect(picks).toEqual([p1.id, p2.id].sort());

      await migrate(db as any, { migrationsFolder: MIGRATIONS });
      expect((await one<{ n: number }>(`select count(*)::int as n from team_positions`, [])).n).toBe(positionsBefore);
      // The app reads the plan through the links.
      const app = await buildApp({ db, authMode: 'dev', sessionSecret: 'test-secret' });
      try {
        const admin = (await client.query<{ id: string }>(`select id from users where is_system_admin limit 1`)).rows[0]!;
        const login = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: admin.id } });
        const cookies = { rf_session: login.cookies.find((x) => x.name === 'rf_session')!.value };
        const team = (await app.inject({ url: `/programs/${programId}/team`, cookies })).json();
        const view = new Map<string, any>(team.positions.map((p: { id: string }) => [p.id, p]));
        expect(view.get(p1.id)).toMatchObject({ area: 'Upgrade Team', tier: 'Estimate', roleCode: 'UPG11-ROLE', roleInCatalog: true, benefitsAssumptionKey: 'UPG11-BEN' });
        expect(view.get(p2.id)).toMatchObject({ area: 'Upgrade Existing', tier: 'Approved', roleCode: 'NOPE', roleInCatalog: false, revenue: 0 });
        expect(team.oneTime.rules.find((r: { id: string }) => r.id === onboard.id)).toMatchObject({ assumptionKey: 'UPG11-BEN', positionIds: expect.arrayContaining([p1.id, p2.id]) });
        // A new position gets the next generated code; codes typed before are kept.
        const created = await app.inject({ method: 'POST', url: `/programs/${programId}/team/positions`, cookies, payload: { workstreamId: (await one<{ id: string }>(`select workstream_id as id from team_positions where id = $1`, [p3.id])).id, title: 'New' } });
        expect(created.statusCode, created.body).toBe(201);
        expect(created.json().code).toMatch(/^P-\d{3,}$/);
      } finally {
        await app.close();
      }
    } finally {
      await client.close();
    }
  });
});
