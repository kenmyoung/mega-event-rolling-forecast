// Venue plans (VEN-01 to VEN-04): one venue's quantities at client rates, and
// the draft → submitted → signed-off workflow that firms up their tier.
//
// Everyone sees this screen at client rates only. Cost and margin stay on the
// line screens, behind costs.view.

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { assumedDaily, can, canEditVenueDetails, chargedQuantity, cleanDaily, dailyTotal, engineCounts, hiredByDay, type Daily, type PlanStatus, type Principal, type Right, PLAN_TIERS, promoteTier, QUANTITY_TIERS, rowDaysSchema, timelineWindows, type VenueWindow } from '@rolling-forecast/domain';
import { audit, businessFields, type AuditAction } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { catalogItems, forecastLines, quantityRows, users, venues } from '../db/schema.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { hiresOf, priceFor, priceHires, splitByDayType } from '@rolling-forecast/engine';
import { resolveProgramRates } from '../rates/book.js';
import { readDayRates, rowShifts } from '../rates/day-rates.js';
import { clientRow, describeCodes, priced, rowFields, venueScope } from './lines.js';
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

  async function itemUnits(programId: string, codes: string[]) {
    if (!codes.length) return new Map<string, { unit: string; minHireDays: number; pricing: string }>();
    const items = await db
      .select({ code: catalogItems.code, unit: catalogItems.unit, minHireDays: catalogItems.minHireDays, pricing: catalogItems.pricing })
      .from(catalogItems)
      .where(and(eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt), inArray(catalogItems.code, codes)));
    return new Map(items.map((i) => [i.code, { unit: i.unit, minHireDays: i.minHireDays, pricing: i.pricing }]));
  }
  // Equipment priced per unit (not hired by the day) is charged on the most units on site at once.
  const perUnit = (item: { unit: string; pricing: string } | undefined) => !!item && !hiredByDay(item);

  // A row's quantity on each day. After client sign-off the days can still move,
  // but the quantity the row is charged on must stay what the client approved.
  app.put('/programs/:programId/venues/:venueId/plan/rows/:rowId/days', async (req) => {
    const { programId, venueId, rowId } = req.params as { programId: string; venueId: string; rowId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'quantities.edit')) throw forbidden();
    const venue = await requireVenue(programId, venueId, who);
    const body = rowDaysSchema.parse(req.body);
    const [found] = await db
      .select({ row: quantityRows })
      .from(quantityRows)
      .innerJoin(forecastLines, eq(forecastLines.id, quantityRows.lineId))
      .where(and(eq(quantityRows.id, rowId), eq(quantityRows.programId, programId), isNull(quantityRows.deletedAt), eq(forecastLines.venueId, venue.id), isNull(forecastLines.deletedAt)));
    if (!found) throw notFound('Row not found');
    const before = found.row;
    if (before.discipline !== 'labor' && before.discipline !== 'equipment') throw new HttpError(400, 'Only labor and equipment rows are planned by day.');
    const discipline = before.discipline;
    const item = discipline === 'equipment' ? (await itemUnits(programId, [before.code])).get(before.code) : undefined;
    const daily = cleanDaily(body.daily);
    const next = engineCounts(discipline, daily, perUnit(item));
    let chargeChecked = false;
    if (venue.planStatus === 'signed_off' && discipline === 'labor' && before.billable) {
      // The client signed off the row's charge. With day-type prices, moving a day
      // can change it even when the crew-days stay the same.
      const timeline = timelineWindows(venue.windows as VenueWindow[]);
      const wasDaily = (before.daily as Daily | null) ?? assumedDaily({ discipline: 'labor', count: Number(before.count), days: Number(before.days), phase: before.phase }, timeline);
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
    if (venue.planStatus === 'signed_off' && discipline === 'equipment' && item && hiredByDay(item)) {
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
      const was = chargedQuantity(discipline, Number(before.count), Number(before.days), item);
      const now = chargedQuantity(discipline, next.count, next.days, item);
      if (Math.abs(was - now) > 1e-6) {
        const what = discipline === 'labor' ? 'crew-days' : 'units charged';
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
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'quantity_row', entityId: rowId, action: 'update', before: businessFields(before), after: businessFields(after) });
      return { ...rowFields(after), total: dailyTotal(daily) };
    });
  });

  app.get('/programs/:programId/venues/:venueId/plan', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const who = await principalFor(db, req, programId);
    const venue = await requireVenue(programId, venueId, who);
    const { set } = req.query as { set?: string };
    const { stored, pricedRow } = await priced(db, programId, set === 'preview' ? 'preview' : 'active');
    // Expense lines are cost only and have no quantities, so they stay off the venue plan.
    const lines = stored.lines.filter((l) => l.venueId === venue.id && l.model !== 'Expense').sort((a, b) => a.code.localeCompare(b.code));
    const lineById = new Map(lines.map((l) => [l.id, l]));
    const rows = stored.rows.filter((r) => lineById.has(r.lineId));
    const described = await describeCodes(db, programId, [...new Set(rows.map((r) => r.code))]);
    const nameOf = async (id: string | null) => (id ? ((await db.select({ name: users.displayName }).from(users).where(eq(users.id, id)))[0]?.name ?? null) : null);
    const [statusBy, ownerName, installManagerName] = await Promise.all([nameOf(venue.planStatusBy), nameOf(venue.ownerId), nameOf(venue.installManagerId)]);
    const editable = can(who, 'quantities.edit');
    const windows = venue.windows as VenueWindow[];
    const timeline = timelineWindows(windows);
    const units = await itemUnits(programId, [...new Set(rows.filter((r) => r.discipline === 'equipment').map((r) => r.code))]);
    return {
      venue: { ...serializeVenue(venue), planStatusByName: statusBy, ownerName, installManagerName },
      tiers: PLAN_TIERS,
      windows: timeline,
      canEditDetails: canEditVenueDetails(who, venue),
      // Windows are context, so they stay editable after sign-off; the plan says when they changed since.
      windowsChangedSinceSignOff: venue.planStatus === 'signed_off' && !!venue.windowsUpdatedAt && !!venue.planStatusAt && venue.windowsUpdatedAt > venue.planStatusAt,
      canEdit: editable && venue.planStatus !== 'signed_off',
      // Days stay editable after sign-off; the totals the client approved hold.
      canEditDays: editable,
      canChangeStatus: can(who, NEXT_STEP_RIGHT[venue.planStatus as PlanStatus] ?? 'plan.submit'),
      lines: lines.map((l) => ({ id: l.id, code: l.code, workstream: l.workstream, category: l.category, subcategory: l.subcategory })),
      rows: rows.map((r) => {
        const l = lineById.get(r.lineId)!;
        const fields = rowFields(r);
        // Labor and equipment show by day: the days entered, or until then the old front-loaded spread, marked as assumed.
        const byDay = r.discipline === 'print' ? null : ((r.daily as Daily | null) ?? assumedDaily({ discipline: r.discipline, count: Number(r.count), days: Number(r.days), phase: r.phase }, timeline));
        return {
          ...fields, lineId: l.id, lineCode: l.code, description: described.get(r.code)?.description ?? '', unit: described.get(r.code)?.unit ?? '', ...clientRow(pricedRow.get(r.id)),
          ...(r.discipline === 'print' ? {} : { byDay, spreadAssumed: !r.daily && !!byDay, chargedOnPeak: r.discipline === 'equipment' && perUnit(units.get(r.code)) }),
        };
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
