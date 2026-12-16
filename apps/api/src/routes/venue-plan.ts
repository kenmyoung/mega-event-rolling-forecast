// Venue plans (VEN-01 to VEN-04): one venue's quantities at client rates, and
// the draft → submitted → signed-off workflow that firms up their tier.
//
// Everyone sees this screen at client rates only. Cost and margin stay on the
// line screens, behind costs.view.

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { assumedDaily, can, canEditVenueDetails, chargedQuantity, cleanDaily, dailyTotal, engineCounts, type Daily, type PlanStatus, type Principal, type Right, PLAN_TIERS, promoteTier, QUANTITY_TIERS, rowDaysSchema, timelineWindows } from '@rolling-forecast/domain';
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
import { lineCategory, readRow, readRows, rowRecord } from '../forecast/line-records.js';
import { serializeVenue } from './venues.js';

const versionBody = z.object({ version: z.number().int() });

// Submitting to the client and recording the client's approval are separate
// rights. Reopening starts a new version to submit, so it goes with submitting.
const STEPS: Record<'submit' | 'sign-off' | 'reopen', { from: PlanStatus; to: PlanStatus; promote: 'submitted' | 'signedOff' | null; action: AuditAction; right: Right }> = {
  submit: { from: 'draft', to: 'submitted', promote: 'submitted', action: 'plan_submit', right: 'plan.submit' },
  'sign-off': { from: 'submitted', to: 'signed_off', promote: 'signedOff', action: 'plan_sign_off', right: 'plan.approve' },
  reopen: { from: 'signed_off', to: 'draft', promote: null, action: 'plan_reopen', right: 'plan.submit' },
};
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
    const shape = before.shape;
    const daily = cleanDaily(body.daily);
    const next = engineCounts(daily);
    let chargeChecked = false;
    if (venue.planStatus === 'signed_off' && shape === 'labor' && before.billable) {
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
          throw conflict(`The client signed off ${money(was)} for this row; these days charge ${money(now)}. Keep the charge the same, or start a new plan version to change it.`);
        }
      }
    }
    if (venue.planStatus === 'signed_off' && shape === 'rental') {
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
          throw conflict(`The client signed off ${money(was)} for this row; these days charge ${money(now)}. Keep the charge the same, or start a new plan version to change it.`);
        }
      }
    }
    if (venue.planStatus === 'signed_off' && !chargeChecked) {
      const was = chargedQuantity(shape, Number(before.count), Number(before.days), before);
      const now = chargedQuantity(shape, next.count, next.days, before);
      if (Math.abs(was - now) > 1e-6) {
        const what = shape === 'labor' ? 'crew-days' : 'unit-days charged';
        throw conflict(`The client signed off ${+was.toFixed(2)} ${what} for this row; these days make ${+now.toFixed(2)}. Keep the total the same, or start a new plan version to change it.`);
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
    // Expense lines are cost only and have no quantities, so they stay off the venue plan.
    const lines = stored.lines.filter((l) => l.venueId === venue.id && l.model !== 'Expense').sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
    const lineById = new Map(lines.map((l) => [l.id, l]));
    const rows = stored.rows.filter((r) => lineById.has(r.lineId));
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
      // Days stay editable after sign-off; the totals the client approved hold.
      canEditDays: editable,
      canChangeStatus: can(who, NEXT_STEP_RIGHT[venue.planStatus as PlanStatus] ?? 'plan.submit'),
      lines: lines.map((l) => ({ id: l.id, code: l.code, description: l.description, workstream: l.workstream, category: lineCategory(l) })),
      rows: rows.map((r) => {
        const l = lineById.get(r.lineId)!;
        const fields = rowFields(r);
        // Labor and rental rows show by day: the days entered, or until then the old front-loaded spread, marked as assumed.
        const byDay = r.shape === 'quantity' ? null : ((r.daily as Daily | null) ?? assumedDaily({ shape: r.shape, count: Number(r.count), days: Number(r.days), windowId: r.windowId }, timeline));
        return { ...fields, lineId: l.id, lineCode: l.code, ...clientRow(pricedRow.get(r.id)), ...(r.shape === 'quantity' ? {} : { byDay, spreadAssumed: !r.daily && !!byDay }) };
      }),
    };
  });

  for (const [step, rule] of Object.entries(STEPS)) {
    app.post(`/programs/:programId/venues/:venueId/plan/${step}`, async (req) => {
      const { programId, venueId } = req.params as { programId: string; venueId: string };
      const who = await principalFor(db, req, programId);
      if (!can(who, rule.right)) throw forbidden();
      const { version } = versionBody.parse(req.body);
      const venue = await requireVenue(programId, venueId, who);
      if (venue.planStatus !== rule.from) throw conflict(`This plan is ${STATUS_TEXT[venue.planStatus as PlanStatus] ?? venue.planStatus}. Reload to see its current state.`);
      const target = rule.promote ? PLAN_TIERS[rule.promote] : null;

      return db.transaction(async (tx) => {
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

        let promoted = 0;
        if (target) {
          const rows = await tx
            .select({ id: quantityRows.id, tier: quantityRows.tier })
            .from(quantityRows)
            .where(and(eq(quantityRows.programId, programId), isNull(quantityRows.deletedAt), sql`${quantityRows.lineId} in (select id from forecast_lines where venue_id = ${venue.id} and deleted_at is null)`));
          for (const r of rows) {
            const tier = promoteTier(r.tier, target, QUANTITY_TIERS);
            if (tier === r.tier) continue;
            await tx.update(quantityRows).set({ tier, version: sql`${quantityRows.version} + 1`, updatedAt: new Date(), updatedBy: who.userId }).where(eq(quantityRows.id, r.id));
            promoted++;
          }
        }
        await audit(tx as Db, {
          programId, actorId: who.userId, entity: 'venue', entityId: venue.id, action: rule.action,
          before: { planStatus: venue.planStatus, planVersion: venue.planVersion },
          after: { planStatus: after.planStatus, planVersion: after.planVersion, ...(target ? { rowsMovedTo: target, rowsMoved: promoted } : {}) },
        });
        return { planStatus: after.planStatus, planVersion: after.planVersion, version: after.version, rowsMoved: promoted, tier: target };
      });
    });
  }
}
