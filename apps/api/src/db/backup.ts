// Backups of the local database, so an update or a mistake never costs data.
//
//   pnpm backup [label]       write backups/forecast-<time>[-label].dump
//   pnpm restore [file]       list backups, or restore one (after backing up the current state)
//
// pnpm dev also takes a backup before it applies new migrations. Backups use
// pg_dump's custom format, run inside the Docker database container when it
// is up (so the client matches the server), otherwise with pg_dump on PATH.
// Hosted environments use the platform's own backups instead (NFR-09/10).

import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
export const BACKUP_DIR = process.env.BACKUP_DIR ? resolve(process.env.BACKUP_DIR) : join(REPO_ROOT, 'backups');
/** Automatic backups (before migrations and restores) kept; manual ones are never removed. */
const KEEP_AUTOMATIC = 20;
const AUTO_LABELS = ['before-update', 'before-restore'];

/** dump: database → custom-format file. toSql: custom-format file → SQL script. apply: SQL script → database, in one transaction. */
type Runner = { kind: 'docker' | 'local'; dump: string[]; toSql: string[]; apply: string[] };

/** Docker when the compose database is running, otherwise the local client tools. */
function runner(databaseUrl: string): Runner {
  const url = new URL(databaseUrl);
  const db = url.pathname.slice(1);
  const user = decodeURIComponent(url.username);
  const ps = spawnSync('docker', ['compose', 'ps', '--status', 'running', '-q', 'db'], { cwd: REPO_ROOT, encoding: 'utf8' });
  if (ps.status === 0 && ps.stdout.trim()) {
    const exec = ['docker', 'compose', 'exec', '-T', 'db'];
    return {
      kind: 'docker',
      dump: [...exec, 'pg_dump', '-U', user, '-Fc', db],
      toSql: [...exec, 'pg_restore', '--no-owner', '-f', '-'],
      apply: [...exec, 'psql', '-U', user, '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '--single-transaction', '-o', '/dev/null', '-f', '-'],
    };
  }
  const local = spawnSync('pg_dump', ['--version'], { encoding: 'utf8' });
  if (local.status === 0) {
    return {
      kind: 'local',
      dump: ['pg_dump', '-Fc', databaseUrl],
      toSql: ['pg_restore', '--no-owner', '-f', '-'],
      apply: ['psql', databaseUrl, '-v', 'ON_ERROR_STOP=1', '-q', '--single-transaction', '-o', '/dev/null', '-f', '-'],
    };
  }
  throw new Error("Can't find a way to back up: start the database with pnpm db:up (Docker), or install the PostgreSQL client tools.");
}

function run(cmd: string[], io: { stdin?: string; stdout?: string }): Promise<void> {
  return new Promise((done, fail) => {
    const inFd = io.stdin ? openSync(io.stdin, 'r') : 'ignore';
    const outFd = io.stdout ? openSync(io.stdout, 'w') : 'inherit';
    const child = spawn(cmd[0]!, cmd.slice(1), { cwd: REPO_ROOT, stdio: [inFd, outFd, 'pipe'] });
    let err = '';
    child.stderr?.on('data', (d) => (err += d));
    child.on('error', fail);
    child.on('close', (code) => {
      if (typeof inFd === 'number') closeSync(inFd);
      if (typeof outFd === 'number') closeSync(outFd);
      code === 0 ? done() : fail(new Error(err.trim() || `${cmd[0]} exited with ${code}`));
    });
  });
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

export interface BackupFile {
  file: string;
  name: string;
  bytes: number;
  at: Date;
  automatic: boolean;
}

export function listBackups(): BackupFile[] {
  if (!existsSync(BACKUP_DIR)) return [];
  return readdirSync(BACKUP_DIR)
    .filter((n) => n.endsWith('.dump'))
    .map((name) => {
      const file = join(BACKUP_DIR, name);
      const s = statSync(file);
      return { file, name, bytes: s.size, at: s.mtime, automatic: AUTO_LABELS.some((l) => name.includes(`-${l}`)) };
    })
    .sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** Writes a backup and returns its path. A failed backup leaves no file behind. */
export async function backup(databaseUrl: string, label = ''): Promise<string> {
  const r = runner(databaseUrl);
  mkdirSync(BACKUP_DIR, { recursive: true });
  const safe = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const base = `forecast-${stamp()}${safe ? `-${safe}` : ''}`;
  let file = join(BACKUP_DIR, `${base}.dump`);
  for (let n = 2; existsSync(file); n++) file = join(BACKUP_DIR, `${base}-${n}.dump`);
  try {
    await run(r.dump, { stdout: file });
  } catch (e) {
    if (existsSync(file)) unlinkSync(file);
    throw e;
  }
  if (statSync(file).size === 0) {
    unlinkSync(file);
    throw new Error('The backup came out empty');
  }
  // Prune old automatic backups only.
  for (const old of listBackups().filter((b) => b.automatic).slice(KEEP_AUTOMATIC)) unlinkSync(old.file);
  return file;
}

/** Restores a backup over the current database, after backing up the current state. */
export async function restore(databaseUrl: string, file: string): Promise<{ safety: string }> {
  const path = existsSync(file) ? resolve(file) : join(BACKUP_DIR, basename(file));
  if (!existsSync(path)) throw new Error(`No backup at ${file}. Run pnpm restore to list backups.`);
  const safety = await backup(databaseUrl, 'before-restore');
  const r = runner(databaseUrl);
  // One transaction: empty the schemas, then load the backup. Emptying first
  // means tables added by later migrations cannot survive beside an older
  // backup and block those migrations from running again. Any error rolls
  // the whole restore back and leaves the database as it was.
  const script = join(tmpdir(), `forecast-restore-${process.pid}.sql`);
  try {
    writeFileSync(script, 'DROP SCHEMA IF EXISTS drizzle CASCADE;\nDROP SCHEMA IF EXISTS public CASCADE;\nCREATE SCHEMA public;\n');
    const body = `${script}.body`;
    await run(r.toSql, { stdin: path, stdout: body });
    appendFileSync(script, readFileSync(body));
    unlinkSync(body);
    await run(r.apply, { stdin: script });
  } finally {
    if (existsSync(script)) unlinkSync(script);
  }
  return { safety };
}

const size = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

async function main() {
  const { config } = await import('../config.js');
  const [command, arg] = process.argv.slice(2);
  try {
    if (command === 'backup') {
      const file = await backup(config.databaseUrl, arg ?? '');
      console.log(`Backed up to ${file} (${size(statSync(file).size)}).`);
    } else if (command === 'restore' && !arg) {
      const all = listBackups();
      if (!all.length) return console.log(`No backups yet in ${BACKUP_DIR}. Take one with: pnpm backup`);
      console.log(`Backups in ${BACKUP_DIR}, newest first:\n`);
      for (const b of all) console.log(`  ${b.name}  ${size(b.bytes)}  ${b.at.toLocaleString()}`);
      console.log('\nRestore one with: pnpm restore <name>   (stop pnpm dev first)');
    } else if (command === 'restore') {
      const { safety } = await restore(config.databaseUrl, arg!);
      console.log(`Restored ${basename(arg!)}. The state before the restore is saved as ${basename(safety)}.`);
      console.log('Start the app with pnpm dev; it brings an older backup up to date automatically.');
      // List anything the restored database cannot check itself. A backup from before the latest update is checked again once pnpm dev brings it up to date.
      const [{ createDb }, { describeReport, integrityCheck }] = await Promise.all([import('./client.js'), import('./integrity.js')]);
      const { db, close } = createDb(config.databaseUrl);
      try {
        for (const line of describeReport(await integrityCheck(db))) console.log(line);
      } catch {
        console.log('The integrity check runs once pnpm dev has brought the database up to date.');
      } finally {
        await close();
      }
    } else {
      console.log('Usage: pnpm backup [label] | pnpm restore [file]');
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
