// Loads fictional demo data for local development: users for every starter role, one
// program, venues, reference lists, rate cards and forecast lines. Safe to run twice.

import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { STARTER_BANDS, STARTER_ROLES, type BandLists } from '@rolling-forecast/domain';
import { seedRoles, writeBands } from '../access.js';
import { seedShifts } from '../rates/day-rates.js';
import { config } from '../config.js';
import { loadForecastData } from '../forecast/lines-data.js';
import { loadRiskData } from '../forecast/risks-data.js';
import type { SupplierAssignment } from '@rolling-forecast/engine';
import { loadAssignments } from '../rates/assignments.js';
import { loadRateData } from '../rates/book.js';
import { createDb, type Db } from './client.js';
import { programMembers, programs, referenceItems, users, venueWindows, venues } from './schema.js';

export async function seedDemo(db: Db, file = new URL('../../seed/demo.json', import.meta.url)) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const existing = await db.select().from(programs).where(eq(programs.code, data.program.code));
  if (existing.length) return { skipped: true };

  const ids: Record<string, string> = {};
  for (const u of data.users) {
    const [row] = await db
      .insert(users)
      .values({ email: u.email, displayName: u.displayName, isSystemAdmin: !!u.isSystemAdmin })
      .onConflictDoUpdate({ target: users.email, set: { displayName: u.displayName } })
      .returning();
    ids[u.key] = row!.id;
  }
  const p = data.program;
  const roleNames = new Set((data.members as { role: string }[]).map((m) => m.role));
  const unknown = [...roleNames].filter((n) => !STARTER_ROLES.some((r) => r.name === n));
  if (unknown.length) throw new Error(`The demo data names roles that are not starter roles: ${unknown.join(', ')}`);
  const [program] = await db
    .insert(programs)
    .values({ ...p, phasingStart: `${p.phasingStart}-01`, contingencyBudget: String(p.contingencyBudget), managementReservePct: String(p.managementReservePct), drawdownApprovalThreshold: String(p.drawdownApprovalThreshold ?? 0), createdBy: ids.admin })
    .returning();
  await writeBands(db, program!.id, ids.admin ?? null, { ...STARTER_BANDS, ...(data.bands as Partial<BandLists> | undefined) });
  const roles = await seedRoles(db, program!.id, ids.admin ?? null);
  await seedShifts(db, program!.id, ids.admin ?? null);
  for (const m of data.members) await db.insert(programMembers).values({ programId: program!.id, userId: ids[m.user]!, roleId: roles.find((r) => r.name === m.role)!.id });
  // Lists first: a venue links to its cluster, and a window to its phase.
  const listId = new Map<string, string>();
  for (const [list, values] of Object.entries(data.reference as Record<string, string[]>)) {
    let i = 0;
    for (const value of values) {
      const [row] = await db.insert(referenceItems).values({ programId: program!.id, list, value, sortOrder: i++ }).returning();
      listId.set(`${list}:${value.toLowerCase()}`, row!.id);
    }
  }
  const pick = (list: string, value: string | undefined) => {
    if (!value) return null;
    const id = listId.get(`${list}:${value.toLowerCase()}`);
    if (!id) throw new Error(`The demo data names a ${list} that is not in its list: ${value}`);
    return id;
  };
  for (const v of data.venues) {
    const [venue] = await db.insert(venues).values({
      programId: program!.id,
      code: v.code,
      name: v.name,
      clusterId: pick('cluster', v.cluster),
      isShared: !!v.isShared,
      ownerId: v.owner ? ids[v.owner] : null,
      installManagerId: v.installManager ? ids[v.installManager] : null,
      addressLine1: v.addressLine1 ?? '',
      addressLine2: v.addressLine2 ?? '',
      city: v.city ?? '',
      region: v.region ?? '',
      postalCode: v.postalCode ?? '',
      country: v.country ?? '',
      contactName: v.contactName ?? '',
      contactPhone: v.contactPhone ?? '',
      contactEmail: v.contactEmail ?? '',
    }).returning();
    // A window names its phase, or has none and is information only.
    let order = 0;
    for (const w of (v.windows ?? []) as { label: string; phase?: string; start: string; end: string }[]) {
      await db.insert(venueWindows).values({ programId: program!.id, venueId: venue!.id, label: w.label, phaseId: pick('phase', w.phase), start: w.start, end: w.end, sortOrder: order++ });
    }
  }
  if (data.rates) await loadRateData(db, program!.id, ids.admin ?? null, data.rates, 'Demo rate cards');
  if (data.forecast) await loadForecastData(db, program!.id, ids.admin ?? null, data.forecast);
  // Supplier assignments on a venue or a line go in once those exist; loadRateData has loaded the program-wide ones.
  if (data.rates?.supplierAssignments) {
    await loadAssignments(db, program!.id, ids.admin ?? null, (data.rates.supplierAssignments as SupplierAssignment[]).filter((a) => a.lineId !== undefined || a.venue !== undefined));
  }
  if (data.forecast?.risks) await loadRiskData(db, program!.id, ids.admin ?? null, { risks: data.forecast.risks, drawdowns: data.forecast.drawdowns ?? [] });
  return { skipped: false, programId: program!.id };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { db, close } = createDb(config.databaseUrl);
  const r = await seedDemo(db);
  console.log(r.skipped ? 'Demo data already present.' : 'Demo data loaded.');
  await close();
}
