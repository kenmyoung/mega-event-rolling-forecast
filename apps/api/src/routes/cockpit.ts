// The program cockpit (RPT-01 to RPT-05, RPT-09): headline KPIs, how firm
// revenue and cost are, the GP range, breakdowns by venue and workstream,
// monthly phasing and what needs attention. Costs are shown, so it needs
// costs.view; venue roles use their venue plans instead.

import { latestSnapshot } from '../forecast/snapshots.js';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { can } from '@rolling-forecast/domain';
import { calculateProgram, TEAM_VENUE, type LineResult } from '@rolling-forecast/engine';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { assumptions, clientRates, programs, referenceItems } from '../db/schema.js';
import { readCommitmentData } from '../forecast/commitments-data.js';
import { invoicedAboveRevenue, lineCheck } from '../forecast/order-records.js';
import { loadProgramInput } from '../forecast/input.js';
import { readForecastData } from '../forecast/lines-data.js';
import { forbidden } from '../http.js';

/** Revenue by tier, firmest first: the engine's five-tier split of each line's revenue. */
const FIRMNESS = [
  { key: 'actual', part: 'revActual' },
  { key: 'approved', part: 'revApproved' },
  { key: 'submitted', part: 'revSubmitted' },
  { key: 'estimate', part: 'revEstimate' },
  { key: 'allowance', part: 'revAllowance' },
] as const;

type FirmnessKey = (typeof FIRMNESS)[number]['key'];

/**
 * Revenue by firmness. While the program is still a pursuit nothing has been
 * awarded, so all of it counts as an allowance whatever tier its lines are at.
 */
export function firmness(lines: LineResult[], stage: string): Record<FirmnessKey, number> {
  const byKey = Object.fromEntries(FIRMNESS.map((f) => [f.key, lines.reduce((s, l) => s + (l[f.part] ?? 0), 0)])) as Record<FirmnessKey, number>;
  if (stage !== 'Pursuit') return byKey;
  const all = FIRMNESS.reduce((s, f) => s + byKey[f.key], 0);
  return { actual: 0, approved: 0, submitted: 0, estimate: 0, allowance: all };
}

function totals(lines: LineResult[], stage: string) {
  const revenueEac = lines.reduce((s, l) => s + l.revenueEac, 0);
  const costEac = lines.reduce((s, l) => s + l.costEac, 0);
  const grossProfit = revenueEac - costEac;
  return { revenueEac, costEac, grossProfit, gpPct: revenueEac ? grossProfit / revenueEac : 0, firmness: firmness(lines, stage), lines: lines.length };
}

export function cockpitRoutes(app: FastifyInstance, db: Db) {
  app.get('/programs/:programId/cockpit', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'costs.view')) throw forbidden();
    const set = (req.query as { set?: string }).set === 'preview' ? 'preview' : 'active';

    const [input, stored, committed, proposedAssumptions, proposedRates, programRow, clusters] = await Promise.all([
      loadProgramInput(db, programId, set),
      readForecastData(db, programId),
      readCommitmentData(db, programId),
      db.select({ n: sql<number>`count(*)::int` }).from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.status, 'Proposed'), isNull(assumptions.deletedAt))),
      db.select({ n: sql<number>`count(*)::int` }).from(clientRates).where(and(eq(clientRates.programId, programId), eq(clientRates.lifecycle, 'Proposed'), isNull(clientRates.deletedAt))),
      db.select({ stage: programs.stage }).from(programs).where(eq(programs.id, programId)),
      db.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'cluster'))),
    ]);
    const clusterName = new Map(clusters.map((c) => [c.id, c.value]));
    const stage = programRow[0]?.stage ?? 'Contracted';
    const r = calculateProgram(input);
    const byCode = new Map(r.lines.map((l) => [l.id, l]));

    const venues = stored.venues
      .filter((v) => !v.deletedAt)
      .map((v) => {
        const lines = stored.lines.filter((l) => l.venueId === v.id).map((l) => byCode.get(l.code)).filter((l): l is LineResult => !!l);
        return { id: v.id, code: v.code, name: v.name, cluster: v.clusterId ? (clusterName.get(v.clusterId) ?? '') : '', isShared: v.isShared, ...totals(lines, stage) };
      })
      .filter((v) => v.lines > 0)
      .sort((a, b) => Number(a.isShared) - Number(b.isShared) || b.revenueEac - a.revenueEac);
    // The team plan reports as its own row, after the venues.
    // Its workstreams are broken out beneath it, largest first.
    const venueRows: ((typeof venues)[number] & { workstreams?: ({ name: string } & ReturnType<typeof totals>)[] })[] = venues;
    if (r.team.lines.length) {
      const parts = [...new Set(r.team.lines.map((l) => l.workstream))]
        .map((name) => ({ name, ...totals(r.team.lines.filter((l) => l.workstream === name), stage) }))
        .sort((a, b) => b.revenueEac - a.revenueEac || a.name.localeCompare(b.name));
      venueRows.push({ id: 'team', code: '', name: TEAM_VENUE, cluster: '', isShared: true, ...totals(r.team.lines, stage), workstreams: parts });
    }

    const linesOf = (name: string) => [
      ...stored.lines.filter((l) => l.workstream === name).map((l) => byCode.get(l.code)).filter((l): l is LineResult => !!l),
      ...r.team.lines.filter((l) => l.workstream === name),
    ];
    const workstreams = [...new Set([...stored.lines.map((l) => l.workstream), ...r.team.lines.map((l) => l.workstream)])]
      .map((name) => ({ name, ...totals(linesOf(name), stage) }))
      .sort((a, b) => b.revenueEac - a.revenueEac);

    const prior = await latestSnapshot(db, programId);
    const overInvoiced = committed.pos.filter((p) => p.status !== 'Cancelled' && (committed.invoiced.get(p.id) ?? 0) > Number(p.amount)).length;
    // Lines the client has been invoiced more on than they are worth. The forecast counts the line's revenue, not the extra.
    const invoicedAbove = r.lines.filter(invoicedAboveRevenue);
    const flaggedLines = r.lines.filter((l) => lineCheck(l) !== 'OK').map((l) => ({ code: l.id, check: lineCheck(l) }));

    return {
      set,
      asOfDate: input.settings.asOfDate,
      currency: input.settings.currency,
      kpis: r.kpis,
      atCompletion: r.atCompletion,
      contingency: r.contingency,
      managementReservePct: input.settings.managementReservePct,
      stage,
      firmness: firmness(r.lines, stage),
      revenueLadder: r.revenueLadder,
      costLadder: r.costLadder,
      revenueGrid: r.revenueGrid,
      costGrid: r.costGrid,
      venues: venueRows,
      workstreams,
      phasing: r.phasing,
      bridge: r.bridge && prior ? { ...r.bridge, since: { id: prior.id, label: prior.label, takenAt: prior.takenAt } } : null,
      proposals: { assumptions: proposedAssumptions[0]!.n, clientRates: proposedRates[0]!.n },
      attention: {
        itemsOnFallback: r.health.fallbackItemsInUse.length,
        fallbackItems: r.health.fallbackItemsInUse,
        // Items in use that have several quotes and nobody assigned (costed at the dearest), and items whose assigned supplier has no quote.
        suppliersUnassigned: r.health.suppliersUnassigned,
        suppliersWithoutQuote: r.health.suppliersWithoutQuote,
        phasingPeriod: r.health.phasingPeriod,
        // Rate-card lines with quantities entered that are not in the forecast yet, and approved lines being revised.
        estimatesNotReady: r.health.estimatesNotReady,
        revisionsOpen: stored.lines.filter((l) => l.revision).length,
        linesFlagged: r.health.linesFlagged,
        rowsFlagged: r.health.rowsFlagged,
        unphasedEac: r.health.unphasedEac,
        teamWithoutPay: r.health.teamWithoutPay,
        teamEstimatedCost: r.health.teamEstimatedCost,
        teamSeatsLate: r.health.teamSeatsLate,
        teamOffPlan: r.health.teamOffPlan,
        oneTimeHighOverrides: r.health.oneTimeHighOverrides,
        oneTimeUnpaid: r.health.oneTimeUnpaid,
        expenseNoRows: r.health.expenseNoRows,
        expenseOverPlan: r.health.expenseOverPlan,
        overInvoicedPOs: overInvoiced,
        linesInvoicedAboveRevenue: invoicedAbove.length,
        venuesWithoutOwner: stored.venues.filter((v) => !v.deletedAt && !v.isShared && !v.ownerId).length,
        flaggedLines: flaggedLines.slice(0, 20),
      },
    };
  });
}
