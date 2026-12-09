import type { PgDatabase } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

/** Works with both node-postgres (dev, production) and PGlite (tests). */
export type Db = PgDatabase<any, typeof schema>;

export function createDb(url: string): { db: Db; close: () => Promise<void> } {
  const pool = new pg.Pool({ connectionString: url });
  return { db: drizzle(pool, { schema }) as unknown as Db, close: () => pool.end() };
}

export { schema };
