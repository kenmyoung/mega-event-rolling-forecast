// Forecast lines and quantity rows (FCL-01 to FCL-05), priced live by the engine.
//
// Venue roles see and edit only their assigned venues' lines, at client rates:
// their serializers have no cost, margin or supplier fields (NFR-01, NFR-02).

import { and, eq, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  afterLineStep,
  can,
  deleteSchema,
  expenseRowSchema,
  figureLocked,
  expenseRowUpdateSchema,
  isVenueScoped,
  LINE_STEP_LABEL,
  LINE_STEP_RIGHT,
  LINE_STEPS,
  lineCreateSchema,
  linePasteSchema,
  lineProblem,
  lineStepProblem,
  lineSteps,
  lineUpdateSchema,
  type LineStep,
  onVenuePlan,
  parsePastedLines,
  quantityRowSchema,
  quantityRowUpdateSchema,
  ROW_SHAPE_LABELS,
  type Principal,
  type RowShape,
  venueKey,
} from '@rolling-forecast/domain';
import { calculateProgram, type LineResult, type PricedRow } from '@rolling-forecast/engine';
import { checkAssumptionPick, checkAssumptionPicks, teamMemberIds } from '../assumptions.js';
import { pickShift } from '../rates/day-rates.js';
import { assumptionIdFor, checkListPick } from '../rates/catalog.js';
import { removeAssignmentsAt } from '../rates/assignments.js';
import { audit, businessFields, type AuditAction } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { clientCommitments, contingencyDrawdowns, expenseRows, forecastLines, purchaseOrders, quantityRows, referenceItems, risks, supplierInvoices, suppliers, venueWindows, venues } from '../db/schema.js';
import { loadProgramInput } from '../forecast/input.js';
import { lineCheck } from '../forecast/order-records.js';
import { readForecastData } from '../forecast/lines-data.js';
import { assertFigureOpen, holdRows, lineState, releaseHeldRows } from '../forecast/maturity.js';
import { expenseRowFields, lineRecord, nextLineCodes, pickRowTarget, readCostRows, readLines, readRow, readRows, rowFields, rowRecord, type LineView } from '../forecast/line-records.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { describeUse, type Usage } from '../lists.js';

export { expenseRowFields, rowFields };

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

function lineFields(l: LineView, venueName: string) {
  return {
    id: l.id, code: l.code, description: l.description, venueId: l.venueId, venue: venueName,
    workstreamId: l.workstreamId, workstream: l.workstream,
    revenueCategoryId: l.revenueCategoryId, revenueCategory: l.revenueCategory, expenseCategoryId: l.expenseCategoryId, expenseCategory: l.expenseCategory,
    // The owner's name stays on the line after they leave the team; ownerLeft says so.
    ownerId: l.ownerId, owner: l.owner, ownerLeft: !!l.ownerId && !l.ownerOnTeam,
    startMonth: l.startMonth, endMonth: l.endMonth, model: l.model, note: l.note, version: l.version,
    // Where the line is on its path. A revision is open while an approved line is being changed.
    tier: l.tier, revision: l.revision, tierAt: l.tierAt,
    // A Fixed line's amount, and while it is revised the amount the client approved, which the forecast still counts.
    amount: l.amount === null ? null : Number(l.amount), approvedAmount: l.approvedAmount === null ? null : Number(l.approvedAmount),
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
    // The line's revenue range at its tier, whatever its revenue comes from.
    revenueLow: r?.downsideRevenue ?? 0,
    revenueHigh: r?.upsideRevenue ?? 0,
    // Quantity rows priced but not in the forecast: the estimate is not marked ready, or they are a revision the client has not approved.
    uncountedRevenue: r?.uncountedRevenue ?? 0,
    clientInvoiced: r?.invoiced ?? 0,
  };
}

function costFigures(l: LineView, r: LineResult | undefined) {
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
    // The margin the forecast applies to revenue no purchase order covers yet.
    marginUncommitted: r?.marginUncommitted ?? 0,
    uncountedCost: r?.uncountedCost ?? 0,
    uncommittedRevenue: r?.uncommittedRevenue ?? 0,
    committedCost: r?.committedCost ?? 0,
    supplierInvoiced: r?.supplierInvoiced ?? 0,
    sellValueCovered: r?.sellValueCovered ?? 0,
    etc: r?.etc ?? 0,
    costEac: r?.costEac ?? 0,
    grossProfit: r?.grossProfit ?? 0,
    gpPct: r?.gpPct ?? 0,
    // The forecast's own check, or the flag for client invoices above the line's revenue.
    check: lineCheck(r),
  };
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
  // Who the row is costed from, how that was decided (an assignment on the line, the venue or the program, the item's one quote, or its dearest quote), and what is wrong with it, if anything.
  suppliers: p?.supply?.suppliers ?? [],
  costedVia: p?.supply?.via ?? 'none',
  supplyFlag: p?.supply?.flag ?? '',
  ...(p?.dayMix ? { dayMix: p.dayMix } : {}),
  ...(p?.rental ? { rental: p.rental } : {}),
});

/** Runs the engine and pairs each stored row with its priced result. */
export async function priced(db: Db, programId: string, set: 'active' | 'preview') {
  const [input, stored] = await Promise.all([loadProgramInput(db, programId, set), readForecastData(db, programId)]);
  const result = calculateProgram(input);
  // The engine prices the rows in the order they were handed over, held copies included.
  const pricedRow = new Map(stored.engineRows.map((r, i) => [r.id, result.rows[i]]));
  const lineResult = new Map(result.lines.map((l) => [l.id, l]));
  const venueName = new Map(stored.venues.map((v) => [v.id, v.name]));
  const pricedExpense = new Map(result.expenseRows.map((r) => [r.id, r]));
  return { stored, pricedRow, lineResult, venueName, pricedExpense };
}

/**
 * A note for each live purchase order on a line that is with a supplier none
 * of the line's rows are costed from. The order is not refused or changed: it
 * is what finance placed. A line with no costed supplier has no notes.
 */
async function orderSupplierNotes(db: Db, lineId: string, rowSuppliers: string[][]): Promise<string[]> {
  const costedFrom = [...new Set(rowSuppliers.flat())].sort((a, b) => a.localeCompare(b));
  if (!costedFrom.length) return [];
  const orders = await db
    .select({ number: purchaseOrders.poNumber, supplier: suppliers.name })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(and(eq(purchaseOrders.lineId, lineId), isNull(purchaseOrders.deletedAt), sql`${purchaseOrders.status} <> 'Cancelled'`))
    .orderBy(purchaseOrders.poNumber);
  const known = new Set(costedFrom.map((s) => s.trim().toLowerCase()));
  return orders
    .filter((o) => !known.has(o.supplier.trim().toLowerCase()))
    .map((o) => `Purchase order ${o.number} is with ${o.supplier}. This line's rows are costed from ${listed(costedFrom)}.`);
}
const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]!);

/** How a plan the client has is described where it holds a line in place. */
const HELD_PLAN: Record<string, string> = { submitted: 'submitted to the client', signed_off: 'signed off by the client' };

const SHAPE_NEEDS: Record<RowShape, string> = {
  quantity: 'is priced per unit, so its row takes a quantity',
  labor: 'is a Labor item, so its row takes a crew and a number of days',
  rental: 'is a Rental item, so its row takes a number of units and a number of days',
};

const STEP_AUDIT: Record<LineStep, AuditAction> = { ready: 'line_ready', unready: 'line_unready', submit: 'line_submit', approve: 'line_approve', revise: 'line_revise' };

export function lineRoutes(app: FastifyInstance, db: Db) {
  async function requireLine(programId: string, lineId: string, who: Principal) {
    const [line] = await readLines(db, programId, eq(forecastLines.id, lineId));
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

  /** A cost row's unit cost can come from a live assumption whose purpose is Unit cost, and its unit from the Units list. */
  async function checkExpenseRow(programId: string, b: { unitCostAssumptionKey?: string; unitId?: string | null }, current?: { unitCostAssumptionKey: string; unitId: string | null }) {
    await checkAssumptionPick(db, programId, b.unitCostAssumptionKey, 'expenseUnitCost', current?.unitCostAssumptionKey);
    await checkListPick(db, programId, 'unit', b.unitId, current?.unitId);
  }

  /**
   * What a line links to. A value the line already has always passes, so a
   * line keeps a list value, an assumption or a venue that was retired after
   * it was picked, and an owner who has since left the team.
   */
  async function checkLineRefs(
    programId: string,
    body: { venueId?: string; workstreamId?: string; revenueCategoryId?: string | null; expenseCategoryId?: string | null; ownerId?: string | null; revenueAssumptionKey?: string; marginAssumptionKey?: string },
    current?: LineView,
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
    await checkListPick(db, programId, 'workstream', body.workstreamId, current?.workstreamId);
    await checkListPick(db, programId, 'revenue_category', body.revenueCategoryId, current?.revenueCategoryId);
    await checkListPick(db, programId, 'expense_category', body.expenseCategoryId, current?.expenseCategoryId);
    if (body.ownerId && body.ownerId !== current?.ownerId && !(await teamMemberIds(db, programId)).has(body.ownerId)) {
      throw badRequest("A line's owner is someone on the program's team. Add the person on the Team page first.");
    }
  }

  /** The person adding a line owns it, when they are on the program's team. */
  const defaultOwner = async (programId: string, userId: string) => ((await teamMemberIds(db, programId)).has(userId) ? userId : null);

  /** What points at a line and would be left pointing at nothing if it went. */
  async function lineUsage(lineId: string): Promise<Usage> {
    const n = sql<number>`count(*)::int`;
    const [[commitments], [orders], [invoices], [lineRisks], [drawdowns]] = await Promise.all([
      db.select({ n }).from(clientCommitments).where(and(eq(clientCommitments.lineId, lineId), isNull(clientCommitments.deletedAt))),
      db.select({ n }).from(purchaseOrders).where(and(eq(purchaseOrders.lineId, lineId), isNull(purchaseOrders.deletedAt))),
      db
        .select({ n })
        .from(supplierInvoices)
        .innerJoin(purchaseOrders, eq(purchaseOrders.id, supplierInvoices.purchaseOrderId))
        .where(and(eq(purchaseOrders.lineId, lineId), isNull(purchaseOrders.deletedAt), isNull(supplierInvoices.deletedAt))),
      db.select({ n }).from(risks).where(and(eq(risks.lineId, lineId), isNull(risks.deletedAt))),
      db.select({ n }).from(contingencyDrawdowns).where(and(eq(contingencyDrawdowns.lineId, lineId), isNull(contingencyDrawdowns.deletedAt))),
    ]);
    const parts = (
      [
        [commitments, ['client invoice', 'client invoices']],
        [orders, ['purchase order', 'purchase orders']],
        [invoices, ['supplier invoice', 'supplier invoices']],
        [lineRisks, ['risk', 'risks']],
        [drawdowns, ['contingency drawdown', 'contingency drawdowns']],
      ] as const
    )
      .filter(([c]) => (c?.n ?? 0) > 0)
      .map(([c, what]) => ({ what: [...what] as [string, string], n: c!.n }));
    return { total: parts.reduce((s, p) => s + p.n, 0), parts };
  }

  /** A venue plan the client has (submitted or signed off) holds its lines: null when the plan is a draft. */
  async function heldPlan(venueId: string): Promise<{ name: string; state: string } | null> {
    const [v] = await db.select({ name: venues.name, planStatus: venues.planStatus }).from(venues).where(eq(venues.id, venueId));
    const state = v ? HELD_PLAN[v.planStatus] : undefined;
    return v && state ? { name: v.name, state } : null;
  }

  /**
   * The window a labor row is placed on: one of its line's venue's windows that has a phase.
   * The row shows the window's phase and holds none of its own. A window the row is already on stays valid.
   */
  async function pickWindow(programId: string, venueId: string, windowId: string, current?: string | null) {
    const [w] = await db
      .select({ id: venueWindows.id, label: venueWindows.label, phaseId: venueWindows.phaseId, phase: referenceItems.value })
      .from(venueWindows)
      .leftJoin(referenceItems, eq(referenceItems.id, venueWindows.phaseId))
      .where(and(eq(venueWindows.id, windowId), eq(venueWindows.programId, programId), eq(venueWindows.venueId, venueId), isNull(venueWindows.deletedAt)));
    if (!w) throw badRequest("That window is not one of this line's venue's windows.");
    if (!w.phaseId && windowId !== current) throw badRequest(`The ${w.label} window has no phase, so it is information only. Pick a window that has a phase.`);
    return { id: w.id, phaseId: w.phaseId };
  }

  // ------------------------------------------------------------------ lines

  app.get('/programs/:programId/lines', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    const { venueId, set } = req.query as { venueId?: string; set?: string };
    const scope = await venueScope(db, who, programId);
    const seesCosts = can(who, 'costs.view');
    const { stored, lineResult, venueName } = await priced(db, programId, set === 'preview' ? 'preview' : 'active');
    const shared = new Set(stored.venues.filter((v) => v.isShared).map((v) => v.id));
    return stored.lines
      .filter((l) => (!scope || (scope.has(l.venueId) && l.model !== 'Expense')) && (!venueId || l.venueId === venueId))
      .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))
      .map((l) => ({
        ...lineFields(l, venueName.get(l.venueId) ?? ''),
        onPlan: onVenuePlan(l.model, shared.has(l.venueId)),
        ...(seesCosts ? costFigures(l, lineResult.get(l.code)) : clientFigures(lineResult.get(l.code))),
      }));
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
    const venue = stored.venues.find((v) => v.id === line.venueId);
    const planStatus = venue?.planStatus ?? 'draft';
    const state = await lineState(db, line, venue);
    // While a revision is open, each row shows what the client approved for it; a row added in the revision has no approved figure.
    const held = stored.heldRows.filter((r) => r.lineId === line.id);
    const approvedFor = new Map(held.map((h) => [h.heldFrom, pricedRow.get(h.id)?.revenue ?? 0]));
    const revised = line.revision && line.model === 'Rate card';
    const orderNotes = seesCosts ? await orderSupplierNotes(db, line.id, rows.map((r) => pricedRow.get(r.id)?.supply?.suppliers ?? [])) : [];
    return {
      ...lineFields(line, venueName.get(line.venueId) ?? ''),
      ...(seesCosts ? costFigures(line, lineResult.get(line.code)) : clientFigures(lineResult.get(line.code))),
      planStatus,
      onPlan: state.onPlan,
      // The steps this person can take on the line now.
      steps: lineSteps(state).filter((step) => can(who, LINE_STEP_RIGHT[step])).map((step) => ({ step, label: LINE_STEP_LABEL[step] })),
      // Why the estimate cannot be marked ready yet, when that is the next step.
      readyProblem: line.model !== 'Expense' && line.tier === 'Allowance' ? lineStepProblem('ready', state) : null,
      // Why the line's quantity rows or amount cannot be changed now, or null when they can.
      locked: figureLocked(state),
      ...(revised ? { revisionRows: { approved: held.length, removed: held.filter((h) => !rows.some((r) => r.id === h.heldFrom)).length } } : {}),
      rows: rows.map((r) => ({
        ...rowFields(r),
        // Every row of a line is at the line's tier.
        tier: line.tier,
        ...(seesCosts ? costRow(pricedRow.get(r.id)) : clientRow(pricedRow.get(r.id))),
        ...(revised ? { approvedRevenue: approvedFor.get(r.id) ?? null } : {}),
      })),
      ...(seesCosts
        ? {
            // Purchase orders placed with a supplier the line's rows are not costed from. The order stands: it is what was placed.
            orderNotes,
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
    const { revenueAssumptionKey, marginAssumptionKey, ownerId, amount, ...fields } = lineCreateSchema.parse(req.body);
    const venueId = fields.venueId ?? (await sharedVenue(programId, who.userId));
    await checkLineRefs(programId, { ...fields, venueId, ownerId, revenueAssumptionKey, marginAssumptionKey });
    const links = {
      ownerId: ownerId === undefined ? await defaultOwner(programId, who.userId) : ownerId,
      revenueAssumptionId: await assumptionIdFor(db, programId, revenueAssumptionKey),
      marginAssumptionId: await assumptionIdFor(db, programId, marginAssumptionKey),
      amount: amount === null ? null : String(amount),
    };
    const created = await db.transaction(async (tx) => {
      // The app gives the line its code.
      const [code] = await nextLineCodes(tx as Db, programId, 1);
      const [row] = await tx.insert(forecastLines).values({ ...fields, ...links, venueId, code: code!, programId, createdBy: who.userId, updatedBy: who.userId }).returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'forecast_line', entityId: row!.id, action: 'create', after: businessFields(row!) });
      return row!;
    });
    reply.status(201);
    return { id: created.id, code: created.code, version: created.version };
  });

  // Several lines at once, each given the next code. Every row must be right, or none is added.
  app.post('/programs/:programId/lines/paste', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'lines.manage')) throw forbidden();
    const body = linePasteSchema.parse(req.body);
    const cell = (v: string | null) => (v ?? '').replace(/[\t\r\n]+/g, ' ');
    const ownerId = await defaultOwner(programId, who.userId);
    const needsShared = body.lines.some((l) => !l.venue);
    const shared = needsShared ? await sharedVenue(programId, who.userId) : null;
    const created = await db.transaction(async (tx) => {
      const t = tx as Db;
      const [liveVenues, lists] = await Promise.all([
        tx.select({ id: venues.id, code: venues.code }).from(venues).where(and(eq(venues.programId, programId), isNull(venues.deletedAt), isNull(venues.retiredAt))),
        tx.select().from(referenceItems).where(and(eq(referenceItems.programId, programId), isNull(referenceItems.deletedAt), isNull(referenceItems.retiredAt))),
      ]);
      const values = (list: string) => lists.filter((r) => r.list === list);
      const rows = parsePastedLines(
        body.lines.map((l) => [l.description, l.venue, l.workstream, l.model, l.revenueCategory, l.expenseCategory, l.startMonth, l.endMonth].map(cell).join('\t')).join('\n'),
        {
          venues: liveVenues.map((v) => v.code),
          workstreams: values('workstream').map((r) => r.value),
          revenueCategories: values('revenue_category').map((r) => r.value),
          expenseCategories: values('expense_category').map((r) => r.value),
        },
      );
      const bad = rows.find((r) => r.problem);
      if (bad) throw badRequest(`Row ${bad.line}: ${bad.problem}. Nothing was added.`);
      const venueId = new Map(liveVenues.map((v) => [venueKey(v.code), v.id]));
      const idIn = (list: string) => new Map(values(list).map((r) => [venueKey(r.value), r.id]));
      const [workstreamId, revenueId, expenseId] = [idIn('workstream'), idIn('revenue_category'), idIn('expense_category')];
      const codes = await nextLineCodes(t, programId, rows.length);
      const made: { id: string; code: string }[] = [];
      for (const [i, r] of rows.entries()) {
        const [row] = await tx
          .insert(forecastLines)
          .values({
            programId, code: codes[i]!, description: r.description, venueId: r.venue ? venueId.get(venueKey(r.venue))! : shared!, workstreamId: workstreamId.get(venueKey(r.workstream))!,
            revenueCategoryId: r.revenueCategory ? revenueId.get(venueKey(r.revenueCategory))! : null, expenseCategoryId: r.expenseCategory ? expenseId.get(venueKey(r.expenseCategory))! : null,
            ownerId, startMonth: r.startMonth || null, endMonth: r.endMonth || null, model: r.model, createdBy: who.userId, updatedBy: who.userId,
          })
          .returning();
        await audit(t, { programId, actorId: who.userId, entity: 'forecast_line', entityId: row!.id, action: 'create', after: businessFields(row!) });
        made.push({ id: row!.id, code: row!.code });
      }
      return made;
    });
    reply.status(201);
    return { added: created };
  });

  app.patch('/programs/:programId/lines/:lineId', async (req) => {
    const { programId, lineId } = req.params as { programId: string; lineId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'lines.manage')) throw forbidden();
    const { version, revenueAssumptionKey, marginAssumptionKey, amount, ...changes } = lineUpdateSchema.parse(req.body);
    const before = await requireLine(programId, lineId, who);
    await checkLineRefs(programId, { ...changes, revenueAssumptionKey, marginAssumptionKey }, before);
    const model = changes.model ?? before.model;
    const toExpense = model === 'Expense' && before.model !== 'Expense';
    if (model !== before.model) {
      // The commercial model sets the line's one path, so it changes only before the line has started along it.
      if (before.tier !== 'Allowance') throw conflict(`${before.code} is at ${before.tier}, so its commercial model is set. The model can change only while a line is at Allowance.`);
      // A client invoice sits on a line that earns revenue, so a line that has one cannot become an Expense line.
      if (model === 'Expense') {
        const [has] = await db.select({ id: clientCommitments.id }).from(clientCommitments).where(and(eq(clientCommitments.lineId, lineId), isNull(clientCommitments.deletedAt))).limit(1);
        if (has) throw badRequest(`${before.code} has client invoices, and an Expense line earns no revenue. Move or remove the invoices first.`);
      }
      // Only a rate-card line has quantity rows, and only an Expense line has cost rows.
      if (before.model === 'Expense') {
        const [has] = await db.select({ id: expenseRows.id }).from(expenseRows).where(and(eq(expenseRows.lineId, lineId), isNull(expenseRows.deletedAt))).limit(1);
        if (has) throw badRequest(`Remove the cost rows before making this a ${model === 'Fixed' ? 'fixed' : 'rate-card'} line.`);
      } else if (model !== 'Rate card') {
        const [has] = await db.select({ id: quantityRows.id }).from(quantityRows).where(and(eq(quantityRows.lineId, lineId), isNull(quantityRows.deletedAt))).limit(1);
        if (has) throw badRequest(`Remove the quantity rows before making this ${model === 'Expense' ? 'an expense' : 'a fixed'} line.`);
      }
    }
    // The amount is a Fixed line's figure: it goes when the line stops being Fixed, and an approved one changes only in a revision.
    const nextAmount = model !== 'Fixed' ? null : amount !== undefined ? amount : before.amount === null ? null : Number(before.amount);
    const amountChanged = nextAmount !== (before.amount === null ? null : Number(before.amount));
    if (amount != null && model !== 'Fixed') throw badRequest('Only a Fixed line has an amount.');
    if (amountChanged && model === 'Fixed' && before.model === 'Fixed') await assertFigureOpen(db, before);
    // A line that becomes an Expense line gives up its revenue category and its revenue assumption, unless the same change says otherwise.
    const next = {
      model: model as 'Rate card' | 'Fixed' | 'Expense',
      venueId: changes.venueId ?? before.venueId,
      revenueCategoryId: changes.revenueCategoryId !== undefined ? changes.revenueCategoryId : toExpense ? null : before.revenueCategoryId,
      expenseCategoryId: changes.expenseCategoryId !== undefined ? changes.expenseCategoryId : before.expenseCategoryId,
      revenueAssumptionKey: revenueAssumptionKey !== undefined ? revenueAssumptionKey : toExpense ? '' : before.revenueAssumptionKey,
      startMonth: changes.startMonth !== undefined ? changes.startMonth : before.startMonth,
      endMonth: changes.endMonth !== undefined ? changes.endMonth : before.endMonth,
    };
    // An Expense line from before this rule keeps a revenue assumption it already has until someone changes it.
    const problem = lineProblem({ ...next, revenueAssumptionKey: next.revenueAssumptionKey === before.revenueAssumptionKey && !toExpense ? '' : next.revenueAssumptionKey });
    if (problem) throw badRequest(problem.message);
    if (changes.venueId && changes.venueId !== before.venueId) {
      // A labor row is placed on one of its venue's windows, so the line stays at the venue while rows are placed.
      const [placed] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(quantityRows)
        .where(and(eq(quantityRows.lineId, lineId), isNull(quantityRows.deletedAt), sql`${quantityRows.windowId} is not null`));
      if (placed && placed.n > 0) {
        throw badRequest(`${placed.n === 1 ? '1 labor row on this line is' : `${placed.n} labor rows on this line are`} placed on a window at its venue. Take ${placed.n === 1 ? 'it' : 'them'} off the window before moving the line.`);
      }
      // A line the client has, or has approved, stays where it is.
      if (before.tier === 'Submitted' || before.tier === 'Approved') {
        throw conflict(`${before.code} is ${before.tier === 'Submitted' ? 'submitted to the client' : 'approved by the client'}, so it stays at its venue.`);
      }
      // A plan the client has holds its lines, and takes no new ones. Only rate-card lines are on a venue plan.
      if (before.model === 'Rate card') {
        const from = await heldPlan(before.venueId);
        if (from) throw conflict(`The plan for ${from.name} is ${from.state}, so its lines stay where they are. The line can move once that plan is a draft again.`);
        const to = await heldPlan(changes.venueId);
        if (to) throw conflict(`The plan for ${to.name} is ${to.state}, so it takes no more lines. The line can move there once that plan is a draft again.`);
      }
    }
    const links = {
      ...(next.revenueCategoryId !== before.revenueCategoryId ? { revenueCategoryId: next.revenueCategoryId } : {}),
      ...(next.revenueAssumptionKey !== before.revenueAssumptionKey ? { revenueAssumptionId: await assumptionIdFor(db, programId, next.revenueAssumptionKey) } : {}),
      ...(marginAssumptionKey !== undefined && marginAssumptionKey !== before.marginAssumptionKey ? { marginAssumptionId: await assumptionIdFor(db, programId, marginAssumptionKey) } : {}),
      ...(amountChanged ? { amount: nextAmount === null ? null : String(nextAmount) } : {}),
    };
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(forecastLines)
        .set({ ...changes, ...links, version: sql`${forecastLines.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(forecastLines.id, lineId), eq(forecastLines.version, version)))
        .returning();
      if (!after) throw stale('line');
      // Only a rate-card line has rows to cost, so supplier assignments made on the line go when it stops being one.
      if (before.model === 'Rate card' && model !== 'Rate card') await removeAssignmentsAt(tx as Db, programId, { lineId }, who.userId, `The line became ${model === 'Expense' ? 'an Expense' : 'a Fixed'} line`);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'forecast_line', entityId: lineId, action: 'update', before: businessFields(lineRecord(before)), after: businessFields(after) });
      return { id: after.id, code: after.code, version: after.version };
    });
  });

  /**
   * Soft-deletes a line and its rows, with a reason. A line stays while a
   * commitment, purchase order, invoice, risk or drawdown points at it, and
   * while the client has its venue's plan.
   */
  app.delete('/programs/:programId/lines/:lineId', async (req) => {
    const { programId, lineId } = req.params as { programId: string; lineId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'lines.manage')) throw forbidden();
    const { reason, version } = deleteSchema.parse(req.body);
    const before = await requireLine(programId, lineId, who);
    const used = await lineUsage(lineId);
    if (used.total) throw conflict(`${before.code} has ${describeUse(used)}, so it cannot be deleted. Remove ${used.total === 1 ? 'that' : 'those'} first, or move ${used.total === 1 ? 'it' : 'them'} to another line.`);
    // What the client has been sent, or has approved, stays in the forecast.
    if (before.tier === 'Submitted' || before.tier === 'Approved') {
      throw conflict(`${before.code} is ${before.tier === 'Submitted' ? 'submitted to the client' : 'approved by the client'}, so it stays.`);
    }
    if (before.model === 'Rate card') {
      const held = await heldPlan(before.venueId);
      if (held) throw conflict(`The plan for ${held.name} is ${held.state}, so its lines stay. ${before.code} can be deleted once that plan is a draft again.`);
    }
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
      await removeAssignmentsAt(tx as Db, programId, { lineId }, who.userId, `Line deleted: ${reason}`);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'forecast_line', entityId: lineId, action: 'delete', before: businessFields(lineRecord(before)), after: { reason } });
    });
    return { ok: true };
  });

  // ------------------------------------------------------------ line steps

  /**
   * A line's own steps along the tiers. Anyone who can change lines marks an
   * estimate ready or takes it back. Submitting, approving and revising belong
   * to lines with no venue plan, and use the plan's two rights.
   */
  app.post('/programs/:programId/lines/:lineId/steps/:step', async (req) => {
    const { programId, lineId, step } = req.params as { programId: string; lineId: string; step: LineStep };
    if (!LINE_STEPS.includes(step)) throw notFound('Unknown step');
    const who = await principalFor(db, req, programId);
    if (!can(who, LINE_STEP_RIGHT[step])) throw forbidden();
    const { version } = deleteSchema.pick({ version: true }).parse(req.body);
    const before = await requireLine(programId, lineId, who);
    const state = await lineState(db, before);
    const problem = lineStepProblem(step, state);
    if (problem) throw conflict(problem);
    const next = afterLineStep(step, before);
    const fixed = before.model === 'Fixed';
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const [after] = await tx
        .update(forecastLines)
        .set({
          tier: next.tier, revision: next.revision, tierAt: new Date(), tierBy: who.userId,
          // A Fixed line's approved amount is kept beside the one being revised, and dropped when the revision is approved.
          ...(fixed && step === 'revise' ? { approvedAmount: before.amount } : {}),
          ...(step === 'approve' ? { approvedAmount: null } : {}),
          version: sql`${forecastLines.version} + 1`, updatedAt: new Date(), updatedBy: who.userId,
        })
        .where(and(eq(forecastLines.id, lineId), eq(forecastLines.version, version)))
        .returning();
      if (!after) throw stale('line');
      // A rate-card line's approved rows are copied when a revision starts, and the copies go when it is approved.
      const rows = fixed ? 0 : step === 'revise' ? await holdRows(t, [lineId], who.userId) : step === 'approve' && before.revision ? await releaseHeldRows(t, [lineId], who.userId, 'Revision approved by the client') : 0;
      await audit(t, {
        programId, actorId: who.userId, entity: 'forecast_line', entityId: lineId, action: STEP_AUDIT[step],
        before: { tier: before.tier, revision: before.revision },
        after: { tier: after.tier, revision: after.revision, ...(fixed ? { amount: after.amount } : {}), ...(rows ? { approvedRowsKept: step === 'revise' ? rows : undefined, approvedRowsReplaced: step === 'approve' ? rows : undefined } : {}) },
      });
      return { id: after.id, code: after.code, tier: after.tier, revision: after.revision, version: after.version };
    });
  });

  // ----------------------------------------------------------- quantity rows

  app.post('/programs/:programId/lines/:lineId/rows', async (req, reply) => {
    const { programId, lineId } = req.params as { programId: string; lineId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'quantities.edit')) throw forbidden();
    const line = await requireLine(programId, lineId, who);
    if (line.model === 'Expense') throw badRequest('An expense line takes cost rows, not quantities.');
    if (line.model === 'Fixed') throw badRequest('A fixed line has an amount, not quantity rows. Enter the amount on the line.');
    await assertFigureOpen(db, line);
    const body = quantityRowSchema.parse(req.body);
    // The item's pricing model gives the row its shape, and the shape says which figures it takes.
    const target = await pickRowTarget(db, programId, body);
    const needs = (...given: (number | undefined)[]) => {
      if (given.some((v) => v === undefined)) throw badRequest(`${target.code} ${SHAPE_NEEDS[target.shape]}.`);
    };
    if (target.shape !== 'labor' && (body.windowId || body.phaseId)) throw badRequest('Only a labor row has a phase or is placed on a window.');
    let values: Partial<typeof quantityRows.$inferInsert>;
    if (target.shape === 'quantity') {
      needs(body.quantity);
      values = { quantity: String(body.quantity) };
    } else if (target.shape === 'rental') {
      needs(body.units, body.days);
      values = { count: String(body.units), days: String(body.days) };
    } else {
      needs(body.crew, body.days);
      // A labor row on a window shows the window's phase; with no window it can hold a phase of its own and its days are not set.
      const window = body.windowId ? await pickWindow(programId, line.venueId, body.windowId) : null;
      if (!window) await checkListPick(db, programId, 'phase', body.phaseId);
      values = {
        count: String(body.crew), days: String(body.days), windowId: window?.id ?? null, phaseId: window ? null : body.phaseId, billable: body.billable,
        shiftId: await pickShift(db, programId, body.shiftId),
      };
    }
    const created = await db.transaction(async (tx) => {
      const [{ next }] = (await tx
        .select({ next: sql<number>`coalesce(max(${quantityRows.sortOrder}), -1)::int + 1` })
        .from(quantityRows)
        .where(eq(quantityRows.lineId, line.id))) as [{ next: number }];
      const [row] = await tx
        .insert(quantityRows)
        .values({ programId, lineId: line.id, itemId: target.itemId, mixId: target.mixId, note: body.note, ...values, sortOrder: next, createdBy: who.userId, updatedBy: who.userId })
        .returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'quantity_row', entityId: row!.id, action: 'create', after: businessFields(row!) });
      return row!;
    });
    reply.status(201);
    return rowFields(await readRow(db, programId, created.id));
  });

  app.patch('/programs/:programId/lines/:lineId/rows/:rowId', async (req) => {
    const { programId, lineId, rowId } = req.params as { programId: string; lineId: string; rowId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'quantities.edit')) throw forbidden();
    const line = await requireLine(programId, lineId, who);
    if (line.model === 'Fixed') throw badRequest('A fixed line takes its revenue from its amount, so its quantity rows are not counted. They can only be removed.');
    await assertFigureOpen(db, line);
    const { version, itemId, mixId, quantity, crew, units, days, uplift, phaseId, windowId, shiftId, billable, ...plain } = quantityRowUpdateSchema.parse(req.body);
    const [before] = await readRows(db, programId, and(eq(quantityRows.id, rowId), eq(quantityRows.lineId, line.id)));
    if (!before) throw notFound('Row not found');
    const changes: Partial<typeof quantityRows.$inferInsert> = { ...plain };
    if ((itemId && itemId !== before.itemId) || (mixId && mixId !== before.mixId)) {
      // A row keeps its shape, so its item changes only to one priced the same way.
      const target = await pickRowTarget(db, programId, { itemId, mixId });
      if (target.shape !== before.shape) {
        throw badRequest(`${target.code} ${SHAPE_NEEDS[target.shape]}. This is a ${ROW_SHAPE_LABELS[before.shape].toLowerCase()} row and a row keeps its shape: add a new row for ${target.code} instead.`);
      }
      Object.assign(changes, { itemId: target.itemId, mixId: target.mixId, legacyCode: null });
    }
    if (before.daily && (crew !== undefined || units !== undefined || days !== undefined)) {
      throw badRequest('This row is planned day by day. Change its days on the venue plan.');
    }
    if (before.shape === 'quantity') {
      if (quantity !== undefined) changes.quantity = String(quantity);
    } else {
      const count = before.shape === 'labor' ? crew : units;
      if (count !== undefined) changes.count = String(count);
      if (days !== undefined) changes.days = String(days);
    }
    if (before.shape === 'labor') {
      const onWindow = windowId !== undefined ? windowId : before.windowId;
      if (windowId !== undefined) changes.windowId = windowId;
      if (onWindow) {
        // On a window the row shows the window's phase and holds none of its own.
        await pickWindow(programId, line.venueId, onWindow, before.windowId);
        changes.phaseId = null;
      } else if (phaseId !== undefined) {
        await checkListPick(db, programId, 'phase', phaseId, before.phaseId);
        changes.phaseId = phaseId;
      } else if (before.windowId) {
        // A row taken off its window keeps that window's phase as its own.
        const [was] = await db.select({ phaseId: venueWindows.phaseId }).from(venueWindows).where(eq(venueWindows.id, before.windowId));
        changes.phaseId = was?.phaseId ?? null;
      }
      if (shiftId !== undefined) changes.shiftId = await pickShift(db, programId, shiftId, before.shiftId);
      if (billable !== undefined) changes.billable = billable;
      // The old per-row uplift is no longer entered: it can only be cleared.
      if (uplift !== undefined) changes.uplift = '0';
    }
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(quantityRows)
        .set({ ...changes, version: sql`${quantityRows.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(quantityRows.id, rowId), eq(quantityRows.version, version)))
        .returning();
      if (!after) throw stale('row');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'quantity_row', entityId: rowId, action: 'update', before: businessFields(rowRecord(before)), after: businessFields(after) });
      return rowFields(await readRow(tx as Db, programId, rowId));
    });
  });

  app.delete('/programs/:programId/lines/:lineId/rows/:rowId', async (req) => {
    const { programId, lineId, rowId } = req.params as { programId: string; lineId: string; rowId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'quantities.edit')) throw forbidden();
    const line = await requireLine(programId, lineId, who);
    // Rows left on a Fixed line from before are not counted, so they can always be removed.
    if (line.model !== 'Fixed') await assertFigureOpen(db, line);
    const { reason, version } = deleteSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(quantityRows).where(and(eq(quantityRows.id, rowId), eq(quantityRows.lineId, line.id), isNull(quantityRows.deletedAt), eq(quantityRows.held, false)));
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
    const { unitCostAssumptionKey, ...b } = expenseRowSchema.parse(req.body);
    await checkExpenseRow(programId, { unitCostAssumptionKey, unitId: b.unitId });
    const unitCostAssumptionId = await assumptionIdFor(db, programId, unitCostAssumptionKey);
    const created = await db.transaction(async (tx) => {
      const [{ next }] = (await tx
        .select({ next: sql<number>`coalesce(max(${expenseRows.sortOrder}), -1)::int + 1` })
        .from(expenseRows)
        .where(eq(expenseRows.lineId, line.id))) as [{ next: number }];
      const [row] = await tx
        .insert(expenseRows)
        .values({ ...b, unitCostAssumptionId, quantity: String(b.quantity), unitCost: String(b.unitCost), programId, lineId: line.id, sortOrder: next, createdBy: who.userId, updatedBy: who.userId })
        .returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'expense_row', entityId: row!.id, action: 'create', after: businessFields(row!) });
      return row!;
    });
    reply.status(201);
    return expenseRowFields((await readCostRows(db, programId, eq(expenseRows.id, created.id)))[0]!);
  });

  app.patch('/programs/:programId/lines/:lineId/expense-rows/:rowId', async (req) => {
    const { programId, lineId, rowId } = req.params as { programId: string; lineId: string; rowId: string };
    const { who, line } = await expenseLine(req, programId, lineId);
    const { version, quantity, unitCost, unitCostAssumptionKey, ...rest } = expenseRowUpdateSchema.parse(req.body);
    const [before] = await readCostRows(db, programId, and(eq(expenseRows.id, rowId), eq(expenseRows.lineId, line.id)));
    if (!before) throw notFound('Row not found');
    await checkExpenseRow(programId, { unitCostAssumptionKey, unitId: rest.unitId }, before);
    const changes: Partial<typeof expenseRows.$inferInsert> = { ...rest };
    if (unitCostAssumptionKey !== undefined && unitCostAssumptionKey !== before.unitCostAssumptionKey) changes.unitCostAssumptionId = await assumptionIdFor(db, programId, unitCostAssumptionKey);
    if (quantity !== undefined) changes.quantity = String(quantity);
    if (unitCost !== undefined) changes.unitCost = String(unitCost);
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(expenseRows)
        .set({ ...changes, version: sql`${expenseRows.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(expenseRows.id, rowId), eq(expenseRows.version, version)))
        .returning();
      if (!after) throw stale('row');
      const { unit: _unit, unitCostAssumptionKey: _key, ...record } = before;
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'expense_row', entityId: rowId, action: 'update', before: businessFields(record), after: businessFields(after) });
      return expenseRowFields((await readCostRows(tx as Db, programId, eq(expenseRows.id, rowId)))[0]!);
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
