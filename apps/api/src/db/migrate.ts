import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client.js';
import { config } from '../config.js';

// Brings the database up to date. Safe to run every time: applied migrations
// are skipped. pnpm dev runs it before starting.
const { db, close } = createDb(config.databaseUrl);
try {
  await migrate(db as any, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
  console.log('Database is up to date.');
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
