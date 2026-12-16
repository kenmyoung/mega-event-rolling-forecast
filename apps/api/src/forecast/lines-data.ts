// Reads forecast lines and quantity rows into the engine's shapes, and loads
// engine-shaped lines and rows into the database (used by tests and seeds).

import { and, eq, isNull } from 'drizzle-orm';
import { assumedDaily, type Daily } from '@rolling-forecast/domain';
import type { EquipmentRow, ExpenseRow, ForecastLine, LaborRow, PrintRow, SupplierBasis } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { expenseRows, forecastLines, quantityRows, shifts, venues } from '../db/schema.js';
import { readTimelines, readWindows } from '../venue-windows.js';
import { seedShifts } from '../rates/day-rates.js';

export interface ForecastData {
  lines: ForecastLine[];
  printRows: PrintRow[];
  laborRows: LaborRow[];
  equipmentRows: EquipmentRow[];
  expenseRows?: ExpenseRow[];
}

const num = (v: string | null) => (v === null ? 0 : Number(v));

export async function readForecastData(db: Db, programId: string) {
  const [lineRows, rows, venueRows, costRows, shiftRows, windowsOf] = await Promise.all([
    db.select().from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt))),
    db.select().from(quantityRows).where(and(eq(quantityRows.programId, programId), isNull(quantityRows.deletedAt))),
    db.select().from(venues).where(eq(venues.programId, programId)),
    db.select().from(expenseRows).where(and(eq(expenseRows.programId, programId), isNull(expenseRows.deletedAt))),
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
    (r.daily as Daily | null) ?? assumedDaily({ discipline: 'labor', count: num(r.count), days: num(r.days), windowId: r.windowId }, windowsOf.get(venueOfLine.get(r.lineId) ?? '') ?? []);
  const live = rows.filter((r) => lineCode.has(r.lineId)).sort((a, b) => a.sortOrder - b.sortOrder);
  const data: ForecastData = {
    lines: lineRows.map((l) => ({
      id: l.code,
      venue: venueName.get(l.venueId) ?? '',
      workstream: l.workstream,
      category: l.category,
      subcategory: l.subcategory,
      owner: l.owner,
      startMonth: l.startMonth,
      endMonth: l.endMonth,
      model: l.model as ForecastLine['model'],
      revenueAssumptionId: l.revenueAssumptionKey,
      marginAssumptionId: l.marginAssumptionKey,
    })),
    printRows: live.filter((r) => r.discipline === 'print').map((r) => ({ lineId: lineCode.get(r.lineId)!, code: r.code, quantity: num(r.quantity), tier: r.tier })),
    laborRows: live
      .filter((r) => r.discipline === 'labor')
      .map((r) => {
        const daily = laborDaily(r);
        return {
          lineId: lineCode.get(r.lineId)!, phase: r.phase, roleCode: r.code, crew: num(r.count), days: num(r.days), billable: r.billable, uplift: num(r.uplift), tier: r.tier,
          ...(r.shiftId && !standardShift.has(r.shiftId) ? { shift: r.shiftId } : {}),
          ...(daily ? { daily } : {}),
        };
      }),
    equipmentRows: live
      .filter((r) => r.discipline === 'equipment')
      .map((r) => ({ lineId: lineCode.get(r.lineId)!, code: r.code, units: num(r.count), days: num(r.days), tier: r.tier, ...(r.daily ? { daily: r.daily as Daily } : {}) })),
    expenseRows: costRows
      .filter((r) => lineCode.has(r.lineId))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((r) => ({
        id: r.id, lineId: lineCode.get(r.lineId)!, description: r.description, quantity: num(r.quantity), unit: r.unit, unitCost: num(r.unitCost),
        unitCostAssumptionId: r.unitCostAssumptionKey, basis: r.basis as SupplierBasis, month: r.month,
      })),
  };
  return { data, lines: lineRows, rows: live, venues: venueRows, expenseRows: costRows.filter((r) => lineCode.has(r.lineId)).sort((a, b) => a.sortOrder - b.sortOrder) };
}

/**
 * Loads engine-shaped lines and rows. Venues are matched by name and created
 * when missing. Engine rows carry a phase and no window, so a labor row goes on
 * the first window at its venue that has that phase, when there is one.
 * Run inside a transaction.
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
  const lineId = new Map<string, string>();
  for (const l of data.lines) {
    const [row] = await tx
      .insert(forecastLines)
      .values({
        programId, code: l.id, venueId: venueId.get(l.venue)!, workstream: l.workstream, category: l.category, subcategory: l.subcategory,
        owner: l.owner ?? '', startMonth: l.startMonth, endMonth: l.endMonth, model: l.model,
        revenueAssumptionKey: l.revenueAssumptionId, marginAssumptionKey: l.marginAssumptionId, ...by,
      })
      .returning();
    lineId.set(l.id, row!.id);
  }
  // Labor rows go on the program's standard shift.
  await seedShifts(tx, programId, actorId);
  const [standard] = await tx.select({ id: shifts.id }).from(shifts).where(and(eq(shifts.programId, programId), eq(shifts.standard, true), isNull(shifts.deletedAt)));
  const rows = [
    ...data.printRows.map((r) => ({ discipline: 'print', lineId: lineId.get(r.lineId)!, code: r.code, tier: String(r.tier), quantity: String(r.quantity) })),
    ...data.laborRows.map((r) => ({
      discipline: 'labor', lineId: lineId.get(r.lineId)!, code: r.roleCode, tier: String(r.tier), count: String(r.crew), days: String(r.days),
      phase: r.phase ?? '', windowId: windowFor(r.lineId, r.phase), billable: r.billable, uplift: String(r.uplift), shiftId: standard!.id,
    })),
    ...data.equipmentRows.map((r) => ({ discipline: 'equipment', lineId: lineId.get(r.lineId)!, code: r.code, tier: String(r.tier), count: String(r.units), days: String(r.days) })),
  ].filter((r) => r.lineId);
  for (let i = 0; i < rows.length; i += 500) {
    await tx.insert(quantityRows).values(rows.slice(i, i + 500).map((r, j) => ({ ...r, programId, sortOrder: i + j, ...by })));
  }
}
