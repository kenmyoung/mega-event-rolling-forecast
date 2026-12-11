// Venue plans (VEN-01 to VEN-04): one venue's quantities at client rates, and
// the draft → submitted → signed-off workflow that firms up their tier.
//
// Everyone sees this screen at client rates only. Cost and margin stay on the
// line screens, behind costs.view.

import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can, canEditVenueDetails, type PlanStatus, type Principal, promoteTier, resolvePlanTiers, timelineWindows, type VenueWindow } from '@rolling-forecast/domain';
import { audit, type AuditAction } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { programs, quantityRows, users, venues } from '../db/schema.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { clientRow, describeCodes, priced, rowFields, venueScope } from './lines.js';
import { serializeVenue } from './venues.js';

const versionBody = z.object({ version: z.number().int() });

const STEPS: Record<'submit' | 'sign-off' | 'reopen', { from: PlanStatus; to: PlanStatus; promote: 'submitted' | 'signedOff' | null; action: AuditAction }> = {
  submit: { from: 'draft', to: 'submitted', promote: 'submitted', action: 'plan_submit' },
  'sign-off': { from: 'submitted', to: 'signed_off', promote: 'signedOff', action: 'plan_sign_off' },
  reopen: { from: 'signed_off', to: 'draft', promote: null, action: 'plan_reopen' },
};

const STATUS_TEXT: Record<PlanStatus, string> = { draft: 'a draft', submitted: 'submitted to the client', signed_off: 'signed off' };

export function venuePlanRoutes(app: FastifyInstance, db: Db) {
  async function requireVenue(programId: string, venueId: string, who: Principal) {
    const [venue] = await db.select().from(venues).where(and(eq(venues.id, venueId), eq(venues.programId, programId), isNull(venues.deletedAt)));
    const scope = await venueScope(db, who, programId);
    if (!venue || (scope && !scope.has(venue.id))) throw notFound('Venue not found');
    return venue;
  }

  async function planTiers(programId: string) {
    const [p] = await db.select({ bands: programs.bands, venuePlanTiers: programs.venuePlanTiers }).from(programs).where(eq(programs.id, programId));
    const order = ((p?.bands as { quantity?: { tier: string }[] } | undefined)?.quantity ?? []).map((b) => b.tier);
    return { order, tiers: resolvePlanTiers(order, (p?.venuePlanTiers ?? {}) as { submitted?: string; signedOff?: string }) };
  }

  app.get('/programs/:programId/venues/:venueId/plan', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const who = await principalFor(db, req, programId);
    const venue = await requireVenue(programId, venueId, who);
    const { set } = req.query as { set?: string };
    const [{ stored, pricedRow }, { tiers }] = await Promise.all([priced(db, programId, set === 'preview' ? 'preview' : 'active'), planTiers(programId)]);
    // Expense lines are cost only and have no quantities, so they stay off the venue plan.
    const lines = stored.lines.filter((l) => l.venueId === venue.id && l.model !== 'Expense').sort((a, b) => a.code.localeCompare(b.code));
    const lineById = new Map(lines.map((l) => [l.id, l]));
    const rows = stored.rows.filter((r) => lineById.has(r.lineId));
    const described = await describeCodes(db, programId, [...new Set(rows.map((r) => r.code))]);
    const nameOf = async (id: string | null) => (id ? ((await db.select({ name: users.displayName }).from(users).where(eq(users.id, id)))[0]?.name ?? null) : null);
    const [statusBy, ownerName, installManagerName] = await Promise.all([nameOf(venue.planStatusBy), nameOf(venue.ownerId), nameOf(venue.installManagerId)]);
    const editable = can(who, 'quantities.edit');
    const windows = venue.windows as VenueWindow[];
    return {
      venue: { ...serializeVenue(venue), planStatusByName: statusBy, ownerName, installManagerName },
      tiers,
      windows: timelineWindows(windows),
      canEditDetails: canEditVenueDetails(who, venue),
      // Windows are context, so they stay editable after sign-off; the plan says when they changed since.
      windowsChangedSinceSignOff: venue.planStatus === 'signed_off' && !!venue.windowsUpdatedAt && !!venue.planStatusAt && venue.windowsUpdatedAt > venue.planStatusAt,
      canEdit: editable && venue.planStatus !== 'signed_off',
      canChangeStatus: editable && tiers !== null,
      lines: lines.map((l) => ({ id: l.id, code: l.code, workstream: l.workstream, category: l.category, subcategory: l.subcategory })),
      rows: rows.map((r) => {
        const l = lineById.get(r.lineId)!;
        return { ...rowFields(r), lineId: l.id, lineCode: l.code, description: described.get(r.code)?.description ?? '', unit: described.get(r.code)?.unit ?? '', ...clientRow(pricedRow.get(r.id)) };
      }),
    };
  });

  for (const [step, rule] of Object.entries(STEPS)) {
    app.post(`/programs/:programId/venues/:venueId/plan/${step}`, async (req) => {
      const { programId, venueId } = req.params as { programId: string; venueId: string };
      const who = await principalFor(db, req, programId);
      if (!can(who, 'quantities.edit')) throw forbidden();
      const { version } = versionBody.parse(req.body);
      const venue = await requireVenue(programId, venueId, who);
      if (venue.planStatus !== rule.from) throw conflict(`This plan is ${STATUS_TEXT[venue.planStatus as PlanStatus] ?? venue.planStatus}. Reload to see its current state.`);
      const { order, tiers } = await planTiers(programId);
      if (!tiers) throw new HttpError(400, 'This program has no quantity tiers set up for venue plans.');
      const target = rule.promote ? tiers[rule.promote] : null;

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
            const tier = promoteTier(r.tier, target, order);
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
