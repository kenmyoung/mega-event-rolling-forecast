// Upgrade fixtures: a populated database frozen at a release, so tests can
// prove that every later migration keeps existing data (data protection).
//
// A fixture records which migrations had run, with their hashes, and every
// row of every table. To add one at a release: pnpm --filter @rolling-forecast/api db:upgrade-fixture

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PGlite } from '@electric-sql/pglite';

export const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));
export const FIXTURES = fileURLToPath(new URL('../../../../test-data/upgrade', import.meta.url));

export interface Fixture {
  version: string;
  migrations: { hash: string; created_at: string }[];
  tables: Record<string, Record<string, unknown>[]>;
}

/** Every base table in the public schema, in name order. */
export async function tableNames(client: PGlite): Promise<string[]> {
  const r = await client.query<{ name: string }>(`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`);
  return r.rows.map((x) => x.name);
}

export async function dump(client: PGlite, version: string): Promise<Fixture> {
  const migrations = (await client.query<{ hash: string; created_at: string }>(`select hash, created_at::text from drizzle.__drizzle_migrations order by id`)).rows;
  const tables: Fixture['tables'] = {};
  for (const t of await tableNames(client)) {
    const r = await client.query<{ rows: Record<string, unknown>[] | null }>(`select json_agg(t order by t::text) as rows from public."${t}" t`);
    tables[t] = r.rows[0]?.rows ?? [];
  }
  return { version, migrations, tables };
}

/** A copy of the migrations folder holding only the first n migrations. */
export function migrationsUpTo(n: number): { folder: string; cleanup: () => void } {
  const folder = mkdtempSync(join(tmpdir(), 'migrations-'));
  cpSync(MIGRATIONS, folder, { recursive: true });
  const path = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(path, 'utf8'));
  journal.entries = journal.entries.slice(0, n);
  writeFileSync(path, JSON.stringify(journal));
  return { folder, cleanup: () => rmSync(folder, { recursive: true, force: true }) };
}

/** Loads a fixture's rows into a database at the fixture's schema. Triggers and foreign keys are off while loading. */
export async function load(client: PGlite, f: Fixture) {
  await client.exec(`set session_replication_role = replica`);
  for (const [t, rows] of Object.entries(f.tables)) {
    if (rows.length) await client.query(`insert into public."${t}" select * from json_populate_recordset(null::public."${t}", $1::json)`, [JSON.stringify(rows)]);
  }
  await client.exec(`set session_replication_role = origin`);
  // Move sequences past the loaded ids.
  const seqs = await client.query<{ tbl: string; col: string; seq: string }>(
    `select c.table_name as tbl, c.column_name as col, pg_get_serial_sequence('public."' || c.table_name || '"', c.column_name) as seq
       from information_schema.columns c where c.table_schema = 'public' and c.column_default like 'nextval%'`,
  );
  for (const s of seqs.rows) if (s.seq) await client.query(`select setval('${s.seq}', greatest((select coalesce(max("${s.col}"), 0) from public."${s.tbl}"), 1))`);
}
