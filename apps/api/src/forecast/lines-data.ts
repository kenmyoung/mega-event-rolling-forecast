// Reads forecast lines and quantity rows into the engine's shapes, and loads
// engine-shaped lines and rows into the database (used by tests and seeds).
//
// The engine takes print, labor and equipment rows. A stored row has no such
// type: its item's pricing model gives it its shape, and the shape says which
// of the engine's three lists it goes in. A plain quantity row is priced as
// the engine prices a print row (quantity × rate), a labor row as a labor row
// and a rental row as an equipment row.
//
// A row has no tier: the engine takes it from the row's line. While an
// approved line is revised, the forecast still counts what the client
// approved: the engine is handed the held copies of the approved rows to
// count, and the rows being revised as pending, which it prices and leaves
// out. A Fixed line under revision is handed its approved amount.

import { and, eq, inArray, isNull } from 'drizzle-orm';
import { assumedDaily, listKey, rowShape, type Daily, type RowShape } from '@rolling-forecast/domain';
import { lineTier, type EquipmentRow, type ExpenseRow, type ForecastLine, type LaborRow, type PrintRow, type SupplierBasis } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { assumptionDefs, catalogItems, expenseRows, forecastLines, mixProfiles, programMembers, quantityRows, shifts, users, venues } from '../db/schema.js';
import { readTimelines, readWindows } from '../venue-windows.js';
import { seedShifts } from '../rates/day-rates.js';
import { listIdsFor } from '../rates/catalog.js';
import { lineCategory, readCostRows, readLines, readRows, type RowView } from './line-records.js';

export interface ForecastData {
  lines: ForecastLine[];
  printRows: PrintRow[];
  laborRows: LaborRow[];
  equipmentRows: EquipmentRow[];
  expenseRows?: ExpenseRow[];
}

const num = (v: string | null) => (v === null ? 0 : Number(v));

/** The order the engine prices rows in, and so the order of its priced rows. */
const ENGINE_ROW_ORDER: readonly RowShape[] = ['quantity', 'labor', 'rental'];

export async function readForecastData(db: Db, programId: string) {
  const [lineRows, rows, venueRows, costRows, shiftRows, windowsOf] = await Promise.all([
    readLines(db, programId),
    readRows(db, programId, undefined, 'all'),
    db.select().from(venues).where(eq(venues.programId, programId)),
    readCostRows(db, programId),
    db.select({ id: shifts.id, standard: shifts.standard }).from(shifts).where(eq(shifts.programId, programId)),
    readTimelines(db, programId),
  ]);
  // A row on the standard shift prices at the day's own price; any other shift is named by its id.
  const standardShift = new Set(shiftRows.filter((x) => x.standard).map((x) => x.id));
  const venueName = new Map(venueRows.map((v) => [v.id, v.name]));
  const lineCode = new Map(lineRows.map((l) => [l.id, l.code]));
  // Labor days split crew-days across day types: the days entered, or the assumed spread from the window the row is placed on.
  const venueOfLine = new Map(lineRows.map((l) => [l.id, l.venueId]));
  const laborDaily = (r: (typeof rows)[number]): Daily | null =>
    (r.daily as Daily | null) ?? assumedDaily({ shape: 'labor', count: num(r.count), days: num(r.days), windowId: r.windowId }, windowsOf.get(venueOfLine.get(r.lineId) ?? '') ?? []);
  const revised = new Set(lineRows.filter((l) => l.revision).map((l) => l.id));
  const live = rows.filter((r) => lineCode.has(r.lineId) && !r.held);
  // Held copies count only while their line's revision is open.
  const held = rows.filter((r) => r.held && revised.has(r.lineId));
  // The rows as the engine gets them, in the order it prices them: by shape, the working rows before the held ones.
  const engineRows: RowView[] = ENGINE_ROW_ORDER.flatMap((shape) => [...live, ...held].filter((r) => r.shape === shape));
  const pending = (r: RowView) => (!r.held && revised.has(r.lineId) ? { pending: true } : {});
  const ofShape = (shape: RowShape) => engineRows.filter((r) => r.shape === shape);
  const liveCosts = costRows.filter((r) => lineCode.has(r.lineId));
  const data: ForecastData = {
    lines: lineRows.map((l) => ({
      id: l.code,
      venue: venueName.get(l.venueId) ?? '',
      workstream: l.workstream,
      category: lineCategory(l),
      subcategory: '',
      owner: l.owner,
      startMonth: l.startMonth,
      endMonth: l.endMonth,
      model: l.model as ForecastLine['model'],
      revenueAssumptionId: l.revenueAssumptionKey,
      marginAssumptionId: l.marginAssumptionKey,
      tier: l.tier,
      // While a Fixed line is revised, the amount the client approved is the one that counts.
      ...(l.model === 'Fixed' ? { amount: num(l.revision ? (l.approvedAmount ?? l.amount) : l.amount) } : {}),
    })),
    printRows: ofShape('quantity').map((r) => ({ lineId: lineCode.get(r.lineId)!, code: r.code, quantity: num(r.quantity), ...pending(r) })),
    laborRows: ofShape('labor')
      .map((r) => {
        const daily = laborDaily(r);
        return {
          lineId: lineCode.get(r.lineId)!, phase: r.phase, roleCode: r.code, crew: num(r.count), days: num(r.days), billable: r.billable, uplift: num(r.uplift), ...pending(r),
          ...(r.shiftId && !standardShift.has(r.shiftId) ? { shift: r.shiftId } : {}),
          ...(daily ? { daily } : {}),
        };
      }),
    equipmentRows: ofShape('rental')
      .map((r) => ({ lineId: lineCode.get(r.lineId)!, code: r.code, units: num(r.count), days: num(r.days), ...pending(r), ...(r.daily ? { daily: r.daily as Daily } : {}) })),
    expenseRows: liveCosts.map((r) => ({
      id: r.id, lineId: lineCode.get(r.lineId)!, description: r.description, quantity: num(r.quantity), unit: r.unit, unitCost: num(r.unitCost),
      unitCostAssumptionId: r.unitCostAssumptionKey, basis: r.basis as SupplierBasis, month: r.month,
    })),
  };
  return { data, lines: lineRows, rows: live, heldRows: held, engineRows, venues: venueRows, expenseRows: liveCosts };
}

/**
 * Loads engine-shaped lines and rows, which arrive with names and codes where
 * the records hold links. Run inside a transaction, after the program's rates.
 *
 * - Venues are matched by name and created when missing.
 * - A workstream or category the lists lack is added. An Expense line's
 *   category is an Expense category; any other line's a Revenue category.
 * - An owner is linked when a team member has that name, and left empty otherwise.
 * - A row links to the item, or for a print row the mix, with its code. A code
 *   that matches nothing is kept as text, so the row shows as not in the catalog.
 * - An item priced per unit that a labor row uses becomes a Labor item, and
 *   each row then takes the shape of its item: an equipment row on an item
 *   priced per unit is stored as a plain quantity of its units.
 * - A line arrives at its tier, and a Fixed line with its amount. Rows carry
 *   no tier of their own.
 * - Engine rows carry a phase and no window, so a labor row goes on the first
 *   window at its venue that has that phase, when there is one, and otherwise
 *   links to the phase.
 */
export async function loadForecastData(tx: Db, programId: string, actorId: string | null, data: ForecastData) {
  const by = { createdBy: actorId, updatedBy: actorId };
  const existing = await tx.select().from(venues).where(and(eq(venues.programId, programId), isNull(venues.deletedAt)));
  const venueId = new Map(existing.map((v) => [v.name, v.id]));
  for (const name of new Set(data.lines.map((l) => l.venue))) {
    if (venueId.has(name)) continue;
    const [v] = await tx.insert(venues).values({ programId, code: name.slice(0, 32), name, ...by }).returning();
    venueId.set(name, v!.id);
  }
  const windows = await readWindows(tx, programId);
  const venueOfLine = new Map(data.lines.map((l) => [l.id, venueId.get(l.venue)]));
  const windowFor = (line: string, phase: string | undefined) => {
    const key = (phase ?? '').trim().toLowerCase();
    if (!key) return null;
    return (windows.get(venueOfLine.get(line) ?? '') ?? []).find((w) => w.phaseId && w.phase.trim().toLowerCase() === key)?.id ?? null;
  };

  const named = (v: string | undefined) => v?.trim() || 'Unassigned';
  const expense = (l: ForecastLine) => l.model === 'Expense';
  const workstreamId = await listIdsFor(tx, programId, 'workstream', data.lines.map((l) => named(l.workstream)), actorId);
  const revenueCategoryId = await listIdsFor(tx, programId, 'revenue_category', data.lines.filter((l) => !expense(l)).map((l) => named(l.category)), actorId);
  const expenseCategoryId = await listIdsFor(tx, programId, 'expense_category', data.lines.filter(expense).map((l) => named(l.category)), actorId);
  const [members, defs] = await Promise.all([
    tx.select({ id: users.id, name: users.displayName }).from(programMembers).innerJoin(users, eq(users.id, programMembers.userId)).where(eq(programMembers.programId, programId)),
    tx.select({ id: assumptionDefs.id, key: assumptionDefs.key }).from(assumptionDefs).where(eq(assumptionDefs.programId, programId)),
  ]);
  const memberId = new Map(members.map((m) => [listKey(m.name), m.id]));
  const assumptionId = new Map(defs.map((d) => [d.key, d.id]));

  const lineId = new Map<string, string>();
  for (const l of data.lines) {
    const [row] = await tx
      .insert(forecastLines)
      .values({
        programId, code: l.id, venueId: venueId.get(l.venue)!, workstreamId: workstreamId(named(l.workstream))!,
        revenueCategoryId: expense(l) ? null : revenueCategoryId(named(l.category)), expenseCategoryId: expense(l) ? expenseCategoryId(named(l.category)) : null,
        ownerId: memberId.get(listKey(l.owner ?? '')) ?? null, startMonth: l.startMonth, endMonth: l.endMonth, model: l.model,
        revenueAssumptionId: assumptionId.get(l.revenueAssumptionId) ?? null, marginAssumptionId: assumptionId.get(l.marginAssumptionId) ?? null,
        tier: expense(l) ? 'Allowance' : lineTier(l), amount: l.model === 'Fixed' && l.amount != null ? String(l.amount) : null, ...by,
      })
      .returning();
    lineId.set(l.id, row!.id);
  }

  // Labor rows go on the program's standard shift.
  await seedShifts(tx, programId, actorId);
  const [standard] = await tx.select({ id: shifts.id }).from(shifts).where(and(eq(shifts.programId, programId), eq(shifts.standard, true), isNull(shifts.deletedAt)));
  const [items, mixes] = await Promise.all([
    tx.select({ id: catalogItems.id, code: catalogItems.code, pricing: catalogItems.pricing }).from(catalogItems).where(and(eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt))),
    tx.select({ id: mixProfiles.id, code: mixProfiles.code }).from(mixProfiles).where(and(eq(mixProfiles.programId, programId), isNull(mixProfiles.deletedAt))),
  ]);
  const itemOf = new Map(items.map((i) => [i.code, i]));
  const mixOf = new Map(mixes.map((m) => [m.code, m.id]));
  const roles = [...new Set(data.laborRows.map((r) => itemOf.get(r.roleCode)).filter((i) => i?.pricing === 'Unit').map((i) => i!.id))];
  for (let i = 0; i < roles.length; i += 500) await tx.update(catalogItems).set({ pricing: 'Labor' }).where(inArray(catalogItems.id, roles.slice(i, i + 500)));
  for (const i of items) if (roles.includes(i.id)) i.pricing = 'Labor';
  const phaseId = await listIdsFor(tx, programId, 'phase', data.laborRows.filter((r) => !windowFor(r.lineId, r.phase)).map((r) => r.phase ?? ''), actorId);

  type Stored = typeof quantityRows.$inferInsert;
  type Entered = { lineId: string; code: string; kind: 'print' | 'labor' | 'equipment'; amount: number; days: number; labor?: LaborRow };
  /** The row as its item's shape stores it, keeping the quantity it is charged on. */
  const shaped = (r: Entered): Omit<Stored, 'programId'> | null => {
    const line = lineId.get(r.lineId);
    if (!line) return null;
    const item = itemOf.get(r.code);
    // Only a print row is priced from a mix.
    const mix = !item && r.kind === 'print' ? mixOf.get(r.code) : undefined;
    const target = item ? { itemId: item.id } : mix ? { mixId: mix } : { legacyCode: r.code };
    const base = { lineId: line, ...target };
    const shape: RowShape = item ? rowShape(item.pricing) : r.kind === 'labor' && !mix ? 'labor' : 'quantity';
    if (shape === 'quantity') return { ...base, quantity: String(r.kind === 'labor' ? r.amount * r.days : r.amount) };
    if (shape === 'rental') return { ...base, count: String(r.amount), days: String(r.kind === 'print' ? 1 : r.days) };
    if (r.kind !== 'labor') return { ...base, count: String(r.amount), days: '1', shiftId: standard!.id };
    const windowId = windowFor(r.lineId, r.labor!.phase);
    return {
      ...base, count: String(r.amount), days: String(r.days), windowId, phaseId: windowId ? null : phaseId(r.labor!.phase), billable: r.labor!.billable, uplift: String(r.labor!.uplift), shiftId: standard!.id,
    };
  };
  const rows = [
    ...data.printRows.map((r) => shaped({ kind: 'print', lineId: r.lineId, code: r.code, amount: r.quantity, days: 0 })),
    ...data.laborRows.map((r) => shaped({ kind: 'labor', lineId: r.lineId, code: r.roleCode, amount: r.crew, days: r.days, labor: r })),
    ...data.equipmentRows.map((r) => shaped({ kind: 'equipment', lineId: r.lineId, code: r.code, amount: r.units, days: r.days })),
  ].filter((r): r is NonNullable<typeof r> => !!r);
  for (let i = 0; i < rows.length; i += 500) {
    await tx.insert(quantityRows).values(rows.slice(i, i + 500).map((r, j) => ({ ...r, programId, sortOrder: i + j, ...by })));
  }
}
