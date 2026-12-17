// Venue plans (VEN-01 to VEN-04): one venue's quantities at client rates, and
// the draft → submitted → signed-off workflow that moves its rate-card lines
// up the tiers. A line's tier is the tier of all its rows.
//
// Everyone sees this screen at client rates only. Cost and margin stay on the
// line screens, behind costs.view.

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { assumedDaily, can, canEditVenueDetails, chargedQuantity, cleanDaily, dailyTotal, engineCounts, type Daily, figureLocked, lineStepProblem, type PlanStatus, type Principal, type Right, PLAN_TIERS, rowDaysSchema, timelineWindows } from '@rolling-forecast/domain';
import { audit, businessFields, type AuditAction } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { catalogItems, forecastLines, quantityRows, users, venues } from '../db/schema.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { hiresOf, priceFor, priceHires, splitByDayType } from '@rolling-forecast/engine';
import { resolveProgramRates } from '../rates/book.js';
import { readItems } from '../rates/catalog.js';
import { readDayRates, rowShifts } from '../rates/day-rates.js';
import { readWindows } from '../venue-windows.js';
import { clientRow, priced, rowFields, venueScope } from './lines.js';
import { lineCategory, readLines, readRow, readRows, rowRecord } from '../forecast/line-records.js';
import { holdRows, lineState, releaseHeldRows } from '../forecast/maturity.js';
import { serializeVenue } from './venues.js';

const versionBody = z.object({ version: z.number().int() });

// Submitting to the client and recording the client's approval are separate
// rights. Reopening starts a new version to submit, so it goes with submitting.
const STEPS: Record<PlanStep, { from: PlanStatus; to: PlanStatus; promote: 'submitted' | 'signedOff' | null; action: AuditAction; right: Right }> = {
  submit: { from: 'draft', to: 'submitted', promote: 'submitted', action: 'plan_submit', right: 'plan.submit' },
  'sign-off': { from: 'submitted', to: 'signed_off', promote: 'signedOff', action: 'plan_sign_off', right: 'plan.approve' },
  reopen: { from: 'signed_off', to: 'draft', promote: null, action: 'plan_reopen', right: 'plan.submit' },
};
type PlanStep = 'submit' | 'sign-off' | 'reopen';

type Place = { tier: string; revision: string | null };
/**
 * Where a plan step leaves one of the plan's lines, or null when it stays put.
 * A line still at Allowance is not part of what the client is sent, so it stays.
 * Reopening a signed-off plan opens a revision of each approved line: what the
 * client approved stays in the forecast until the new version is signed off.
 */
function afterPlanStep(step: PlanStep, l: Place): Place | null {
  if (step === 'submit') return l.revision === 'draft' ? { tier: 'Approved', revision: 'submitted' } : l.tier === 'Estimate' ? { tier: 'Submitted', revision: null } : null;
  if (step === 'sign-off') return l.revision === 'submitted' || l.tier === 'Submitted' ? { tier: 'Approved', revision: null } : null;
  return l.tier === 'Approved' && !l.revision ? { tier: 'Approved', revision: 'draft' } : null;
}
/** The right needed for the step a plan in each state takes next. */
const NEXT_STEP_RIGHT: Record<PlanStatus, Right> = { draft: STEPS.submit.right, submitted: STEPS['sign-off'].right, signed_off: STEPS.reopen.right };

const STATUS_TEXT: Record<PlanStatus, string> = { draft: 'a draft', submitted: 'submitted to the client', signed_off: 'signed off' };

export function venuePlanRoutes(app: FastifyInstance, db: Db) {
  async function requireVenue(programId: string, venueId: string, who: Principal) {
    const [venue] = await db.select().from(venues).where(and(eq(venues.id, venueId), eq(venues.programId, programId), isNull(venues.deletedAt)));
    const scope = await venueScope(db, who, programId);
    if (!venue || (scope && !scope.has(venue.id))) throw notFound('Venue not found');
    return venue;
  }

  // A row's quantity on each day. After client sign-off the days can still move,
  // but the quantity the row is charged on must stay what the client approved.
  app.put('/programs/:programId/venues/:venueId/plan/rows/:rowId/days', async (req) => {
    const { programId, venueId, rowId } = req.params as { programId: string; venueId: string; rowId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'quantities.edit')) throw forbidden();
    const venue = await requireVenue(programId, venueId, who);
    const body = rowDaysSchema.parse(req.body);
    const [before] = await readRows(
      db,
      programId,
      and(eq(quantityRows.id, rowId), sql`${quantityRows.lineId} in (select id from forecast_lines where venue_id = ${venue.id} and deleted_at is null)`),
    );
    if (!before) throw notFound('Row not found');
    // A row priced per unit is one quantity, however long the units stay, so it has no days to plan.
    if (before.shape === 'quantity') throw new HttpError(400, 'Only labor and rental rows are planned by day.');
    // What the client approved holds: with the plan's sign-off, or on a line approved on its own.
    const [line] = await readLines(db, programId, eq(forecastLines.id, before.lineId));
    const held = !!line && figureLocked(await lineState(db, line, venue)) !== null;
    const how = line && line.model === 'Rate card' && !venue.isShared ? 'start a new plan version' : 'start a revision of the line';
    const shape = before.shape;
    const daily = cleanDaily(body.daily);
    const next = engineCounts(daily);
    let chargeChecked = false;
    if (held && shape === 'labor' && before.billable) {
      // The client signed off the row's charge. With day-type prices, moving a day
      // can change it even when the crew-days stay the same.
      const timeline = timelineWindows((await readWindows(db, programId, venue.id)).get(venue.id) ?? []);
      const wasDaily = (before.daily as Daily | null) ?? assumedDaily({ shape: 'labor', count: Number(before.count), days: Number(before.days), windowId: before.windowId }, timeline);
      const [{ book }, dayRates] = await Promise.all([resolveProgramRates(db, programId, 'active'), readDayRates(db, programId)]);
      const item = book.items.get(before.code);
      if (item && item.clientRate > 0) {
        chargeChecked = true;
        // The standard shift prices at the day's own price; any other is named by its id.
        const shift = before.shiftId && before.shiftId !== (await rowShifts(db, programId)).standard.id ? before.shiftId : undefined;
        const charge = (crewDays: number, d: Daily | null) => {
          let total = 0;
          for (const [dayType, q] of splitByDayType(crewDays, d, dayRates)) total += q * priceFor(item.clientRate, item.clientDay, dayType, shift);
          return total;
        };
        const was = charge(Number(before.count) * Number(before.days), wasDaily);
        const now = charge(next.count * next.days, daily);
        if (Math.abs(was - now) > 0.005) {
          const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          throw conflict(`The client signed off ${money(was)} for this row; these days charge ${money(now)}. Keep the charge the same, or ${how} to change it.`);
        }
      }
    }
    if (held && shape === 'rental') {
      // Rental: the hire periods depend on how long each unit stays, so check the client charge in money.
      const { book } = await resolveProgramRates(db, programId, 'active');
      const rental = book.items.get(before.code)?.rental;
      if (rental && rental.client.periods.length) {
        chargeChecked = true;
        const charge = (units: number, days: number, d: Daily | null) => priceHires(rental.client, hiresOf({ units, days, ...(d ? { daily: d } : {}) })).total;
        const was = charge(Number(before.count), Number(before.days), before.daily as Daily | null);
        const now = charge(next.count, next.days, daily);
        if (Math.abs(was - now) > 0.005) {
          const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          throw conflict(`The client signed off ${money(was)} for this row; these days charge ${money(now)}. Keep the charge the same, or ${how} to change it.`);
        }
      }
    }
    if (held && !chargeChecked) {
      const was = chargedQuantity(shape, Number(before.count), Number(before.days), before);
      const now = chargedQuantity(shape, next.count, next.days, before);
      if (Math.abs(was - now) > 1e-6) {
        const what = shape === 'labor' ? 'crew-days' : 'unit-days charged';
        throw conflict(`The client signed off ${+was.toFixed(2)} ${what} for this row; these days make ${+now.toFixed(2)}. Keep the total the same, or ${how} to change it.`);
      }
    }
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(quantityRows)
        .set({ daily, count: String(next.count), days: String(next.days), version: sql`${quantityRows.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(quantityRows.id, rowId), eq(quantityRows.version, body.version)))
        .returning();
      if (!after) throw conflict('This row was changed by someone else. Reload and try again.');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'quantity_row', entityId: rowId, action: 'update', before: businessFields(rowRecord(before)), after: businessFields(after) });
      return { ...rowFields(await readRow(tx as Db, programId, rowId)), total: dailyTotal(daily) };
    });
  });

  app.get('/programs/:programId/venues/:venueId/plan', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const who = await principalFor(db, req, programId);
    const venue = await requireVenue(programId, venueId, who);
    const { set } = req.query as { set?: string };
    const { stored, pricedRow } = await priced(db, programId, set === 'preview' ? 'preview' : 'active');
    // Only rate-card lines have quantities: a Fixed line has an amount and an Expense line cost rows, so both stay off the venue plan.
    const lines = stored.lines.filter((l) => l.venueId === venue.id && l.model === 'Rate card').sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
    const lineById = new Map(lines.map((l) => [l.id, l]));
    const rows = stored.rows.filter((r) => lineById.has(r.lineId));
    const rowCount = new Map<string, number>();
    for (const r of rows) rowCount.set(r.lineId, (rowCount.get(r.lineId) ?? 0) + 1);
    const stateOf = (l: (typeof lines)[number]) => ({
      model: l.model, tier: l.tier, revision: l.revision, onPlan: !venue.isShared, ...(venue.isShared ? {} : { planStatus: venue.planStatus }),
      rows: rowCount.get(l.id) ?? 0, amount: null,
    });
    // While a line is revised, each row shows what the client approved for it.
    const approvedFor = new Map(stored.heldRows.filter((h) => lineById.has(h.lineId)).map((h) => [h.heldFrom, pricedRow.get(h.id)?.revenue ?? 0]));
    const canReady = can(who, 'lines.manage');
    const nameOf = async (id: string | null) => (id ? ((await db.select({ name: users.displayName }).from(users).where(eq(users.id, id)))[0]?.name ?? null) : null);
    const [statusBy, ownerName, installManagerName] = await Promise.all([nameOf(venue.planStatusBy), nameOf(venue.ownerId), nameOf(venue.installManagerId)]);
    const editable = can(who, 'quantities.edit');
    const view = await serializeVenue(db, venue);
    const timeline = timelineWindows(view.windows);
    return {
      venue: { ...view, planStatusByName: statusBy, ownerName, installManagerName },
      tiers: PLAN_TIERS,
      windows: timeline,
      canEditDetails: canEditVenueDetails(who, venue),
      // Windows are context, so they stay editable after sign-off; the plan says when they changed since.
      windowsChangedSinceSignOff: venue.planStatus === 'signed_off' && !!venue.windowsUpdatedAt && !!venue.planStatusAt && venue.windowsUpdatedAt > venue.planStatusAt,
      canEdit: editable && venue.planStatus !== 'signed_off',
      // The program-wide venue has no plan of its own: its lines are submitted and approved one by one.
      hasPlan: !venue.isShared,
      canMarkReady: canReady,
      // Days stay editable after sign-off; the totals the client approved hold.
      canEditDays: editable,
      canChangeStatus: can(who, NEXT_STEP_RIGHT[venue.planStatus as PlanStatus] ?? 'plan.submit'),
      lines: lines.map((l) => {
        const state = stateOf(l);
        return {
          id: l.id, code: l.code, description: l.description, workstream: l.workstream, category: lineCategory(l), version: l.version,
          tier: l.tier, revision: l.revision, rows: state.rows,
          // Rows on a line still at Allowance are not in the forecast, and hold the plan back from the client.
          notReady: l.tier === 'Allowance' && state.rows > 0,
          canMarkReady: canReady && lineStepProblem('ready', state) === null,
          locked: figureLocked(state) !== null,
        };
      }),
      rows: rows.map((r) => {
        const l = lineById.get(r.lineId)!;
        const fields = rowFields(r);
        // Labor and rental rows show by day: the days entered, or until then the old front-loaded spread, marked as assumed.
        const byDay = r.shape === 'quantity' ? null : ((r.daily as Daily | null) ?? assumedDaily({ shape: r.shape, count: Number(r.count), days: Number(r.days), windowId: r.windowId }, timeline));
        return {
          ...fields, lineId: l.id, lineCode: l.code, tier: l.tier, ...clientRow(pricedRow.get(r.id)),
          ...(l.revision ? { approvedRevenue: approvedFor.get(r.id) ?? null } : {}),
          ...(r.shape === 'quantity' ? {} : { byDay, spreadAssumed: !r.daily && !!byDay }),
        };
      }),
    };
  });

  for (const step of Object.keys(STEPS) as PlanStep[]) {
    const rule = STEPS[step];
    app.post(`/programs/:programId/venues/:venueId/plan/${step}`, async (req) => {
      const { programId, venueId } = req.params as { programId: string; venueId: string };
      const who = await principalFor(db, req, programId);
      if (!can(who, rule.right)) throw forbidden();
      const { version } = versionBody.parse(req.body);
      const venue = await requireVenue(programId, venueId, who);
      if (venue.isShared) throw conflict('The program-wide venue has no plan to send. Its lines are submitted and approved one by one, on each line.');
      if (venue.planStatus !== rule.from) throw conflict(`This plan is ${STATUS_TEXT[venue.planStatus as PlanStatus] ?? venue.planStatus}. Reload to see its current state.`);
      const target = rule.promote ? PLAN_TIERS[rule.promote] : null;
      // The plan's lines are the venue's rate-card lines.
      const planLines = and(eq(forecastLines.programId, programId), eq(forecastLines.venueId, venue.id), eq(forecastLines.model, 'Rate card'), isNull(forecastLines.deletedAt));
      if (step === 'submit') {
        // Quantities on a line still at Allowance are not in the forecast, so the plan would not be what the forecast shows.
        const notReady = await db
          .select({ code: forecastLines.code })
          .from(forecastLines)
          .where(and(planLines, eq(forecastLines.tier, 'Allowance'), sql`exists (select 1 from quantity_rows q where q.line_id = ${forecastLines.id} and q.deleted_at is null and q.held = false)`))
          .orderBy(forecastLines.code);
        if (notReady.length) {
          const codes = notReady.map((l) => l.code);
          const shown = codes.slice(0, 8).join(', ') + (codes.length > 8 ? ` and ${codes.length - 8} more` : '');
          throw conflict(`${codes.length === 1 ? `${shown} has quantities but its estimate is not marked ready` : `${shown} have quantities but their estimates are not marked ready`}. Mark ${codes.length === 1 ? 'it' : 'them'} ready, or remove the quantities, before the plan goes to the client.`);
        }
      }

      return db.transaction(async (tx) => {
        const t = tx as Db;
        const [after] = await tx
          .update(venues)
          .set({
            planStatus: rule.to,
            planVersion: step === 'reopen' ? sql`${venues.planVersion} + 1` : venues.planVersion,
            planStatusAt: new Date(),
            planStatusBy: who.userId,
            version: sql`${venues.version} + 1`,
            updatedAt: new Date(),
            updatedBy: who.userId,
          })
          .where(and(eq(venues.id, venue.id), eq(venues.version, version)))
          .returning();
        if (!after) throw conflict('This venue was changed by someone else. Reload and try again.');

        // Each line the step moves takes its new place; its rows are at the line's tier.
        const lines = await tx.select({ id: forecastLines.id, tier: forecastLines.tier, revision: forecastLines.revision }).from(forecastLines).where(planLines);
        const moves = lines.map((l) => ({ l, to: afterPlanStep(step, l) })).filter((m): m is { l: (typeof lines)[number]; to: Place } => m.to !== null);
        for (const to of [...new Map(moves.map((m) => [`${m.to.tier}|${m.to.revision}`, m.to])).values()]) {
          const ids = moves.filter((m) => m.to === to || (m.to.tier === to.tier && m.to.revision === to.revision)).map((m) => m.l.id);
          await tx
            .update(forecastLines)
            .set({ tier: to.tier, revision: to.revision, tierAt: new Date(), tierBy: who.userId, version: sql`${forecastLines.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
            .where(inArray(forecastLines.id, ids));
        }
        // A new plan version keeps what the client approved; sign-off replaces it with the revised rows.
        const revised = moves.filter((m) => m.l.revision === 'submitted').map((m) => m.l.id);
        const rowsKept = step === 'reopen' ? await holdRows(t, moves.map((m) => m.l.id), who.userId) : 0;
        const rowsReplaced = step === 'sign-off' ? await releaseHeldRows(t, revised, who.userId, 'Plan version signed off by the client') : 0;
        await audit(t, {
          programId, actorId: who.userId, entity: 'venue', entityId: venue.id, action: rule.action,
          before: { planStatus: venue.planStatus, planVersion: venue.planVersion },
          after: {
            planStatus: after.planStatus, planVersion: after.planVersion,
            ...(target ? { linesMovedTo: target, linesMoved: moves.length } : { linesInRevision: moves.length, approvedRowsKept: rowsKept }),
            ...(rowsReplaced ? { approvedRowsReplaced: rowsReplaced } : {}),
          },
        });
        return { planStatus: after.planStatus, planVersion: after.planVersion, version: after.version, linesMoved: moves.length, tier: target };
      });
    });
  }
}
