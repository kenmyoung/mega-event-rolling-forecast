// Assumption versions (ASM-01 to ASM-04) and the forecast with preview (RPT-10).
//
// Each assumption key has at most one Active and one Proposed version.
// A key that is no longer needed is retired: its Active version becomes
// Retired, so the forecast stops using it, and it can be reactivated later.
// Retiring is refused while a line, catalog item or team position uses it,
// because the forecast would silently read zero in its place.
// Proposals change nothing until adopted; preview recalculates the forecast
// with them (and with proposed client rates) so the effect is visible first.
// Assumptions hold revenue estimates and margins, so they need costs.view.

import { and, asc, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { assumptionCreateSchema, assumptionDetailsSchema, assumptionProposalSchema, assumptionRetireSchema, assumptionSelectionSchema, can, type Capability, type Principal } from '@rolling-forecast/domain';
import { calculateProgram, type ProgramInput, type ProgramResult } from '@rolling-forecast/engine';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { assumptions, auditEvents, catalogItems, clientRates, expenseRows, forecastLines, rateChanges, teamOneTimeRules, teamPositions, users } from '../db/schema.js';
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
    // ?include=retired adds retired keys (with active and proposed null), for the Assumptions page.
    const withRetired = (req.query as { include?: string }).include === 'retired';
    const rows = await db
      .select()
      .from(assumptions)
      .where(and(eq(assumptions.programId, programId), isNull(assumptions.deletedAt), inArray(assumptions.status, withRetired ? ['Active', 'Proposed', 'Retired'] : ['Active', 'Proposed'])))
      .orderBy(asc(assumptions.key));
    const keys = [...new Set(rows.map((r) => r.key))];
    const people = await db.select({ id: users.id, name: users.displayName }).from(users);
    const nameOf = new Map(people.map((u) => [u.id, u.name]));
    const named = (a: Row | undefined) => (a ? { ...version(a)!, updatedByName: a.updatedBy ? (nameOf.get(a.updatedBy) ?? '') : '' } : null);
    return keys.map((key) => {
      const active = rows.find((r) => r.key === key && r.status === 'Active');
      const proposed = rows.find((r) => r.key === key && r.status === 'Proposed');
      const row = { key, active: named(active), proposed: named(proposed), change: active && proposed ? Number(proposed.value) - Number(active.value) : null };
      if (!withRetired) return row;
      const retired = active || proposed ? undefined : rows.filter((r) => r.key === key && r.status === 'Retired').sort((a, b) => b.versionNo - a.versionNo)[0];
      return { ...row, retired: named(retired) };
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
      const [existing] = await tx.select({ status: assumptions.status }).from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.key, body.key), isNull(assumptions.deletedAt), inArray(assumptions.status, ['Active', 'Proposed', 'Retired']))).limit(1);
      if (existing?.status === 'Retired') throw conflict(`${body.key} is retired. Reactivate it from the Retired list instead.`);
      if (existing) throw conflict(`${body.key} already exists. Propose a new value instead.`);
      const [taken] = await tx.select({ id: assumptions.id }).from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.key, body.key))).limit(1);
      if (taken) throw conflict(`${body.key} was used before. Choose another key.`);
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

  /** Who and what read each key: lines, catalog items' fallback margins and team positions. */
  async function usage(programId: string) {
    const [lineRefs, itemRefs, positionRefs, ruleRefs, costRefs] = await Promise.all([
      db.select({ rev: forecastLines.revenueAssumptionKey, margin: forecastLines.marginAssumptionKey }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt))),
      db.select({ key: catalogItems.fallbackMarginKey }).from(catalogItems).where(and(eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt))),
      db.select({ benefits: teamPositions.benefitsAssumptionKey, bonus: teamPositions.bonusAssumptionKey }).from(teamPositions).where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt))),
      db.select({ key: teamOneTimeRules.assumptionKey }).from(teamOneTimeRules).where(and(eq(teamOneTimeRules.programId, programId), isNull(teamOneTimeRules.deletedAt))),
      db.select({ key: expenseRows.unitCostAssumptionKey }).from(expenseRows).where(and(eq(expenseRows.programId, programId), isNull(expenseRows.deletedAt))),
    ]);
    return (key: string) => ({
      revenueLines: lineRefs.filter((l) => l.rev === key).length,
      marginLines: lineRefs.filter((l) => l.margin === key).length,
      fallbackItems: itemRefs.filter((i) => i.key === key).length,
      teamPositions: positionRefs.filter((p) => p.benefits === key || p.bonus === key).length,
      teamOneTimeCosts: ruleRefs.filter((r) => r.key === key).length,
      expenseRows: costRefs.filter((r) => r.key === key).length,
    });
  }

  /**
   * Change confidence, owner or description of the live versions in place.
   * These are labels, not figures, so no proposal is needed; the change is
   * kept in the audit trail and shown with the key's history.
   */
  app.patch('/programs/:programId/assumptions/:key', async (req) => {
    const { programId, key } = req.params as { programId: string; key: string };
    const who = await allowed(req, programId, 'assumptions.adopt');
    const { note, ...fields } = assumptionDetailsSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const live = await t.select().from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.key, key), isNull(assumptions.deletedAt), inArray(assumptions.status, ['Active', 'Proposed'])));
      if (!live.length) throw conflict(`${key} has no active or proposed version to change`);
      const set = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<Pick<Row, 'description' | 'confidence' | 'owner'>>;
      const out = [];
      for (const r of live) {
        const changed = Object.entries(set).filter(([k, v]) => r[k as keyof typeof set] !== v);
        if (!changed.length) { out.push(r); continue; }
        const [u] = await t.update(assumptions).set({ ...set, version: sql`${assumptions.version} + 1`, updatedAt: new Date(), updatedBy: who.userId }).where(eq(assumptions.id, r.id)).returning();
        await audit(t, {
          programId, actorId: who.userId, entity: 'assumption', entityId: r.id, action: 'update',
          before: Object.fromEntries(changed.map(([k]) => [k, r[k as keyof typeof set]])),
          after: { kind: 'details', note, ...Object.fromEntries(changed) },
        });
        out.push(u!);
      }
      return out.map(version);
    });
  });

  /** Retire an Active assumption so the forecast stops using it. Refused while anything uses it or a proposal is open. */
  app.post('/programs/:programId/assumptions/:key/retire', async (req) => {
    const { programId, key } = req.params as { programId: string; key: string };
    const who = await allowed(req, programId, 'assumptions.adopt');
    const { note } = assumptionRetireSchema.parse(req.body);
    const used = (await usage(programId))(key);
    const uses = describeUse(used);
    if (uses) throw conflict(`${key} is still used by ${uses}. Point them at another assumption first.`);
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const live = await t.select().from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.key, key), isNull(assumptions.deletedAt), inArray(assumptions.status, ['Active', 'Proposed'])));
      if (live.some((r) => r.status === 'Proposed')) throw conflict(`${key} has an open proposal. Adopt or reject it before retiring.`);
      const active = live.find((r) => r.status === 'Active');
      if (!active) throw conflict(`${key} is not active`);
      const [change] = await t.insert(rateChanges).values({ programId, kind: 'assumption_retire', note, itemCount: 1, createdBy: who.userId }).returning();
      const [row] = await t.update(assumptions).set({ status: 'Retired', version: sql`${assumptions.version} + 1`, updatedAt: new Date(), updatedBy: who.userId }).where(eq(assumptions.id, active.id)).returning();
      await audit(t, { programId, actorId: who.userId, entity: 'assumption', entityId: active.id, action: 'update', before: { status: 'Active' }, after: { kind: 'retire', note, status: 'Retired', changeId: change!.id } });
      return version(row);
    });
  });

  /** Bring a retired assumption back as Active, with the value it had. */
  app.post('/programs/:programId/assumptions/:key/reactivate', async (req) => {
    const { programId, key } = req.params as { programId: string; key: string };
    const who = await allowed(req, programId, 'assumptions.adopt');
    const { note } = assumptionRetireSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const live = await t.select().from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.key, key), isNull(assumptions.deletedAt), inArray(assumptions.status, ['Active', 'Proposed', 'Retired']))).orderBy(desc(assumptions.versionNo));
      if (live.some((r) => r.status !== 'Retired')) throw conflict(`${key} is not retired`);
      const retired = live[0];
      if (!retired) throw conflict(`${key} is not retired`);
      const [change] = await t.insert(rateChanges).values({ programId, kind: 'assumption_reactivate', note, itemCount: 1, createdBy: who.userId }).returning();
      const [row] = await t.update(assumptions).set({ status: 'Active', version: sql`${assumptions.version} + 1`, updatedAt: new Date(), updatedBy: who.userId }).where(eq(assumptions.id, retired.id)).returning();
      await audit(t, { programId, actorId: who.userId, entity: 'assumption', entityId: retired.id, action: 'update', before: { status: 'Retired' }, after: { kind: 'reactivate', note, status: 'Active', changeId: change!.id } });
      return version(row);
    });
  });

  /** Changes made to a key without a new version: details edited, retired, reactivated. Newest first. */
  app.get('/programs/:programId/assumptions/:key/events', async (req) => {
    const { programId, key } = req.params as { programId: string; key: string };
    await allowed(req, programId, 'costs.view');
    const ids = (await db.select({ id: assumptions.id, versionNo: assumptions.versionNo }).from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.key, key))));
    if (!ids.length) return [];
    const versionOf = new Map(ids.map((r) => [r.id, r.versionNo]));
    const rows = await db
      .select({ id: auditEvents.id, at: auditEvents.at, entityId: auditEvents.entityId, before: auditEvents.before, after: auditEvents.after, by: users.displayName })
      .from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.actorId))
      .where(and(eq(auditEvents.programId, programId), eq(auditEvents.entity, 'assumption'), eq(auditEvents.action, 'update'), inArray(auditEvents.entityId, ids.map((r) => r.id))))
      .orderBy(desc(auditEvents.at), desc(auditEvents.id));
    return rows.map((r) => {
      const { kind, note, changeId, ...after } = (r.after ?? {}) as Record<string, unknown>;
      void changeId;
      return { id: r.id, at: r.at, by: r.by ?? '', versionNo: versionOf.get(r.entityId) ?? null, kind: kind as string, note: (note as string) ?? '', before: r.before ?? {}, after };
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
    const [input, open, usedBy] = await Promise.all([
      loadProgramInput(db, programId, 'preview'),
      db.select({ key: assumptions.key }).from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.status, 'Proposed'), isNull(assumptions.deletedAt))),
      usage(programId),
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

/** "2 lines as a revenue estimate, 1 team position" or '' when nothing uses the key. */
function describeUse(u: { revenueLines: number; marginLines: number; fallbackItems: number; teamPositions: number; teamOneTimeCosts: number; expenseRows: number }) {
  const n = (count: number, one: string, many: string) => (count ? `${count} ${count === 1 ? one : many}` : '');
  return [
    n(u.revenueLines, 'line as a revenue estimate', 'lines as a revenue estimate'),
    n(u.marginLines, 'line as a margin', 'lines as a margin'),
    n(u.fallbackItems, 'catalog item as a fallback margin', 'catalog items as a fallback margin'),
    n(u.teamPositions, 'team position', 'team positions'),
    n(u.teamOneTimeCosts, 'one-time team cost', 'one-time team costs'),
    n(u.expenseRows, 'expense cost row', 'expense cost rows'),
  ]
    .filter(Boolean)
    .join(', ');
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
