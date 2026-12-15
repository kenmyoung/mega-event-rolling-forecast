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
import { QUANTITY_TIERS, STARTER_BANDS, STARTER_ROLES } from '@rolling-forecast/domain';
import { readBands } from '../src/access.js';
import { buildApp } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { seedDemo } from '../src/db/seed.js';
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
      expect(n, `rows in ${t}`).toBe(rows.length);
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
