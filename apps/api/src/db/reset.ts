// Starts the database again from blank: every table is dropped and recreated
// empty, with no demo data, and one system admin is added so someone can sign
// in and create the first program. A backup is taken first.
//
//   pnpm db:reset
//   pnpm db:reset --email you@example.com --name "Your Name"

import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { config } from '../config.js';
import { backup } from './backup.js';
import { createDb, type Db } from './client.js';
import { users } from './schema.js';

const folder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** Drops everything the application owns and rebuilds the empty tables. */
export async function resetDatabase(db: Db, migrationsFolder = folder, run: (db: Db, folder: string) => Promise<void> = (d, f) => migrate(d as any, { migrationsFolder: f })) {
  await db.execute(sql`drop schema if exists drizzle cascade`);
  await db.execute(sql`drop schema public cascade`);
  await db.execute(sql`create schema public`);
  await run(db, migrationsFolder);
}

/** Adds the first person: a system admin, who can create programs and sits outside program roles. */
export async function addSystemAdmin(db: Db, who: { email: string; displayName: string }) {
  const [row] = await db.insert(users).values({ email: who.email.trim().toLowerCase(), displayName: who.displayName.trim(), isSystemAdmin: true }).returning({ id: users.id, email: users.email, displayName: users.displayName });
  return row!;
}

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const { db, close } = createDb(config.databaseUrl);
  try {
    const [had] = (await db.execute(sql`select to_regclass('public.programs') as t`)).rows as { t: string | null }[];
    if (had?.t && process.env.BACKUP_BEFORE_MIGRATE !== 'off') {
      try {
        console.log(`Backed up the current database first to ${await backup(config.databaseUrl, 'before-reset')}`);
      } catch (e) {
        throw new Error(`Couldn't back up before the reset, so nothing was changed. ${e instanceof Error ? e.message : e}`);
      }
    }
    await resetDatabase(db);
    const admin = await addSystemAdmin(db, { email: arg('email') ?? 'admin@example.com', displayName: arg('name') ?? 'System admin' });
    console.log(`The database is blank. Sign in as ${admin.displayName} (${admin.email}) and create a program.`);
  } catch (err) {
    console.error('Reset failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await close();
  }
}
