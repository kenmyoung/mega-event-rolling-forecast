// Forecast lines and quantity rows (FCL-01 to FCL-05), priced live by the engine.
//
// Venue roles see and edit only their assigned venues' lines, at client rates:
// their serializers have no cost, margin or supplier fields (NFR-01, NFR-02).

import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  can,
  deleteSchema,
  expenseRowSchema,
  expenseRowUpdateSchema,
  isVenueScoped,
  lineCreateSchema,
  lineUpdateSchema,
  listKey,
  quantityRowSchema,
  quantityRowUpdateSchema,
  type Daily,
  type Principal,
  venueKey,
} from '@rolling-forecast/domain';
import { calculateProgram, type LineResult, type PricedRow } from '@rolling-forecast/engine';
import { checkAssumptionPick, checkAssumptionPicks } from '../assumptions.js';
import { pickShift } from '../rates/day-rates.js';
import { readItems, readMixes } from '../rates/catalog.js';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { catalogItems, expenseRows, forecastLines, mixProfiles, quantityRows, referenceItems, venueWindows, venues } from '../db/schema.js';
import { loadProgramInput } from '../forecast/input.js';
import { readForecastData } from '../forecast/lines-data.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';

type LineRow = typeof forecastLines.$inferSelect;
type QtyRow = typeof quantityRows.$inferSelect;
type CostRow = typeof expenseRows.$inferSelect;

const badRequest = (msg: string) => new HttpError(400, msg);
const stale = (what: string) => conflict(`This ${what} was changed by someone else. Reload and try again.`);

/** Venues a venue-scoped user may work on; null means every venue. */
export async function venueScope(db: Db, who: Principal, programId: string): Promise<Set<string> | null> {
  if (!isVenueScoped(who)) return null;
  const rows = await db
    .select({ id: venues.id })
    .from(venues)
    .where(and(eq(venues.programId, programId), isNull(venues.deletedAt), or(eq(venues.ownerId, who.userId), eq(venues.installManagerId, who.userId))));
  return new Set(rows.map((r) => r.id));
}

function lineFields(l: LineRow, venueName: string) {
  return {
    id: l.id, code: l.code, venueId: l.venueId, venue: venueName, workstream: l.workstream, category: l.category, subcategory: l.subcategory,
    owner: l.owner, startMonth: l.startMonth, endMonth: l.endMonth, model: l.model, note: l.note, version: l.version,
  };
}

/** Revenue-side figures only: the venue-role view. */
function clientFigures(r: LineResult | undefined) {
  return {
    revenueEac: r?.revenueEac ?? 0,
    revenueBasis: r?.revenueBasis ?? 'Assumption',
    rateCardRevenue: r?.rcRevenue ?? 0,
    rateCardRevenueAgreed: r?.rcRevenueAgreed ?? 0,
    downsideRevenue: r?.rcDownsideRevenue ?? 0,
    upsideRevenue: r?.rcUpsideRevenue ?? 0,
  };
}

function costFigures(l: LineRow, r: LineResult | undefined) {
  return {
    ...clientFigures(r),
    revenueAssumptionKey: l.revenueAssumptionKey,
    marginAssumptionKey: l.marginAssumptionKey,
    assumedRevenue: r?.assumedRevenue ?? 0,
    assumedMargin: r?.assumedMargin ?? 0,
    rateCardCost: r?.rcCost ?? 0,
    downsideCost: r?.rcDownsideCost ?? 0,
    upsideCost: r?.rcUpsideCost ?? 0,
    marginSource: r?.marginSource ?? 'Margin assumption',
    budgetApproved: r?.budgetApproved ?? 0,
    fixedContract: r?.fixedContract ?? 0,
    clientInvoiced: r?.invoiced ?? 0,
    pendingCOs: r?.pendingCOs ?? 0,
    uncommittedRevenue: r?.uncommittedRevenue ?? 0,
    committedCost: r?.committedCost ?? 0,
    supplierInvoiced: r?.supplierInvoiced ?? 0,
    sellValueCovered: r?.sellValueCovered ?? 0,
    etc: r?.etc ?? 0,
    costEac: r?.costEac ?? 0,
    grossProfit: r?.grossProfit ?? 0,
    gpPct: r?.gpPct ?? 0,
    check: r?.check ?? 'OK',
  };
}

export function rowFields(q: QtyRow) {
  const base = { id: q.id, discipline: q.discipline, code: q.code, tier: q.tier, note: q.note, version: q.version };
  if (q.discipline === 'print') return { ...base, quantity: Number(q.quantity) };
  const daily = (q.daily as Daily | null) ?? null;
  if (q.discipline === 'labor') return { ...base, crew: Number(q.count), days: Number(q.days), phase: q.phase, windowId: q.windowId, billable: q.billable, uplift: Number(q.uplift), shiftId: q.shiftId, daily };
  return { ...base, units: Number(q.count), days: Number(q.days), daily };
}

export const clientRow = (p: PricedRow | undefined) => ({
  billableQuantity: p?.quantity ?? 0,
  clientRate: p?.clientRate ?? 0,
  clientStatus: p?.clientStatus ?? '',
  revenue: p?.revenue ?? 0,
  downsideRevenue: p?.downsideRevenue ?? 0,
  upsideRevenue: p?.upsideRevenue ?? 0,
  /** Labor priced by day type: crew-days and client price per day type. */
  ...(p?.dayMix ? { dayMix: p.dayMix.map((m) => ({ dayType: m.dayType, quantity: m.quantity, clientRate: m.clientRate })) } : {}),
  /** Rental: unit-days charged and the client's hire periods and charges. */
  ...(p?.rental ? { rental: { unitDays: p.rental.unitDays, client: p.rental.client } } : {}),
});
const costRow = (p: PricedRow | undefined) => ({
  ...clientRow(p),
  costRate: p?.costRate ?? 0,
  supplierBasis: p?.supplierBasis ?? '',
  cost: p?.cost ?? 0,
  downsideCost: p?.downsideCost ?? 0,
  upsideCost: p?.upsideCost ?? 0,
  check: p?.check ?? 'OK',
  ...(p?.dayMix ? { dayMix: p.dayMix } : {}),
  ...(p?.rental ? { rental: p.rental } : {}),
});

/** Runs the engine and pairs each stored row with its priced result. */
export async function priced(db: Db, programId: string, set: 'active' | 'preview') {
  const [input, stored] = await Promise.all([loadProgramInput(db, programId, set), readForecastData(db, programId)]);
  const result = calculateProgram(input);
  const ordered = ['print', 'labor', 'equipment'].flatMap((d) => stored.rows.filter((r) => r.discipline === d));
  const pricedRow = new Map(ordered.map((r, i) => [r.id, result.rows[i]]));
  const lineResult = new Map(result.lines.map((l) => [l.id, l]));
  const venueName = new Map(stored.venues.map((v) => [v.id, v.name]));
  const pricedExpense = new Map(result.expenseRows.map((r) => [r.id, r]));
  return { stored, pricedRow, lineResult, venueName, pricedExpense };
}

/** Descriptions and units for catalog items and mix profiles, by code. */
export async function describeCodes(db: Db, programId: string, codes: string[]) {
  if (!codes.length) return new Map<string, { description: string; unit: string }>();
  const [items, mixes] = await Promise.all([readItems(db, programId, inArray(catalogItems.code, codes)), readMixes(db, programId, inArray(mixProfiles.code, codes))]);
  return new Map([...mixes, ...items].map((i) => [i.code, { description: i.description, unit: i.unit }]));
}

export function expenseRowFields(r: CostRow) {
  return {
    id: r.id, description: r.description, quantity: Number(r.quantity), unit: r.unit, unitCost: Number(r.unitCost), unitCostAssumptionKey: r.unitCostAssumptionKey,
    basis: r.basis, month: r.month, note: r.note, version: r.version,
  };
}

/** A signed-off venue plan is frozen: changes need a new plan version. */
export async function assertPlanOpen(db: Db, venueId: string) {
  const [v] = await db.select({ planStatus: venues.planStatus }).from(venues).where(eq(venues.id, venueId));
  if (v?.planStatus === 'signed_off') throw conflict("This venue's plan is signed off by the client. Start a new plan version to change its quantities.");
}

export function lineRoutes(app: FastifyInstance, db: Db) {
  async function requireLine(programId: string, lineId: string, who: Principal) {
    const [line] = await db.select().from(forecastLines).where(and(eq(forecastLines.id, lineId), eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt)));
    if (!line) throw notFound('Line not found');
    const scope = await venueScope(db, who, programId);
    // Expense lines are cost only: venue roles, who see client rates only, never see them.
    if (scope && (!scope.has(line.venueId) || line.model === 'Expense')) throw notFound('Line not found');
    return line;
  }

  /** The program's shared (program-wide) venue, created when the program has none. */
  async function sharedVenue(programId: string, userId: string) {
    const [shared] = await db.select({ id: venues.id }).from(venues).where(and(eq(venues.programId, programId), eq(venues.isShared, true), isNull(venues.deletedAt))).limit(1);
    if (shared) return shared.id;
    return db.transaction(async (tx) => {
      // Its code and name must be free, ignoring capitals; either can be changed afterwards on Program setup.
      const live = await tx.select({ code: venues.code, name: venues.name }).from(venues).where(and(eq(venues.programId, programId), isNull(venues.deletedAt)));
      const free = (base: string, taken: Set<string>, join: string) => {
        let value = base;
        for (let i = 2; taken.has(venueKey(value)); i++) value = `${base}${join}${i}`;
        return value;
      };
      const code = free('PROGRAM-WIDE', new Set(live.map((v) => venueKey(v.code))), '-');
      const name = free('Program-wide', new Set(live.map((v) => venueKey(v.name))), ' ');
      const [v] = await tx.insert(venues).values({ programId, code, name, isShared: true, createdBy: userId, updatedBy: userId }).returning();
      await audit(tx as Db, { programId, actorId: userId, entity: 'venue', entityId: v!.id, action: 'create', after: businessFields(v!) });
      return v!.id;
    });
  }

  /** A cost row's unit cost can come from a live assumption whose purpose is Unit cost. */
  const checkExpenseRow = (programId: string, b: { unitCostAssumptionKey?: string }, current?: { unitCostAssumptionKey: string }) =>
    checkAssumptionPick(db, programId, b.unitCostAssumptionKey, 'expenseUnitCost', current?.unitCostAssumptionKey);

  /** A line's Category picks from the Revenue categories until lines get their two category fields. */
  const LINE_LISTS = [['workstream', 'workstream', 'Workstreams'], ['category', 'revenue_category', 'Revenue categories']] as const;

  async function checkLineRefs(
    programId: string,
    body: { venueId?: string; workstream?: string; category?: string; revenueAssumptionKey?: string; marginAssumptionKey?: string },
    current?: { venueId: string; workstream: string; category: string; revenueAssumptionKey: string; marginAssumptionKey: string },
  ) {
    // A line's revenue estimate and margin each name a live assumption with that purpose.
    await checkAssumptionPicks(db, programId, [
      { key: body.revenueAssumptionKey, use: 'lineRevenue', current: current?.revenueAssumptionKey },
      { key: body.marginAssumptionKey, use: 'lineMargin', current: current?.marginAssumptionKey },
    ]);
    if (body.venueId) {
      const [v] = await db.select({ id: venues.id, name: venues.name, retiredAt: venues.retiredAt }).from(venues).where(and(eq(venues.id, body.venueId), eq(venues.programId, programId), isNull(venues.deletedAt)));
      if (!v) throw badRequest('Unknown venue');
      // A retired venue keeps the lines it has and takes no new ones.
      if (v.retiredAt && body.venueId !== current?.venueId) throw badRequest(`${v.name} is a retired venue. Restore it on Program setup to put a line there.`);
    }
    // Values must come from the program's lists, where a list has been set up (PRG-03).
    // A retired value can stay on a line that already has it, but can't be picked anew.
    const lists = await db.select().from(referenceItems).where(and(eq(referenceItems.programId, programId), isNull(referenceItems.deletedAt)));
    for (const [field, list, name] of LINE_LISTS) {
      const value = body[field];
      if (!value || (current && listKey(current[field]) === listKey(value))) continue;
      const values = lists.filter((r) => r.list === list);
      if (!values.length) continue;
      const match = values.find((r) => listKey(r.value) === listKey(value));
      if (!match) throw badRequest(`'${value}' is not in the ${name} list`);
      if (match.retiredAt) throw badRequest(`'${match.value}' is retired in the ${name} list. Restore it on Program setup to use it on a new line.`);
    }
  }

  /**
   * The window a labor row is placed on: one of its line's venue's windows that has a phase.
   * The row takes its phase from the window. A window the row is already on stays valid.
   */
  async function pickWindow(programId: string, venueId: string, windowId: string, current?: string | null) {
    const [w] = await db
      .select({ id: venueWindows.id, label: venueWindows.label, phaseId: venueWindows.phaseId, phase: referenceItems.value })
      .from(venueWindows)
      .leftJoin(referenceItems, eq(referenceItems.id, venueWindows.phaseId))
      .where(and(eq(venueWindows.id, windowId), eq(venueWindows.programId, programId), eq(venueWindows.venueId, venueId), isNull(venueWindows.deletedAt)));
    if (!w) throw badRequest("That window is not one of this line's venue's windows.");
    if (!w.phaseId && windowId !== current) throw badRequest(`The ${w.label} window has no phase, so it is information only. Pick a window that has a phase.`);
    return { id: w.id, phase: w.phase ?? null };
  }

  /** A row names a live catalog item (or, for print, a mix) by its code. A retired one stays on the rows that have it and is not picked for others. */
  async function checkRowCode(programId: string, discipline: string, code: string, current?: string) {
    if (code === current) return;
    const retired = (what: string) => badRequest(`${code} is a retired ${what}. Restore it on the Rate cards screen to use it on a new row.`);
    const [item] = await db.select({ retiredAt: catalogItems.retiredAt }).from(catalogItems).where(and(eq(catalogItems.programId, programId), eq(catalogItems.code, code), isNull(catalogItems.deletedAt)));
    if (item) {
      if (item.retiredAt) throw retired('item');
      return;
    }
    if (discipline === 'print') {
      const [mix] = await db.select({ retiredAt: mixProfiles.retiredAt }).from(mixProfiles).where(and(eq(mixProfiles.programId, programId), eq(mixProfiles.code, code), isNull(mixProfiles.deletedAt)));
      if (mix) {
        if (mix.retiredAt) throw retired('mix');
        return;
      }
    }
    throw badRequest(`${code} is not in the catalog${discipline === 'print' ? ' or the mix profiles' : ''}`);
  }

  // ------------------------------------------------------------------ lines

  app.get('/programs/:programId/lines', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    const { venueId, set } = req.query as { venueId?: string; set?: string };
    const scope = await venueScope(db, who, programId);
    const seesCosts = can(who, 'costs.view');
    const { stored, lineResult, venueName } = await priced(db, programId, set === 'preview' ? 'preview' : 'active');
    return stored.lines
      .filter((l) => (!scope || (scope.has(l.venueId) && l.model !== 'Expense')) && (!venueId || l.venueId === venueId))
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((l) => ({ ...lineFields(l, venueName.get(l.venueId) ?? ''), ...(seesCosts ? costFigures(l, lineResult.get(l.code)) : clientFigures(lineResult.get(l.code))) }));
  });

  /** One line with its priced quantity rows. */
  app.get('/programs/:programId/lines/:lineId', async (req) => {
    const { programId, lineId } = req.params as { programId: string; lineId: string };
    const who = await principalFor(db, req, programId);
    const line = await requireLine(programId, lineId, who);
    const { set } = req.query as { set?: string };
    const seesCosts = can(who, 'costs.view');
    const { stored, pricedRow, lineResult, venueName, pricedExpense } = await priced(db, programId, set === 'preview' ? 'preview' : 'active');
    const rows = stored.rows.filter((r) => r.lineId === line.id);
    const costRows = stored.expenseRows.filter((r) => r.lineId === line.id);
    const described = await describeCodes(db, programId, [...new Set(rows.map((r) => r.code))]);
    const planStatus = stored.venues.find((v) => v.id === line.venueId)?.planStatus ?? 'draft';
    return {
      ...lineFields(line, venueName.get(line.venueId) ?? ''),
      ...(seesCosts ? costFigures(line, lineResult.get(line.code)) : clientFigures(lineResult.get(line.code))),
      planStatus,
      rows: rows.map((r) => ({ ...rowFields(r), description: described.get(r.code)?.description ?? '', unit: described.get(r.code)?.unit ?? '', ...(seesCosts ? costRow(pricedRow.get(r.id)) : clientRow(pricedRow.get(r.id))) })),
      ...(seesCosts
        ? {
            expenseRows: costRows.map((r) => {
              const p = pricedExpense.get(r.id);
              return { ...expenseRowFields(r), appliedUnitCost: p?.unitCost ?? 0, cost: p?.cost ?? 0, downsideCost: p?.downsideCost ?? 0, upsideCost: p?.upsideCost ?? 0 };
            }),
          }
        : {}),
    };
  });

  app.post('/programs/:programId/lines', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'lines.manage')) throw forbidden();
    const parsed = lineCreateSchema.parse(req.body);
    const body = { ...parsed, venueId: parsed.venueId ?? (await sharedVenue(programId, who.userId)) };
    await checkLineRefs(programId, body);
    const created = await db.transaction(async (tx) => {
      const [row] = await tx.insert(forecastLines).values({ ...body, programId, createdBy: who.userId, updatedBy: who.userId }).returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'forecast_line', entityId: row!.id, action: 'create', after: businessFields(row!) });
      return row!;
    });
    reply.status(201);
    return { id: created.id, code: created.code, version: created.version };
  });

  app.patch('/programs/:programId/lines/:lineId', async (req) => {
    const { programId, lineId } = req.params as { programId: string; lineId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'lines.manage')) throw forbidden();
    const { version, ...changes } = lineUpdateSchema.parse(req.body);
    const before = await requireLine(programId, lineId, who);
    await checkLineRefs(programId, changes, before);
    if (changes.model && (changes.model === 'Expense') !== (before.model === 'Expense')) {
      const table = before.model === 'Expense' ? expenseRows : quantityRows;
      const [has] = await db.select({ id: table.id }).from(table).where(and(eq(table.lineId, lineId), isNull(table.deletedAt))).limit(1);
      if (has) throw badRequest(before.model === 'Expense' ? 'Remove the cost rows before making this a rate-card line.' : 'Remove the quantity rows before making this an expense line.');
    }
    if (changes.venueId && changes.venueId !== before.venueId) {
      // A labor row is placed on one of its venue's windows, so the line stays at the venue while rows are placed.
      const [placed] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(quantityRows)
        .where(and(eq(quantityRows.lineId, lineId), isNull(quantityRows.deletedAt), sql`${quantityRows.windowId} is not null`));
      if (placed && placed.n > 0) {
        throw badRequest(`${placed.n === 1 ? '1 labor row on this line is' : `${placed.n} labor rows on this line are`} placed on a window at its venue. Take ${placed.n === 1 ? 'it' : 'them'} off the window before moving the line.`);
      }
    }
    const start = changes.startMonth !== undefined ? changes.startMonth : before.startMonth;
    const end = changes.endMonth !== undefined ? changes.endMonth : before.endMonth;
    if (start && end && start > end) throw badRequest('End month is before start month');
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(forecastLines)
        .set({ ...changes, version: sql`${forecastLines.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(forecastLines.id, lineId), eq(forecastLines.version, version)))
        .returning();
      if (!after) throw stale('line');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'forecast_line', entityId: lineId, action: 'update', before: businessFields(before), after: businessFields(after) });
      return { id: after.id, code: after.code, version: after.version };
    });
  });

  /** Soft-deletes a line and its rows, with a reason. */
  app.delete('/programs/:programId/lines/:lineId', async (req) => {
    const { programId, lineId } = req.params as { programId: string; lineId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'lines.manage')) throw forbidden();
    const { reason, version } = deleteSchema.parse(req.body);
    const before = await requireLine(programId, lineId, who);
    await db.transaction(async (tx) => {
      const [after] = await tx
        .update(forecastLines)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${forecastLines.version} + 1` })
        .where(and(eq(forecastLines.id, lineId), eq(forecastLines.version, version)))
        .returning();
      if (!after) throw stale('line');
      await tx
        .update(quantityRows)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: `Line deleted: ${reason}`, version: sql`${quantityRows.version} + 1` })
        .where(and(eq(quantityRows.lineId, lineId), isNull(quantityRows.deletedAt)));
      await tx
        .update(expenseRows)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: `Line deleted: ${reason}`, version: sql`${expenseRows.version} + 1` })
        .where(and(eq(expenseRows.lineId, lineId), isNull(expenseRows.deletedAt)));
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'forecast_line', entityId: lineId, action: 'delete', before: businessFields(before), after: { reason } });
    });
    return { ok: true };
  });

  // ----------------------------------------------------------- quantity rows

  app.post('/programs/:programId/lines/:lineId/rows', async (req, reply) => {
    const { programId, lineId } = req.params as { programId: string; lineId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'quantities.edit')) throw forbidden();
    const line = await requireLine(programId, lineId, who);
    if (line.model === 'Expense') throw badRequest('An expense line takes cost rows, not quantities.');
    await assertPlanOpen(db, line.venueId);
    const body = quantityRowSchema.parse(req.body);
    await checkRowCode(programId, body.discipline, body.code);
    // A labor row placed on a window takes the window's phase; with no window it holds a phase only and its days are not set.
    const window = body.discipline === 'labor' && body.windowId ? await pickWindow(programId, line.venueId, body.windowId) : null;
    const values =
      body.discipline === 'print'
        ? { quantity: String(body.quantity) }
        : body.discipline === 'labor'
          ? {
              count: String(body.crew), days: String(body.days), phase: window?.phase ?? body.phase, windowId: window?.id ?? null, billable: body.billable, uplift: String(body.uplift),
              shiftId: await pickShift(db, programId, body.shiftId),
            }
          : { count: String(body.units), days: String(body.days) };
    const created = await db.transaction(async (tx) => {
      const [{ next }] = (await tx
        .select({ next: sql<number>`coalesce(max(${quantityRows.sortOrder}), -1)::int + 1` })
        .from(quantityRows)
        .where(eq(quantityRows.lineId, line.id))) as [{ next: number }];
      const [row] = await tx
        .insert(quantityRows)
        .values({ programId, lineId: line.id, discipline: body.discipline, code: body.code, tier: body.tier, note: body.note, ...values, sortOrder: next, createdBy: who.userId, updatedBy: who.userId })
        .returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'quantity_row', entityId: row!.id, action: 'create', after: businessFields(row!) });
      return row!;
    });
    reply.status(201);
    return rowFields(created);
  });

  app.patch('/programs/:programId/lines/:lineId/rows/:rowId', async (req) => {
    const { programId, lineId, rowId } = req.params as { programId: string; lineId: string; rowId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'quantities.edit')) throw forbidden();
    const line = await requireLine(programId, lineId, who);
    await assertPlanOpen(db, line.venueId);
    const { version, code, quantity, crew, units, days, uplift, ...rest } = quantityRowUpdateSchema.parse(req.body);
    const [before] = await db.select().from(quantityRows).where(and(eq(quantityRows.id, rowId), eq(quantityRows.lineId, line.id), isNull(quantityRows.deletedAt)));
    if (!before) throw notFound('Row not found');
    if (code !== undefined) await checkRowCode(programId, before.discipline, code, before.code);
    if (before.daily && (crew !== undefined || units !== undefined || days !== undefined)) {
      throw badRequest('This row is planned day by day. Change its days on the venue plan.');
    }
    const { shiftId, windowId, ...plain } = rest;
    const changes: Partial<typeof quantityRows.$inferInsert> = { ...plain };
    if (before.discipline === 'labor') {
      const onWindow = windowId !== undefined ? windowId : before.windowId;
      if (windowId !== undefined) changes.windowId = windowId;
      if (onWindow) {
        // The row takes its phase from its window, whatever phase was sent.
        const window = await pickWindow(programId, line.venueId, onWindow, before.windowId);
        if (window.phase !== null) changes.phase = window.phase;
      }
    }
    if (shiftId !== undefined && before.discipline === 'labor') changes.shiftId = await pickShift(db, programId, shiftId, before.shiftId);
    if (code !== undefined) changes.code = code;
    if (quantity !== undefined) changes.quantity = String(quantity);
    const count = before.discipline === 'labor' ? crew : units;
    if (count !== undefined) changes.count = String(count);
    if (days !== undefined) changes.days = String(days);
    if (uplift !== undefined) changes.uplift = String(uplift);
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(quantityRows)
        .set({ ...changes, version: sql`${quantityRows.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(quantityRows.id, rowId), eq(quantityRows.version, version)))
        .returning();
      if (!after) throw stale('row');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'quantity_row', entityId: rowId, action: 'update', before: businessFields(before), after: businessFields(after) });
      return rowFields(after);
    });
  });

  app.delete('/programs/:programId/lines/:lineId/rows/:rowId', async (req) => {
    const { programId, lineId, rowId } = req.params as { programId: string; lineId: string; rowId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'quantities.edit')) throw forbidden();
    const line = await requireLine(programId, lineId, who);
    await assertPlanOpen(db, line.venueId);
    const { reason, version } = deleteSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(quantityRows).where(and(eq(quantityRows.id, rowId), eq(quantityRows.lineId, line.id), isNull(quantityRows.deletedAt)));
      if (!before) throw notFound('Row not found');
      const [after] = await tx
        .update(quantityRows)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${quantityRows.version} + 1` })
        .where(and(eq(quantityRows.id, rowId), eq(quantityRows.version, version)))
        .returning();
      if (!after) throw stale('row');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'quantity_row', entityId: rowId, action: 'delete', before: businessFields(before), after: { reason } });
    });
    return { ok: true };
  });


  // ------------------------------------------------------- expense cost rows

  async function expenseLine(req: Parameters<typeof principalFor>[1], programId: string, lineId: string) {
    const who = await principalFor(db, req, programId);
    if (!can(who, 'lines.manage')) throw forbidden();
    const line = await requireLine(programId, lineId, who);
    if (line.model !== 'Expense') throw badRequest('Cost rows go on expense lines.');
    return { who, line };
  }

  app.post('/programs/:programId/lines/:lineId/expense-rows', async (req, reply) => {
    const { programId, lineId } = req.params as { programId: string; lineId: string };
    const { who, line } = await expenseLine(req, programId, lineId);
    const b = expenseRowSchema.parse(req.body);
    await checkExpenseRow(programId, b);
    const created = await db.transaction(async (tx) => {
      const [{ next }] = (await tx
        .select({ next: sql<number>`coalesce(max(${expenseRows.sortOrder}), -1)::int + 1` })
        .from(expenseRows)
        .where(eq(expenseRows.lineId, line.id))) as [{ next: number }];
      const [row] = await tx
        .insert(expenseRows)
        .values({ ...b, quantity: String(b.quantity), unitCost: String(b.unitCost), programId, lineId: line.id, sortOrder: next, createdBy: who.userId, updatedBy: who.userId })
        .returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'expense_row', entityId: row!.id, action: 'create', after: businessFields(row!) });
      return row!;
    });
    reply.status(201);
    return expenseRowFields(created);
  });

  app.patch('/programs/:programId/lines/:lineId/expense-rows/:rowId', async (req) => {
    const { programId, lineId, rowId } = req.params as { programId: string; lineId: string; rowId: string };
    const { who, line } = await expenseLine(req, programId, lineId);
    const { version, quantity, unitCost, ...rest } = expenseRowUpdateSchema.parse(req.body);
    const [before] = await db.select().from(expenseRows).where(and(eq(expenseRows.id, rowId), eq(expenseRows.lineId, line.id), isNull(expenseRows.deletedAt)));
    if (!before) throw notFound('Row not found');
    await checkExpenseRow(programId, rest, before);
    const changes: Partial<typeof expenseRows.$inferInsert> = { ...rest };
    if (quantity !== undefined) changes.quantity = String(quantity);
    if (unitCost !== undefined) changes.unitCost = String(unitCost);
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(expenseRows)
        .set({ ...changes, version: sql`${expenseRows.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(expenseRows.id, rowId), eq(expenseRows.version, version)))
        .returning();
      if (!after) throw stale('row');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'expense_row', entityId: rowId, action: 'update', before: businessFields(before), after: businessFields(after) });
      return expenseRowFields(after);
    });
  });

  app.delete('/programs/:programId/lines/:lineId/expense-rows/:rowId', async (req) => {
    const { programId, lineId, rowId } = req.params as { programId: string; lineId: string; rowId: string };
    const { who, line } = await expenseLine(req, programId, lineId);
    const { reason, version } = deleteSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(expenseRows).where(and(eq(expenseRows.id, rowId), eq(expenseRows.lineId, line.id), isNull(expenseRows.deletedAt)));
      if (!before) throw notFound('Row not found');
      const [after] = await tx
        .update(expenseRows)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${expenseRows.version} + 1` })
        .where(and(eq(expenseRows.id, rowId), eq(expenseRows.version, version)))
        .returning();
      if (!after) throw stale('row');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'expense_row', entityId: rowId, action: 'delete', before: businessFields(before), after: { reason } });
    });
    return { ok: true };
  });
}
