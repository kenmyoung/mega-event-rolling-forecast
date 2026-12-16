// Assumptions and their versions (ASM-01 to ASM-04), and the forecast with preview (RPT-10).
//
// An assumption is one record with a key the app gives it (A-001, A-002 and
// so on), a description, a purpose, an owner and the versions of its value.
// It has at most one Active and one Proposed version. A value changes by a
// proposal that is then adopted; proposals change nothing until adopted, and
// preview recalculates the forecast with them (and with proposed client
// rates) so the effect is visible first.
// An assumption is never deleted. One that is no longer needed is retired:
// the forecast stops reading it, and it can be restored with its value.
// Retiring is refused while anything uses it, because the forecast would
// silently read zero in its place.
// Assumptions hold revenue estimates and margins, so they need costs.view.

import { and, asc, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  assumptionBulkSchema, assumptionCreateSchema, assumptionDetailsSchema, assumptionMisuses, assumptionProposalSchema, assumptionRetireSchema, assumptionSelectionSchema,
  assumptionUseTotal, can, describeAssumptionUse, valueProblem, valueTypeFor,
  type AssumptionPurpose, type Capability, type Principal, type ValueType,
} from '@rolling-forecast/domain';
import { calculateProgram, type ProgramInput, type ProgramResult } from '@rolling-forecast/engine';
import { assumptionUsage, checkPerUnit, createAssumptions, teamMemberIds, type AssumptionDef, type NewAssumption } from '../assumptions.js';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { assumptionDefs, assumptions, auditEvents, clientRates, programs, rateChanges, referenceItems, users } from '../db/schema.js';
import { loadProgramInput } from '../forecast/input.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';

type Row = typeof assumptions.$inferSelect;
const badRequest = (msg: string) => new HttpError(400, msg);

const version = (a: Row | undefined) =>
  a ? { id: a.id, versionNo: a.versionNo, status: a.status, value: Number(a.value), note: a.note, updatedAt: a.updatedAt, updatedBy: a.updatedBy } : null;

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

  /** The live assumption with this key, or a 404. */
  async function defOf(t: Db, programId: string, key: string): Promise<AssumptionDef> {
    const [d] = await t.select().from(assumptionDefs).where(and(eq(assumptionDefs.programId, programId), eq(assumptionDefs.key, key), isNull(assumptionDefs.deletedAt)));
    if (!d) throw notFound(`No assumption ${key}`);
    return d;
  }

  /**
   * One row per assumption: what it is, its Active version and any open
   * proposal, and what uses it. `unit` is how its value reads: "%" for a
   * percentage, the program's currency for money, nothing for a number.
   */
  app.get('/programs/:programId/assumptions', async (req) => {
    const { programId } = req.params as { programId: string };
    await allowed(req, programId, 'costs.view');
    // ?include=retired adds retired assumptions (with active and proposed null), for the Assumptions page.
    const withRetired = (req.query as { include?: string }).include === 'retired';
    const [defs, rows, people, team, units, program, usedBy] = await Promise.all([
      db.select().from(assumptionDefs).where(and(eq(assumptionDefs.programId, programId), isNull(assumptionDefs.deletedAt))).orderBy(asc(assumptionDefs.key)),
      db.select().from(assumptions).where(and(eq(assumptions.programId, programId), isNull(assumptions.deletedAt), inArray(assumptions.status, withRetired ? ['Active', 'Proposed', 'Retired'] : ['Active', 'Proposed']))),
      db.select({ id: users.id, name: users.displayName }).from(users),
      teamMemberIds(db, programId),
      db.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'unit'))),
      db.select({ currency: programs.currency }).from(programs).where(eq(programs.id, programId)),
      assumptionUsage(db, programId),
    ]);
    const nameOf = new Map(people.map((u) => [u.id, u.name]));
    const unitOf = new Map(units.map((u) => [u.id, u.value]));
    const currency = program[0]?.currency ?? '';
    const named = (a: Row | undefined) => (a ? { ...version(a)!, updatedByName: a.updatedBy ? (nameOf.get(a.updatedBy) ?? '') : '' } : null);
    const out = [];
    for (const d of defs) {
      const mine = rows.filter((r) => r.defId === d.id);
      const active = mine.find((r) => r.status === 'Active');
      const proposed = mine.find((r) => r.status === 'Proposed');
      const retired = active || proposed ? undefined : mine.filter((r) => r.status === 'Retired').sort((a, b) => b.versionNo - a.versionNo)[0];
      if (!active && !proposed && !retired) continue;
      const uses = usedBy(d.key);
      out.push({
        id: d.id, key: d.key, description: d.description, purpose: d.purpose, valueType: d.valueType,
        unit: d.valueType === 'Percentage' ? '%' : d.valueType === 'Money' ? currency : '',
        per: d.perUnitId ? { id: d.perUnitId, name: unitOf.get(d.perUnitId) ?? '' } : null,
        owner: d.ownerId ? { id: d.ownerId, name: nameOf.get(d.ownerId) ?? '', onTeam: team.has(d.ownerId) } : null,
        active: named(active), proposed: named(proposed), change: active && proposed ? Number(proposed.value) - Number(active.value) : null,
        ...(withRetired ? { retired: named(retired) } : {}),
        uses,
        // Only data from before purposes can be used for something its purpose does not cover.
        misused: describeAssumptionUse(uses, assumptionMisuses(d.purpose as AssumptionPurpose, uses)),
      });
    }
    return out;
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

  /** Reads new assumptions for the database: value type from the purpose, a unit and an owner the program has. */
  async function prepared(programId: string, who: Principal, items: { description: string; purpose: AssumptionPurpose; valueType?: ValueType; perUnitId?: string | null; value: number }[], ownerId?: string): Promise<NewAssumption[]> {
    if (ownerId && ownerId !== who.userId && !(await teamMemberIds(db, programId)).has(ownerId)) throw badRequest('The owner must be on the program team');
    for (const id of new Set(items.map((i) => i.perUnitId).filter(Boolean))) await checkPerUnit(db, programId, id);
    return items.map((i) => ({ description: i.description, purpose: i.purpose, valueType: valueTypeFor(i.purpose, i.valueType)!, perUnitId: i.perUnitId ?? null, ownerId: ownerId ?? who.userId, value: i.value }));
  }

  async function add(programId: string, who: Principal, items: NewAssumption[], note: string) {
    // Someone who may adopt adds an assumption Active at once; someone who may only propose adds a proposal that waits.
    const status = can(who, 'assumptions.adopt') ? 'Active' : 'Proposed';
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const made = await createAssumptions(t, programId, who.userId, items, status, note);
      for (const m of made) {
        await audit(t, { programId, actorId: who.userId, entity: 'assumption', entityId: m.def.id, action: 'create', after: { ...businessFields(m.def), status, value: Number(m.version.value), note } });
      }
      return made.map((m) => ({ key: m.def.key, description: m.def.description, purpose: m.def.purpose, valueType: m.def.valueType, ...version(m.version)! }));
    });
  }

  /** A new assumption. The app gives it the next key. Changing its value later goes through a proposal. */
  app.post('/programs/:programId/assumptions', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await allowed(req, programId, 'assumptions.propose');
    const { note, ownerId, ...item } = assumptionCreateSchema.parse(req.body);
    const [created] = await add(programId, who, await prepared(programId, who, [item], ownerId), note);
    reply.status(201);
    return created;
  });

  /** Several new assumptions at once, all or none. The person adding them owns them. */
  app.post('/programs/:programId/assumptions/bulk', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await allowed(req, programId, 'assumptions.propose');
    const { note, items } = assumptionBulkSchema.parse(req.body);
    const created = await add(programId, who, await prepared(programId, who, items), note);
    reply.status(201);
    return { created };
  });

  app.post('/programs/:programId/assumptions/proposals', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await allowed(req, programId, 'assumptions.propose');
    const { note, items } = assumptionProposalSchema.parse(req.body);
    const keys = items.map((i) => i.key);
    const result = await db.transaction(async (tx) => {
      const t = tx as Db;
      const [defs, live] = await Promise.all([
        t.select().from(assumptionDefs).where(and(eq(assumptionDefs.programId, programId), inArray(assumptionDefs.key, keys), isNull(assumptionDefs.deletedAt))),
        t.select().from(assumptions).where(and(eq(assumptions.programId, programId), inArray(assumptions.key, keys), isNull(assumptions.deletedAt))),
      ]);
      const def = new Map(defs.map((d) => [d.key, d]));
      const active = new Map(live.filter((r) => r.status === 'Active').map((r) => [r.key, r]));
      // A new assumption not yet adopted has only a proposal; a fresh proposal replaces it.
      const open = new Set(live.filter((r) => r.status === 'Proposed').map((r) => r.key));
      const missing = keys.filter((k) => !def.has(k) || (!active.has(k) && !open.has(k)));
      if (missing.length) throw conflict(`No such assumption: ${missing.join(', ')}`);
      for (const i of items) {
        const problem = valueProblem(def.get(i.key)!.purpose as AssumptionPurpose, i.value);
        if (problem) throw badRequest(`${i.key}: ${problem}`);
      }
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
        .values(items.map((i) => ({ programId, defId: def.get(i.key)!.id, key: i.key, versionNo: top.get(i.key)! + 1, status: 'Proposed', value: String(i.value), note, createdBy: who.userId, updatedBy: who.userId })))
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
   * Change what does not go through a proposal. Description and owner are
   * labels, so they change at once. Purpose and value type say what the
   * records pointing at the assumption mean, so they change only while
   * nothing uses it. Every change is kept in the audit trail and shown with
   * the assumption's history.
   */
  app.patch('/programs/:programId/assumptions/:key', async (req) => {
    const { programId, key } = req.params as { programId: string; key: string };
    const who = await allowed(req, programId, 'assumptions.adopt');
    const { note, ...fields } = assumptionDetailsSchema.parse(req.body);
    const uses = (await assumptionUsage(db, programId))(key);
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const d = await defOf(t, programId, key);
      const purpose = (fields.purpose ?? d.purpose) as AssumptionPurpose;
      // Changing the purpose takes its value type; Other keeps the one it had unless another is chosen.
      const valueType = valueTypeFor(purpose, fields.valueType ?? (d.valueType as ValueType))!;
      if (purpose !== d.purpose || valueType !== d.valueType) {
        if (assumptionUseTotal(uses)) throw conflict(`${key} is used by ${describeAssumptionUse(uses)}. Its purpose and value type can change only while nothing uses it.`);
        const live = await t.select({ value: assumptions.value }).from(assumptions).where(and(eq(assumptions.defId, d.id), isNull(assumptions.deletedAt), inArray(assumptions.status, ['Active', 'Proposed', 'Retired'])));
        for (const v of live) {
          const problem = valueProblem(purpose, Number(v.value));
          if (problem) throw conflict(`${key} has a value this purpose can't take. ${problem}.`);
        }
      }
      const perUnitId = valueType === 'Percentage' ? null : fields.perUnitId === undefined ? d.perUnitId : fields.perUnitId;
      if (fields.perUnitId && valueType === 'Percentage') throw badRequest('A percentage is not per unit');
      if (perUnitId && perUnitId !== d.perUnitId) await checkPerUnit(t, programId, perUnitId);
      const ownerId = fields.ownerId ?? d.ownerId;
      if (ownerId && ownerId !== d.ownerId && !(await teamMemberIds(t, programId)).has(ownerId)) throw badRequest('The owner must be on the program team');
      const next = { description: fields.description ?? d.description, purpose, valueType, perUnitId, ownerId };
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== d[k]);
      if (!changed.length) return businessFields(d);
      const [u] = await t.update(assumptionDefs).set({ ...next, version: sql`${assumptionDefs.version} + 1`, updatedAt: new Date(), updatedBy: who.userId }).where(eq(assumptionDefs.id, d.id)).returning();
      const people = changed.includes('ownerId') ? await t.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, [d.ownerId, ownerId].filter((x): x is string => !!x))) : [];
      const units = changed.includes('perUnitId') ? await t.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(inArray(referenceItems.id, [d.perUnitId, perUnitId].filter((x): x is string => !!x))) : [];
      // The trail reads in words: a person's name and a unit's name, not their ids.
      const shown = (k: keyof typeof next, v: unknown) =>
        k === 'ownerId' ? ['owner', people.find((p) => p.id === v)?.name ?? ''] : k === 'perUnitId' ? ['per', units.find((x) => x.id === v)?.value ?? ''] : [k, v];
      await audit(t, {
        programId, actorId: who.userId, entity: 'assumption', entityId: d.id, action: 'update',
        before: Object.fromEntries(changed.map((k) => shown(k, d[k]))),
        after: { kind: 'details', note, ...Object.fromEntries(changed.map((k) => shown(k, next[k]))) },
      });
      return businessFields(u!);
    });
  });

  /** Retire an Active assumption so the forecast stops using it. Refused while anything uses it or a proposal is open. */
  app.post('/programs/:programId/assumptions/:key/retire', async (req) => {
    const { programId, key } = req.params as { programId: string; key: string };
    const who = await allowed(req, programId, 'assumptions.adopt');
    const { note } = assumptionRetireSchema.parse(req.body);
    const uses = describeAssumptionUse((await assumptionUsage(db, programId))(key));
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
    const [defs, versions] = await Promise.all([
      db.select({ id: assumptionDefs.id }).from(assumptionDefs).where(and(eq(assumptionDefs.programId, programId), eq(assumptionDefs.key, key))),
      db.select({ id: assumptions.id, versionNo: assumptions.versionNo }).from(assumptions).where(and(eq(assumptions.programId, programId), eq(assumptions.key, key))),
    ]);
    // Details are changed on the assumption itself; retiring and restoring on a version.
    const ids: { id: string; versionNo?: number }[] = [...defs, ...versions];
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
      assumptionUsage(db, programId),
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

async function openProposals(t: Db, programId: string, keys: string[] | undefined) {
  const open = await t
    .select()
    .from(assumptions)
    .where(and(eq(assumptions.programId, programId), eq(assumptions.status, 'Proposed'), isNull(assumptions.deletedAt), keys ? inArray(assumptions.key, keys) : undefined));
  if (!open.length) throw conflict('There are no open proposals for these assumptions');
  if (keys && open.length !== new Set(keys).size) throw conflict('Some of these assumptions have no open proposal. Reload and try again.');
  return open;
}
