// Snapshots and comparison (SNP-01, SNP-02, RPT-06). Snapshots carry costs,
// so every route needs costs.view; taking one needs snapshots.take.

import { desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can } from '@rolling-forecast/domain';
import { compareForecasts, gpBridge } from '@rolling-forecast/engine';
import { audit } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { snapshots, users } from '../db/schema.js';
import { comparableLines, summary, takeSnapshot } from '../forecast/snapshots.js';
import { forbidden, HttpError, notFound } from '../http.js';

const takeBody = z.object({ label: z.string().trim().min(1).max(120) });
const compareQuery = z.object({
  from: z.string().min(1),
  to: z.string().min(1).default('live'),
  level: z.enum(['program', 'venue', 'workstream', 'line']).default('workstream'),
});

export function snapshotRoutes(app: FastifyInstance, db: Db) {
  app.get('/programs/:programId/snapshots', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'costs.view')) throw forbidden();
    const rows = await db
      .select({ id: snapshots.id, label: snapshots.label, kind: snapshots.kind, period: snapshots.period, takenAt: snapshots.takenAt, takenBy: snapshots.takenBy, revenueEac: snapshots.revenueEac, costEac: snapshots.costEac, grossProfit: snapshots.grossProfit })
      .from(snapshots)
      .where(eq(snapshots.programId, programId))
      .orderBy(desc(snapshots.takenAt));
    const ids = [...new Set(rows.map((r) => r.takenBy).filter((x): x is string => !!x))];
    const names = ids.length ? await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, ids)) : [];
    const nameOf = new Map(names.map((u) => [u.id, u.name]));
    return rows.map((r) => summary(r as typeof snapshots.$inferSelect, r.takenBy ? (nameOf.get(r.takenBy) ?? null) : null));
  });

  app.post('/programs/:programId/snapshots', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'snapshots.take')) throw forbidden();
    const { label } = takeBody.parse(req.body);
    const row = await db.transaction(async (tx) => {
      const s = await takeSnapshot(tx as Db, programId, { label, kind: 'manual', takenBy: who.userId });
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'snapshot', entityId: s.id, action: 'create', after: { label, grossProfit: Number(s.grossProfit) } });
      return s;
    });
    const [me] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, who.userId));
    reply.status(201);
    return summary(row, me?.name ?? null);
  });

  /** Two forecasts side by side at a level, plus the GP bridge by workstream. `from`/`to` are snapshot ids or "live". */
  app.get('/programs/:programId/snapshots/compare', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'costs.view')) throw forbidden();
    const q = compareQuery.parse(req.query);
    if (q.from === q.to) throw new HttpError(400, 'Choose two different forecasts to compare');
    const [from, to] = await Promise.all([comparableLines(db, programId, q.from), comparableLines(db, programId, q.to)]);
    if (!from || !to) throw notFound('Snapshot not found');
    const lineNames = new Map([...from.lines, ...to.lines].map((l) => [l.id, [l.venue, l.workstream].filter(Boolean).join(' · ')]));
    return {
      from: { id: q.from, label: from.label, takenAt: from.takenAt },
      to: { id: q.to, label: to.label, takenAt: to.takenAt },
      level: q.level,
      rows: compareForecasts(from.lines, to.lines, q.level).map((r) => (q.level === 'line' ? { ...r, name: lineNames.get(r.key) ?? '' } : r)),
      bridge: gpBridge(from.lines, to.lines),
    };
  });
}
