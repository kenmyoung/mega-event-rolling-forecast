// Excel rate-card import (RCT-04, INT-01): upload → map and preview with a
// load log → commit as one recorded change. Nothing is written to the catalog
// or rate cards until commit, and commit re-checks the plan against the
// current data so a stale preview cannot be applied.

import { createHash } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { can, importCommitSchema, rateCardMappingSchema, type Principal, type RateCardMapping } from '@rolling-forecast/domain';
import { audit } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { imports } from '../db/schema.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { applyPlan, currentRates } from '../imports/apply.js';
import { planRateCard, type RateCardPlan } from '../imports/rate-card.js';
import { describeSheets, readWorkbook, type Sheet } from '../imports/workbook.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_BYTES = 25 * 1024 * 1024;

type ImportRow = typeof imports.$inferSelect;

const summaryOf = (r: ImportRow) => ({
  id: r.id,
  kind: r.kind,
  fileName: r.fileName,
  status: r.status,
  version: r.version,
  createdAt: r.createdAt,
  createdBy: r.createdBy,
  summary: (r.plan as RateCardPlan | null)?.summary ?? null,
  changeId: r.changeId,
});

/** What a person reviews before committing: counts, the load log and every change. */
const previewOf = (r: ImportRow) => {
  const plan = r.plan as RateCardPlan;
  return {
    ...summaryOf(r),
    mapping: r.mapping,
    log: plan.log,
    newItems: plan.newItems,
    clientRates: plan.clientRates,
    supplierRates: plan.supplierRates.map(({ replaces, ...rest }) => ({ ...rest, replaces: replaces.length })),
    newSuppliers: plan.newSuppliers,
  };
};

/** Key-order-independent JSON, since stored plans come back from jsonb with keys reordered. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
const fingerprint = (plan: RateCardPlan) => createHash('sha256').update(canonical({ ...plan, log: undefined })).digest('hex');

export function importRoutes(app: FastifyInstance, db: Db) {
  app.addContentTypeParser([XLSX, 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));

  async function manager(req: Parameters<typeof principalFor>[1], programId: string): Promise<Principal> {
    const who = await principalFor(db, req, programId);
    if (!can(who, 'rates.manage')) throw forbidden();
    return who;
  }

  async function load(programId: string, importId: string) {
    const [row] = await db.select().from(imports).where(and(eq(imports.id, importId), eq(imports.programId, programId)));
    if (!row) throw notFound('Import not found');
    return row;
  }

  /**
   * The mapping from the program's last committed rate-card import, with its
   * files matched to these by upload order, when every mapped sheet is present.
   */
  async function suggestMapping(programId: string, sheets: Sheet[]): Promise<RateCardMapping | null> {
    const [last] = await db
      .select({ mapping: imports.mapping, sheets: imports.sheets })
      .from(imports)
      .where(and(eq(imports.programId, programId), eq(imports.kind, 'rate_card'), eq(imports.status, 'committed')))
      .orderBy(desc(imports.createdAt))
      .limit(1);
    if (!last?.mapping) return null;
    const oldFiles = [...new Set((last.sheets as Sheet[]).map((s) => s.file))];
    const newFiles = [...new Set(sheets.map((s) => s.file))];
    const previous = last.mapping as RateCardMapping;
    const mapped = previous.sheets.map((m) => ({ ...m, file: m.file === undefined ? undefined : newFiles[oldFiles.indexOf(m.file)] }));
    const ok = mapped.every((m) => sheets.some((s) => s.name === m.sheet && (m.file === undefined || s.file === m.file)));
    return ok ? { ...previous, sheets: mapped } : null;
  }

  /** Upload a rate card. Body: the .xlsx file. Query: fileName. */
  app.post('/programs/:programId/imports/rate-card', { bodyLimit: MAX_BYTES }, async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) throw new HttpError(400, `Send the workbook as the request body with Content-Type ${XLSX}`);
    const fileName = String((req.query as { fileName?: string }).fileName ?? 'rate-card.xlsx').slice(0, 255);
    const sheets = await readWorkbook(body, fileName);
    const [row] = await db
      .insert(imports)
      .values({ programId, kind: 'rate_card', fileName, sha256: createHash('sha256').update(body).digest('hex'), status: 'uploaded', sheets, createdBy: who.userId, updatedBy: who.userId })
      .returning();

    reply.status(201);
    return { ...summaryOf(row!), sheets: describeSheets(sheets), suggestedMapping: await suggestMapping(programId, sheets) };
  });

  /** Add another workbook to an import, e.g. a second card checked against the first. Clears any preview. */
  app.post('/programs/:programId/imports/:importId/files', { bodyLimit: MAX_BYTES }, async (req) => {
    const { programId, importId } = req.params as { programId: string; importId: string };
    const who = await manager(req, programId);
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) throw new HttpError(400, `Send the workbook as the request body with Content-Type ${XLSX}`);
    const row = await load(programId, importId);
    if (row.status === 'committed' || row.status === 'discarded') throw conflict(`This import is already ${row.status}`);
    const existing = row.sheets as Sheet[];
    let fileName = String((req.query as { fileName?: string }).fileName ?? 'rate-card.xlsx').slice(0, 255);
    if (existing.some((s) => s.file === fileName)) fileName = `${fileName} (${new Set(existing.map((s) => s.file)).size + 1})`;
    const sheets = [...existing, ...(await readWorkbook(body, fileName))];
    const files = [...new Set(sheets.map((s) => s.file))];
    const hash = createHash('sha256').update(row.sha256).update(body).digest('hex');
    const [after] = await db
      .update(imports)
      .set({ sheets, fileName: files.join(' + ').slice(0, 1000), sha256: hash, plan: null, status: 'uploaded', version: sql`${imports.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
      .where(eq(imports.id, importId))
      .returning();
    return { ...summaryOf(after!), sheets: describeSheets(sheets), suggestedMapping: await suggestMapping(programId, sheets) };
  });

  app.get('/programs/:programId/imports', async (req) => {
    const { programId } = req.params as { programId: string };
    await manager(req, programId);
    const rows = await db.select().from(imports).where(eq(imports.programId, programId)).orderBy(desc(imports.createdAt)).limit(100);
    return rows.map(summaryOf);
  });

  app.get('/programs/:programId/imports/:importId', async (req) => {
    const { programId, importId } = req.params as { programId: string; importId: string };
    await manager(req, programId);
    const row = await load(programId, importId);
    return row.plan ? previewOf(row) : { ...summaryOf(row), sheets: describeSheets(row.sheets as Sheet[]) };
  });

  /** Map columns and preview: returns the load log and every change, writes nothing to the rate cards. */
  app.post('/programs/:programId/imports/:importId/preview', async (req) => {
    const { programId, importId } = req.params as { programId: string; importId: string };
    const who = await manager(req, programId);
    const mapping = rateCardMappingSchema.parse(req.body);
    const row = await load(programId, importId);
    if (row.status === 'committed' || row.status === 'discarded') throw conflict(`This import is already ${row.status}`);
    const plan = planRateCard(row.sheets as Sheet[], mapping, await currentRates(db, programId));
    const [after] = await db
      .update(imports)
      .set({ mapping, plan, status: 'previewed', version: sql`${imports.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
      .where(eq(imports.id, importId))
      .returning();
    return previewOf(after!);
  });

  /** Apply the previewed import as one recorded change. */
  app.post('/programs/:programId/imports/:importId/commit', async (req) => {
    const { programId, importId } = req.params as { programId: string; importId: string };
    const who = await manager(req, programId);
    const { version } = importCommitSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const [row] = await t.select().from(imports).where(and(eq(imports.id, importId), eq(imports.programId, programId))).for('update');
      if (!row) throw notFound('Import not found');
      if (row.status !== 'previewed' || !row.plan || !row.mapping) throw conflict('Preview this import before committing it');
      if (row.version !== version) throw conflict('This import was changed by someone else. Reload and try again.');
      const mapping = row.mapping as RateCardMapping;
      const plan = planRateCard(row.sheets as Sheet[], mapping, await currentRates(t, programId));
      if (fingerprint(plan) !== fingerprint(row.plan as RateCardPlan)) {
        throw conflict('The catalog or rates changed since this preview. Preview again before committing.');
      }
      if (plan.summary.errors > 0) throw new HttpError(422, 'The load log has errors. Fix the mapping or the file, then preview again.');
      const change = await applyPlan(t, { programId, actorId: who.userId, plan, agreement: mapping.agreement, note: mapping.note, fileName: row.fileName });
      const [after] = await t
        .update(imports)
        .set({ status: 'committed', changeId: change.id, version: sql`${imports.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(eq(imports.id, importId))
        .returning();
      await audit(t, {
        programId, actorId: who.userId, entity: 'rate_change', entityId: change.id, action: 'create',
        after: { kind: 'import', fileName: row.fileName, sha256: row.sha256, summary: plan.summary, log: plan.log },
      });
      return summaryOf(after!);
    });
  });

  app.post('/programs/:programId/imports/:importId/discard', async (req) => {
    const { programId, importId } = req.params as { programId: string; importId: string };
    const who = await manager(req, programId);
    const row = await load(programId, importId);
    if (row.status === 'committed') throw conflict('A committed import cannot be discarded');
    const [after] = await db
      .update(imports)
      .set({ status: 'discarded', version: sql`${imports.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
      .where(eq(imports.id, importId))
      .returning();
    return summaryOf(after!);
  });
}
