import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { buildApp } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { seedDemo } from '../src/db/seed.js';

/** A fresh in-memory Postgres (PGlite) with migrations and demo data, plus the API on top. */
export async function setup() {
  const client = new PGlite();
  const db = drizzle(client, { schema }) as unknown as Db;
  await migrate(db as any, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  const seeded = await seedDemo(db);
  const app = await buildApp({ db, authMode: 'dev', sessionSecret: 'test-secret' });
  const users = (await app.inject({ url: '/auth/dev-users' })).json() as { id: string; email: string }[];
  const userId = (email: string) => users.find((u) => u.email === email)!.id;

  /** A session cookie for a demo user. */
  async function cookie(email: string) {
    const res = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: userId(email) } });
    return res.cookies.find((c) => c.name === 'rf_session')!.value;
  }

  /** Signs in as a demo user and returns a request helper carrying their cookie. */
  async function as(email: string) {
    const value = await cookie(email);
    return (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
      app.inject({ method, url, payload: payload as any, cookies: { rf_session: value } });
  }

  return { app, db, client, programId: seeded.programId!, userId, as, cookie, close: async () => { await app.close(); await client.close(); } };
}
