import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { config } from '../config.js';
import { backup } from './backup.js';
import { createDb, type Db } from './client.js';
import { describeReport, integrityCheck } from './integrity.js';

// Brings the database up to date. Safe to run every time: applied migrations
// are skipped. pnpm dev runs it before starting. When there are new
// migrations for a database that already holds data, it takes a backup
// first (backups/…-before-update.dump), and stops if the backup fails.
// BACKUP_BEFORE_MIGRATE=off skips that, for hosted databases with their own backups.

const folder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** Migrations in the repository that the database has not applied yet, or null for a new database. */
export async function pendingMigrations(db: Db): Promise<number | null> {
  const journal = JSON.parse(readFileSync(`${folder}/meta/_journal.json`, 'utf8')) as { entries: unknown[] };
  const [exists] = (await db.execute(sql`select to_regclass('drizzle.__drizzle_migrations') as t`)).rows as { t: string | null }[];
  if (!exists?.t) return null;
  const [row] = (await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`)).rows as { n: number }[];
  return journal.entries.length - (row?.n ?? 0);
}

const { db, close } = createDb(config.databaseUrl);
try {
  const pending = await pendingMigrations(db);
  if (pending && pending > 0 && process.env.BACKUP_BEFORE_MIGRATE !== 'off') {
    try {
      const file = await backup(config.databaseUrl, 'before-update');
      console.log(`${pending} database ${pending === 1 ? 'update' : 'updates'} to apply. Backed up first to ${file}`);
    } catch (e) {
      throw new Error(`Couldn't back up before updating the database, so nothing was changed. ${e instanceof Error ? e.message : e}`);
    }
  }
  await migrate(db as any, { migrationsFolder: folder });
  console.log('Database is up to date.');
  // After an update, list anything the database cannot check itself. It never stops the update.
  if (pending !== 0) {
    try {
      for (const line of describeReport(await integrityCheck(db))) console.log(line);
    } catch (e) {
      console.error(`Couldn't run the integrity check. ${e instanceof Error ? e.message : e}`);
    }
  }
} catch (err) {
  const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code;
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') {
    console.error(`Can't reach PostgreSQL at ${new URL(config.databaseUrl).host}. Is Docker Desktop running? Start the database with: pnpm db:up`);
  } else {
    console.error('Migration failed:', err instanceof Error ? err.message : err);
  }
  process.exitCode = 1;
} finally {
  await close();
}
