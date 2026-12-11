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
