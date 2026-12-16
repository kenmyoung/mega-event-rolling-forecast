import { fileURLToPath } from 'node:url';
import { COST_COMMITMENT_TIERS, QUANTITY_TIERS, REVENUE_COMMITMENT_TIERS, type BandLists } from '@rolling-forecast/domain';
import type { ProgramInput } from '@rolling-forecast/engine';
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

  /** The id of one of the demo program's roles, by its name. */
  async function roleId(name: string) {
    const admin = await as('admin@example.com');
    const { roles } = (await admin('GET', `/programs/${seeded.programId}/roles`)).json() as { roles: { id: string; name: string }[] };
    return roles.find((r) => r.name === name)!.id;
  }

  /** The id of a value in one of the demo program's lists, by its name ignoring capitals. Added to the list if it is not there. */
  async function listId(list: string, value: string) {
    const admin = await as('admin@example.com');
    const rows = (await admin('GET', `/programs/${seeded.programId}/reference?list=${list}`)).json() as { id: string; value: string }[];
    const found = rows.find((r) => r.value.toLowerCase() === value.toLowerCase());
    if (found) return found.id;
    return ((await admin('POST', `/programs/${seeded.programId}/reference`, { list, value })).json() as { id: string }).id;
  }

  /** What a quantity row is for, by the code of a catalog item or a mix of the demo program: `{ itemId }` or `{ mixId }`. */
  async function pick(code: string): Promise<{ itemId: string } | { mixId: string }> {
    const admin = await as('admin@example.com');
    const items = (await admin('GET', `/programs/${seeded.programId}/catalog`)).json() as { id: string; code: string }[];
    const item = items.find((i) => i.code === code);
    if (item) return { itemId: item.id };
    const mixes = (await admin('GET', `/programs/${seeded.programId}/mixes`)).json() as { id: string; code: string }[];
    const mix = mixes.find((m) => m.code === code);
    if (!mix) throw new Error(`No item or mix has the code ${code}`);
    return { mixId: mix.id };
  }

  /** A new line's list picks by name: its workstream, and the category its commercial model takes. */
  async function lineBody(l: { venueId?: string | null; workstream: string; category: string; model?: 'Rate card' | 'Fixed' | 'Expense' }) {
    const expense = l.model === 'Expense';
    const body: { venueId?: string; model?: 'Rate card' | 'Fixed' | 'Expense'; workstreamId: string; revenueCategoryId?: string; expenseCategoryId?: string } = {
      ...(l.venueId ? { venueId: l.venueId } : {}),
      ...(l.model ? { model: l.model } : {}),
      workstreamId: await listId('workstream', l.workstream),
      ...(expense ? { expenseCategoryId: await listId('expense_category', l.category) } : { revenueCategoryId: await listId('revenue_category', l.category) }),
    };
    return body;
  }

  return { app, db, client, programId: seeded.programId!, userId, roleId, listId, pick, lineBody, as, cookie, close: async () => { await app.close(); await client.close(); } };
}

type Send = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['as']>>;

/** A reference case's tier percentages as the program stores them: the engine's lump-sum bands are the two commitment lists. */
export function referenceBands(bands: ProgramInput['bands']): BandLists {
  const list = (r: Record<string, { low: number; high: number }>, names?: readonly string[]) => (names ?? Object.keys(r)).map((tier) => ({ tier, ...r[tier]! }));
  return {
    quantity: list(bands.quantity),
    clientRate: list(bands.clientRate),
    supplierRate: list(bands.supplierRate),
    costCommitment: list(bands.lumpSum, COST_COMMITMENT_TIERS),
    revenueCommitment: list(bands.lumpSum, REVENUE_COMMITMENT_TIERS),
  };
}

/** Creates a program and gives it a reference case's tier percentages. */
export async function createReferenceProgram(admin: Send, body: Record<string, unknown>, input: ProgramInput) {
  const { bands: _bands, access: _access, id: _id, version: _version, updatedAt: _updatedAt, ...rest } = body;
  const created = await admin('POST', '/programs', rest);
  if (created.statusCode !== 201) throw new Error(`Could not create the program: ${created.body}`);
  const program = created.json() as { id: string; version: number };
  const set = await admin('PATCH', `/programs/${program.id}`, { version: program.version, bands: referenceBands(input.bands) });
  if (set.statusCode !== 200) throw new Error(`Could not set the tier percentages: ${set.body}`);
  return set.json() as { id: string; version: number };
}

/**
 * The reference workbook has a quantity row with no tier, which it ranges at
 * zero. A stored row must name a listed tier, so that row is stored at Actual,
 * whose range in the reference cases is also zero.
 */
export function storable<T extends Pick<ProgramInput, 'printRows' | 'laborRows' | 'equipmentRows'>>(input: T): T {
  const fix = <R extends { tier: string }>(rows: R[]) => rows.map((r) => ((QUANTITY_TIERS as readonly string[]).includes(r.tier) ? r : { ...r, tier: 'Actual' }));
  return { ...input, printRows: fix(input.printRows), laborRows: fix(input.laborRows), equipmentRows: fix(input.equipmentRows) };
}
