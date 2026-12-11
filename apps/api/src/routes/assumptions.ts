// Assumption versions (ASM-01 to ASM-04) and the forecast with preview (RPT-10).
//
// Each assumption key has at most one Active and one Proposed version.
// Proposals change nothing until adopted; preview recalculates the forecast
// with them (and with proposed client rates) so the effect is visible first.
// Assumptions hold revenue estimates and margins, so they need costs.view.

import { and, asc, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { assumptionCreateSchema, assumptionProposalSchema, assumptionSelectionSchema, can, type Capability, type Principal } from '@rolling-forecast/domain';
import { calculateProgram, type ProgramInput, type ProgramResult } from '@rolling-forecast/engine';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { assumptions, catalogItems, clientRates, forecastLines, rateChanges, users } from '../db/schema.js';
import { loadProgramInput } from '../forecast/input.js';
import { conflict, forbidden } from '../http.js';

type Row = typeof assumptions.$inferSelect;

const version = (a: Row | undefined) =>
  a
    ? {
        id: a.id, versionNo: a.versionNo, status: a.status, value: Number(a.value), driverType: a.driverType, description: a.description,
        unit: a.unit, confidence: a.confidence, owner: a.owner, updatedAt: a.updatedAt, updatedBy: a.updatedBy,
      }
    : null;

/** The headline figures compared in preview. */
function headline(r: ProgramResult) {
  return { kpis: r.kpis, atCompletion: r.atCompletion, contingency: r.contingency, revenueLadder: r.revenueLadder, costLadder: r.costLadder };
}

export function assumptionRoutes(app: FastifyInstance, db: Db) {
  async function allowed(req: Parameters<typeof principalFor>[1], programId: string, cap: Capability): Promise<Principal> {
    const who = await principalFor(db, req, programId);
    if (!can(who, 'costs.view') || !can(who, cap)) throw forbidden();
    return who;
  }

  /** One row per key: its Active version and any open proposal. */
  app.get('/programs/:programId/assumptions', async (req) => {
    const { programId } = req.params as { programId: string };
    await allowed(req, programId, 'costs.view');
    const rows = await db
      .select()
      .from(assumptions)
      .where(and(eq(assumptions.programId, programId), isNull(assumptions.deletedAt), inArray(assumptions.status, ['Active', 'Proposed'])))
      .orderBy(asc(assumptions.key));
    const keys = [...new Set(rows.map((r) => r.key))];
    const people = await db.select({ id: users.id, name: users.displayName }).from(users);
    const nameOf = new Map(people.map((u) => [u.id, u.name]));
    const named = (a: Row | undefined) => (a ? { ...version(a)!, updatedByName: a.updatedBy ? (nameOf.get(a.updatedBy) ?? '') : '' } : null);
    return keys.map((key) => {
      const active = rows.find((r) => r.key === key && r.status === 'Active');
      const proposed = rows.find((r) => r.key === key && r.status === 'Proposed');
      return { key, active: named(active), proposed: named(proposed), change: active && proposed ? Number(proposed.value) - Number(active.value) : null };
    });
  });

  app.get('/programs/:programId/assumptions/:key/history', async (req) => {
    const { programId, key } = req.params as { programId: string; key: string };
    await allowed(req, programId, 'costs.view');
    const rows = await db
      .select()
      .from(assumptions)
      .where(and(eq(assumptions.programId, programId), eq(assumptions.key, key)))
      .orderBy(desc(assumptions.versionNo));
    return rows.map((r) => ({ ...version(r), discarded: r.deletedAt !== null, discardReason: r.deleteReason, createdAt: r.createdAt, createdBy: r.createdBy }));
  });

  /**
   * A brand-new key. Someone who may adopt creates it Active at once; someone
   * who may only propose creates it as a proposal that waits for adoption.
   * Changing an existing key goes through a proposal.
   */
  app.post('/programs/:programId/assumptions', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await allowed(req, programId, 'assumptions.propose');
    const status = can(who, 'assumptions.adopt') ? 'Active' : 'Proposed';
    const body = assumptionCreateSchema.parse(req.body);
    const created = await db.transaction(async (tx) => {
      const [existing] = await tx.select({ id: assumptions.id }).from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.key, body.key))).limit(1);
      if (existing) throw conflict(`${body.key} already exists. Propose a new value instead.`);
      const [row] = await tx
        .insert(assumptions)
        .values({ ...body, value: String(body.value), programId, versionNo: 1, status, createdBy: who.userId, updatedBy: who.userId })
        .returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'assumption', entityId: row!.id, action: 'create', after: businessFields(row!) });
      return row!;
    });
    reply.status(201);
    return version(created);
  });

  app.post('/programs/:programId/assumptions/proposals', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await allowed(req, programId, 'assumptions.propose');
    const { note, items } = assumptionProposalSchema.parse(req.body);
    const keys = items.map((i) => i.key);
    const result = await db.transaction(async (tx) => {
      const t = tx as Db;
      const live = await t.select().from(assumptions).where(and(eq(assumptions.programId, programId), inArray(assumptions.key, keys), isNull(assumptions.deletedAt)));
      const active = new Map(live.filter((r) => r.status === 'Active').map((r) => [r.key, r]));
      // A new key not yet adopted has only a proposal; a fresh proposal replaces it.
      const base = new Map(live.filter((r) => r.status === 'Proposed').map((r) => [r.key, r]));
      for (const [k, r] of active) base.set(k, r);
      const missing = keys.filter((k) => !base.has(k));
      if (missing.length) throw conflict(`No such assumption: ${missing.join(', ')}`);
      const tops = await t
        .select({ key: assumptions.key, top: max(assumptions.versionNo) })
        .from(assumptions)
        .where(and(eq(assumptions.programId, programId), inArray(assumptions.key, keys)))
        .groupBy(assumptions.key);
      const top = new Map(tops.map((r) => [r.key, r.top ?? 0]));
      const replaced = await t
        .update(assumptions)
        .set({ status: 'Superseded', version: sql`${assumptions.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(assumptions.programId, programId), inArray(assumptions.key, keys), eq(assumptions.status, 'Proposed'), isNull(assumptions.deletedAt)))
        .returning();
      const [change] = await t.insert(rateChanges).values({ programId, kind: 'assumption_propose', note, itemCount: items.length, createdBy: who.userId }).returning();
      const created = await t
        .insert(assumptions)
        .values(
          items.map((i) => {
            const from = base.get(i.key)!;
            return {
              programId, key: i.key, versionNo: top.get(i.key)! + 1, status: 'Proposed', value: String(i.value),
              driverType: i.driverType ?? from.driverType, description: i.description ?? from.description, unit: i.unit ?? from.unit,
              confidence: i.confidence ?? from.confidence, owner: i.owner ?? from.owner, createdBy: who.userId, updatedBy: who.userId,
            };
          }),
        )
        .returning();
      await audit(t, {
        programId, actorId: who.userId, entity: 'assumption_change', entityId: change!.id, action: 'create',
        before: { proposals: replaced.map((r) => ({ key: r.key, version: r.versionNo, value: Number(r.value) })) },
        after: { kind: 'propose', note, proposals: created.map((r) => ({ key: r.key, version: r.versionNo, value: Number(r.value), from: active.has(r.key) ? Number(active.get(r.key)!.value) : null })) },
      });
      return { changeId: change!.id, proposed: created.length, replaced: replaced.length };
    });
    reply.status(201);
    return result;
  });

  /** Adopt proposals: each becomes Active and the previous Active is superseded, as one recorded change. */
  app.post('/programs/:programId/assumptions/adopt', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await allowed(req, programId, 'assumptions.adopt');
    const { note, keys } = assumptionSelectionSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const open = await openProposals(t, programId, keys);
      const openKeys = open.map((r) => r.key);
      const [change] = await t.insert(rateChanges).values({ programId, kind: 'assumption_adopt', note, itemCount: open.length, createdBy: who.userId }).returning();
      const superseded = await t
        .update(assumptions)
        .set({ status: 'Superseded', version: sql`${assumptions.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(assumptions.programId, programId), inArray(assumptions.key, openKeys), eq(assumptions.status, 'Active'), isNull(assumptions.deletedAt)))
        .returning();
      const adopted = await t
        .update(assumptions)
        .set({ status: 'Active', version: sql`${assumptions.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(inArray(assumptions.id, open.map((r) => r.id)))
        .returning();
      await audit(t, {
        programId, actorId: who.userId, entity: 'assumption_change', entityId: change!.id, action: 'create',
        before: { active: superseded.map((r) => ({ key: r.key, version: r.versionNo, value: Number(r.value) })) },
        after: { kind: 'adopt', note, active: adopted.map((r) => ({ key: r.key, version: r.versionNo, value: Number(r.value) })) },
      });
      return { changeId: change!.id, adopted: adopted.length };
    });
  });

  /** Withdraw proposals without adopting them. They stay in the history, marked discarded. */
  app.post('/programs/:programId/assumptions/discard', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await allowed(req, programId, 'assumptions.adopt');
    const { note, keys } = assumptionSelectionSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const open = await openProposals(t, programId, keys);
      const [change] = await t.insert(rateChanges).values({ programId, kind: 'assumption_discard', note, itemCount: open.length, createdBy: who.userId }).returning();
      await t
        .update(assumptions)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: note || 'Proposal discarded', version: sql`${assumptions.version} + 1` })
        .where(inArray(assumptions.id, open.map((r) => r.id)));
      await audit(t, {
        programId, actorId: who.userId, entity: 'assumption_change', entityId: change!.id, action: 'delete',
        before: { proposals: open.map((r) => ({ key: r.key, version: r.versionNo, value: Number(r.value) })) },
        after: { kind: 'discard', note },
      });
      return { changeId: change!.id, discarded: open.length };
    });
  });

  /**
   * What adopting proposals would do. With ?keys=a,b only those assumption
   * proposals are applied (proposed client rates are left out), so a person
   * can tick changes and see their combined effect. Also gives each open
   * proposal's effect on its own, and what uses each key.
   */
  app.get('/programs/:programId/assumptions/impact', async (req) => {
    const { programId } = req.params as { programId: string };
    await allowed(req, programId, 'costs.view');
    const raw = (req.query as { keys?: string }).keys;
    const [input, open, lineRefs, itemRefs] = await Promise.all([
      loadProgramInput(db, programId, 'preview'),
      db.select({ key: assumptions.key }).from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.status, 'Proposed'), isNull(assumptions.deletedAt))),
      db.select({ rev: forecastLines.revenueAssumptionKey, margin: forecastLines.marginAssumptionKey }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt))),
      db.select({ key: catalogItems.fallbackMarginKey }).from(catalogItems).where(and(eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt))),
    ]);
    const openKeys = open.map((o) => o.key);
    const selected = raw === undefined ? openKeys : raw.split(',').map((k) => k.trim()).filter((k) => openKeys.includes(k));
    // Active figures, and a preview with only the chosen assumption proposals.
    const withOnly = (keys: string[]): ProgramInput => ({
      ...input,
      settings: { ...input.settings, assumptionSet: 'preview' },
      assumptions: input.assumptions.filter((a) => a.status !== 'Proposed' || keys.includes(a.id)),
      clientRates: input.clientRates.filter((r) => r.lifecycle !== 'Proposed'),
    });
    const figures = (r: ProgramResult) => ({ revenueEac: r.kpis.revenueEac, grossProfit: r.kpis.grossProfit, gpPct: r.kpis.gpPct, downsideGrossProfit: r.atCompletion.downside.grossProfit, downsideGpPct: r.kpis.downsideGpPct });
    const delta = (a: ReturnType<typeof figures>, b: ReturnType<typeof figures>) =>
      Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v - a[k as keyof typeof a]])) as ReturnType<typeof figures>;
    const active = figures(calculateProgram(withOnly([])));
    const preview = figures(calculateProgram(withOnly(selected)));
    const perKey = Object.fromEntries(openKeys.map((k) => [k, delta(active, figures(calculateProgram(withOnly([k]))))]));
    const usedBy = (key: string) => ({
      revenueLines: lineRefs.filter((l) => l.rev === key).length,
      marginLines: lineRefs.filter((l) => l.margin === key).length,
      fallbackItems: itemRefs.filter((i) => i.key === key).length,
    });
    const allKeys = [...new Set(input.assumptions.map((a) => a.id))];
    return { selected, active, preview, delta: delta(active, preview), perKey, usedBy: Object.fromEntries(allKeys.map((k) => [k, usedBy(k)])) };
  });

  // ------------------------------------------------------------ forecast

  /** The forecast's headline figures, with Active inputs or with proposals (?set=preview). */
  app.get('/programs/:programId/forecast', async (req) => {
    const { programId } = req.params as { programId: string };
    await allowed(req, programId, 'costs.view');
    const { set } = req.query as { set?: string };
    const result = calculateProgram(await loadProgramInput(db, programId, set === 'preview' ? 'preview' : 'active'));
    return { set: set === 'preview' ? 'preview' : 'active', ...headline(result) };
  });

  /** Preview: Active vs Active + Proposed side by side, with what is proposed and the change in each KPI. */
  app.get('/programs/:programId/forecast/preview', async (req) => {
    const { programId } = req.params as { programId: string };
    await allowed(req, programId, 'costs.view');
    const [activeInput, previewInput] = await Promise.all([loadProgramInput(db, programId, 'active'), loadProgramInput(db, programId, 'preview')]);
    const active = calculateProgram(activeInput);
    const preview = calculateProgram(previewInput);
    const kpiDelta = Object.fromEntries(Object.entries(preview.kpis).map(([k, v]) => [k, v - (active.kpis as Record<string, number>)[k]!]));
    const [proposedAssumptions, proposedRates] = await Promise.all([
      db.select({ n: sql<number>`count(*)::int` }).from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.status, 'Proposed'), isNull(assumptions.deletedAt))),
      db.select({ n: sql<number>`count(*)::int` }).from(clientRates).where(and(eq(clientRates.programId, programId), eq(clientRates.lifecycle, 'Proposed'), isNull(clientRates.deletedAt))),
    ]);
    return {
      proposals: { assumptions: proposedAssumptions[0]!.n, clientRates: proposedRates[0]!.n },
      active: headline(active),
      preview: headline(preview),
      kpiDelta,
    };
  });
}

async function openProposals(t: Db, programId: string, keys: string[] | undefined) {
  const open = await t
    .select()
    .from(assumptions)
    .where(and(eq(assumptions.programId, programId), eq(assumptions.status, 'Proposed'), isNull(assumptions.deletedAt), keys ? inArray(assumptions.key, keys) : undefined));
  if (!open.length) throw conflict('There are no open proposals for these assumptions');
  if (keys && open.length !== new Set(keys).size) throw conflict('Some of these assumptions have no open proposal. Reload and try again.');
  return open;
}
