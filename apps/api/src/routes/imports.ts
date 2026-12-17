// File imports: rate cards (RCT-04, INT-01) and finance records, meaning
// purchase orders, supplier invoices and client commitments (CMT-03, INT-02).
// Upload → map and preview with a load log → commit as one recorded change.
// Nothing is written until commit, and commit re-checks the plan against the
// current data so a stale preview cannot be applied.

import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  can,
  importCommitSchema,
  listKey,
  PRICING_TEMPLATES,
  rateCardMappingSchema,
  readTemplateSheet,
  sheetMappingFromPicks,
  suggestColumns,
  RECORD_IMPORT_KINDS,
  recordImportMappingSchema,
  type Capability,
  type DayTypeRef,
  type PricingTemplate,
  type Principal,
  type RateCardMapping,
  type RecordImportMapping,
  type ReferenceList,
} from '@rolling-forecast/domain';
import { audit } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { catalogItems, imports, programs } from '../db/schema.js';
import { readLists } from '../lists.js';
import { legacyPriceKeys, priceRefs } from '../rates/day-rates.js';
import { rateCardTemplate, templateFileName } from '../imports/rate-card-template.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { applyPlan, currentRates } from '../imports/apply.js';
import { readCsv } from '../imports/csv.js';
import { applyRecordPlan, currentRecords, planRecords, RECORD_FIELDS, type RecordPlan } from '../imports/records.js';
import { planRateCard, type LogEntry, type RateCardPlan } from '../imports/rate-card.js';
import { integrityCheck } from '../db/integrity.js';
import { describeSheets, readWorkbook, type Sheet } from '../imports/workbook.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const CSV = 'text/csv';
const MAX_BYTES = 25 * 1024 * 1024;

type ImportRow = typeof imports.$inferSelect;
type Kind = 'rate_card' | RecordImportMapping['kind'];
const isRecordKind = (k: string): k is RecordImportMapping['kind'] => (RECORD_IMPORT_KINDS as readonly string[]).includes(k);
/**
 * Who may run each kind of import. Record imports also need to see costs. A
 * rate card needs the catalog right to upload; a client card also needs the
 * client rates right once its mapping says it is one (see clientCardRight).
 */
const capabilityFor = (kind: string): Capability[] =>
  kind === 'rate_card'
    ? ['catalog.manage']
    : kind === 'expense_rows'
      ? ['lines.manage', 'costs.view']
      : kind === 'one_time_costs'
        ? ['team.staff', 'pay.view']
        : ['commitments.manage', 'costs.view'];
const mayImport = (who: Principal, kind: string) => capabilityFor(kind).every((c) => can(who, c));
/** A card with a client sheet changes client rates, so it needs that right too. A supplier card needs to see costs. */
function clientCardRight(who: Principal, mapping: RateCardMapping) {
  if (mapping.sheets.some((m) => m.kind === 'client') && !can(who, 'client_rates.manage')) throw new HttpError(403, 'Loading a client rate card needs the right to propose, adopt and agree client rates. You can load supplier cards.');
  if (mapping.sheets.some((m) => m.kind === 'supplier') && !can(who, 'costs.view')) throw new HttpError(403, 'Loading a supplier card needs the right to see costs.');
}

const recordFields = (kind: RecordImportMapping['kind']) =>
  Object.entries(RECORD_FIELDS[kind]).map(([field, spec]) => ({ field, type: spec.type, required: !!spec.required, choices: spec.choices ?? null }));

const summaryOf = (r: ImportRow) => ({
  id: r.id,
  kind: r.kind,
  fileName: r.fileName,
  status: r.status,
  version: r.version,
  createdAt: r.createdAt,
  createdBy: r.createdBy,
  summary: (r.plan as { summary: unknown } | null)?.summary ?? null,
  changeId: r.changeId,
});

/** What a person reviews before committing: counts, the load log and every change. */
const previewOf = (r: ImportRow) => {
  if (isRecordKind(r.kind)) {
    const plan = r.plan as RecordPlan;
    return { ...summaryOf(r), mapping: r.mapping, log: plan.log, newSuppliers: plan.newSuppliers ?? [], records: plan.records.map(({ id, version, ...rest }) => (void id, void version, rest)) };
  }
  const plan = r.plan as RateCardPlan;
  return {
    ...summaryOf(r),
    mapping: r.mapping,
    log: plan.log,
    newItems: plan.newItems,
    clientRates: plan.clientRates,
    supplierRates: plan.supplierRates.map(({ replaces, ...rest }) => ({ ...rest, replaces: replaces.length })),
    newSuppliers: plan.newSuppliers,
    newListValues: plan.newListValues ?? { unit: [], discipline: [] },
    pickedListValues: plan.pickedListValues ?? { unit: [], discipline: [] },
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
/** What a commit must match. Record versions are left out: an edit to a field the file does not carry does not make a preview stale. */
const fingerprint = (plan: RateCardPlan | RecordPlan) =>
  createHash('sha256')
    // New list values are left out too: adding a unit to the list by hand does not make a preview stale.
    .update(canonical({ ...plan, log: undefined, newListValues: undefined, ...('records' in plan ? { records: plan.records.map((r) => ({ ...r, version: undefined })) } : {}) }))
    .digest('hex');

export function importRoutes(app: FastifyInstance, db: Db) {
  app.addContentTypeParser([XLSX, CSV, 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));

  async function manager(req: Parameters<typeof principalFor>[1], programId: string, kind: string): Promise<Principal> {
    const who = await principalFor(db, req, programId);
    if (!mayImport(who, kind)) throw forbidden();
    return who;
  }

  /** Loads an import the caller may work on. */
  async function load(req: Parameters<typeof principalFor>[1], programId: string, importId: string) {
    const who = await principalFor(db, req, programId);
    const [row] = await db.select().from(imports).where(and(eq(imports.id, importId), eq(imports.programId, programId)));
    if (!row || !mayImport(who, row.kind)) throw notFound('Import not found');
    return { row, who };
  }

  /** Reads an uploaded file: CSV by content type or extension, otherwise a workbook. */
  async function readUpload(body: unknown, fileName: string, contentType: string | undefined, csvAllowed: boolean): Promise<Sheet[]> {
    if (!Buffer.isBuffer(body) || body.length === 0) throw new HttpError(400, `Send the file as the request body with Content-Type ${XLSX}${csvAllowed ? ` or ${CSV}` : ''}`);
    const csv = contentType?.startsWith(CSV) || /\.csv$/i.test(fileName);
    if (csv && !csvAllowed) throw new HttpError(400, 'Rate cards must be Excel workbooks (.xlsx)');
    return csv ? readCsv(body, fileName) : readWorkbook(body, fileName);
  }

  /** The mapping from the program's last committed import of this kind, when its sheet is present. */
  async function suggestRecordMapping(programId: string, kind: string, sheets: Sheet[]): Promise<RecordImportMapping | null> {
    const [last] = await db
      .select({ mapping: imports.mapping })
      .from(imports)
      .where(and(eq(imports.programId, programId), eq(imports.kind, kind), eq(imports.status, 'committed')))
      .orderBy(desc(imports.createdAt))
      .limit(1);
    const previous = last?.mapping as RecordImportMapping | undefined;
    if (!previous || !sheets.some((s) => s.name === previous.sheet)) return null;
    return { ...previous, file: undefined };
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
    // A layout saved before day types and shifts were records names them by their old codes.
    const legacy = await legacyPriceKeys(db, programId);
    const mapped = previous.sheets.map((m) => ({
      ...m,
      file: m.file === undefined ? undefined : newFiles[oldFiles.indexOf(m.file)],
      rates: m.rates.map((r) => (r.dayTypes ? { ...r, dayTypes: r.dayTypes.map((k) => legacy.get(k) ?? k) } : r)),
    }));
    const ok = mapped.every((m) => sheets.some((s) => s.name === m.sheet && (m.file === undefined || s.file === m.file)));
    return ok ? { ...previous, sheets: mapped } : null;
  }

  /** What a rate card preview offers for a unit or discipline the lists lack: the list's live values, and whether the person may add one. */
  async function listChoices(programId: string, who: Principal) {
    const lists = await readLists(db, programId);
    const offered = (list: ReferenceList) => lists.filter((r) => r.list === list && !r.retiredAt).map((r) => r.value);
    return { listChoices: { unit: offered('unit'), discipline: offered('discipline') }, canAddListValues: can(who, 'reference.manage') };
  }

  /** The program's day types and shifts, which name the day-price columns of labor cards. */
  const dayTypesOf = (programId: string): Promise<DayTypeRef[]> => priceRefs(db, programId);

  /** Sheets as the column picker shows them, each marked when it is laid out as an upload template. */
  const sheetsFor = (sheets: Sheet[], dayTypes: DayTypeRef[]) =>
    describeSheets(sheets).map((d, i) => ({ ...d, template: !!readTemplateSheet(sheets[i]!, dayTypes) }));

  /**
   * The mapping for a file laid out as upload templates: every template sheet,
   * as long as no other sheet looks like a card that needs mapping by hand.
   */
  function templateMapping(sheets: Sheet[], dayTypes: DayTypeRef[]): RateCardMapping | null {
    const picks = sheets.map((s) => readTemplateSheet(s, dayTypes));
    if (!picks.some(Boolean)) return null;
    const described = describeSheets(sheets);
    const other = sheets.some((_, i) => !picks[i] && suggestColumns(described[i]!.columns, dayTypes).some((c) => c.role.role === 'code'));
    if (other) return null;
    const manyFiles = new Set(sheets.map((s) => s.file)).size > 1;
    const parsed = rateCardMappingSchema.safeParse({
      sheets: picks.filter((p) => p !== null).map((p) => sheetMappingFromPicks({ ...p, file: manyFiles ? p.file : undefined })),
    });
    return parsed.success ? parsed.data : null;
  }

  /** A blank upload template for one pricing model, built from the program's day types, units and disciplines. */
  app.get('/programs/:programId/imports/rate-card-template', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    await manager(req, programId, 'rate_card');
    const model = String((req.query as { model?: string }).model ?? '');
    if (!(PRICING_TEMPLATES as readonly string[]).includes(model)) throw new HttpError(400, `Give model as one of ${PRICING_TEMPLATES.join(', ')}`);
    const [program] = await db.select({ name: programs.name }).from(programs).where(eq(programs.id, programId));
    // The dropdowns offer the program's Units and Disciplines lists in their own order.
    const lists = await readLists(db, programId);
    const offered = (list: ReferenceList) => lists.filter((r) => r.list === list && !r.retiredAt).map((r) => r.value);
    const file = await rateCardTemplate(model as PricingTemplate, {
      programName: program?.name ?? '',
      dayTypes: await dayTypesOf(programId),
      units: offered('unit'),
      disciplines: offered('discipline'),
    });
    reply.header('Content-Type', XLSX).header('Content-Disposition', `attachment; filename="${templateFileName(model as PricingTemplate)}"`);
    return reply.send(file);
  });

  /** Upload a rate card. Body: the .xlsx file. Query: fileName. */
  app.post('/programs/:programId/imports/rate-card', { bodyLimit: MAX_BYTES }, async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId, 'rate_card');
    const body = req.body;
    const fileName = String((req.query as { fileName?: string }).fileName ?? 'rate-card.xlsx').slice(0, 255);
    const sheets = await readUpload(body, fileName, req.headers['content-type'], false);
    const dayTypes = await dayTypesOf(programId);
    // A filled-in template needs no mapping: go straight to the preview.
    const fromTemplate = templateMapping(sheets, dayTypes);
    if (fromTemplate) clientCardRight(who, fromTemplate);
    const planned = fromTemplate ? { mapping: fromTemplate, plan: planRateCard(sheets, fromTemplate, { ...(await currentRates(db, programId)), mayAddListValues: can(who, 'reference.manage') }), status: 'previewed' } : { status: 'uploaded' };
    const [row] = await db
      .insert(imports)
      .values({ programId, kind: 'rate_card', fileName, sha256: createHash('sha256').update(body as Buffer).digest('hex'), sheets, ...planned, createdBy: who.userId, updatedBy: who.userId })
      .returning();

    reply.status(201);
    return { ...(row!.plan ? previewOf(row!) : summaryOf(row!)), ...(await listChoices(programId, who)), sheets: sheetsFor(sheets, dayTypes), dayTypes, suggestedMapping: fromTemplate ?? (await suggestMapping(programId, sheets)) };
  });

  /**
   * Upload a finance-system export of purchase orders, supplier invoices or
   * client commitments. Body: the .xlsx or .csv file. Query: kind, fileName.
   * The response lists the fields the kind understands, for mapping.
   */
  app.post('/programs/:programId/imports/records', { bodyLimit: MAX_BYTES }, async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const { kind, fileName: name } = req.query as { kind?: string; fileName?: string };
    if (!kind || !isRecordKind(kind)) throw new HttpError(400, `Give kind as one of ${RECORD_IMPORT_KINDS.join(', ')}`);
    const who = await manager(req, programId, kind);
    const fileName = String(name ?? `${kind}.xlsx`).slice(0, 255);
    const sheets = await readUpload(req.body, fileName, req.headers['content-type'], true);
    const [row] = await db
      .insert(imports)
      .values({ programId, kind, fileName, sha256: createHash('sha256').update(req.body as Buffer).digest('hex'), status: 'uploaded', sheets, createdBy: who.userId, updatedBy: who.userId })
      .returning();
    reply.status(201);
    return { ...summaryOf(row!), sheets: describeSheets(sheets), fields: recordFields(kind), suggestedMapping: await suggestRecordMapping(programId, kind, sheets) };
  });

  /** Add another workbook to an import, e.g. a second card checked against the first. Clears any preview. */
  app.post('/programs/:programId/imports/:importId/files', { bodyLimit: MAX_BYTES }, async (req) => {
    const { programId, importId } = req.params as { programId: string; importId: string };
    const { row, who } = await load(req, programId, importId);
    if (row.kind !== 'rate_card') throw conflict('Only rate-card imports take more than one file');
    if (row.status === 'committed' || row.status === 'discarded') throw conflict(`This import is already ${row.status}`);
    const existing = row.sheets as Sheet[];
    let fileName = String((req.query as { fileName?: string }).fileName ?? 'rate-card.xlsx').slice(0, 255);
    if (existing.some((s) => s.file === fileName)) fileName = `${fileName} (${new Set(existing.map((s) => s.file)).size + 1})`;
    const body = req.body as Buffer;
    const sheets = [...existing, ...(await readUpload(body, fileName, req.headers['content-type'], false))];
    const files = [...new Set(sheets.map((s) => s.file))];
    const hash = createHash('sha256').update(row.sha256).update(body).digest('hex');
    const [after] = await db
      .update(imports)
      .set({ sheets, fileName: files.join(' + ').slice(0, 1000), sha256: hash, plan: null, status: 'uploaded', version: sql`${imports.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
      .where(eq(imports.id, importId))
      .returning();
    const dayTypes = await dayTypesOf(programId);
    return { ...summaryOf(after!), sheets: sheetsFor(sheets, dayTypes), dayTypes, suggestedMapping: templateMapping(sheets, dayTypes) ?? (await suggestMapping(programId, sheets)) };
  });

  app.get('/programs/:programId/imports', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    const kinds: Kind[] = ['rate_card', ...RECORD_IMPORT_KINDS].filter((k) => mayImport(who, k)) as Kind[];
    if (!kinds.length) throw forbidden();
    const rows = await db.select().from(imports).where(and(eq(imports.programId, programId), inArray(imports.kind, kinds))).orderBy(desc(imports.createdAt)).limit(100);
    return rows.map(summaryOf);
  });

  app.get('/programs/:programId/imports/:importId', async (req) => {
    const { programId, importId } = req.params as { programId: string; importId: string };
    const { row, who } = await load(req, programId, importId);
    const sheets = row.sheets as Sheet[];
    // Enough to resume work on an import: its sheets, the fields a record kind
    // understands, and the mapping last used or the one suggested from history.
    if (isRecordKind(row.kind)) {
      const mapping = row.mapping ?? (row.status === 'uploaded' ? await suggestRecordMapping(programId, row.kind, sheets) : null);
      return { ...(row.plan ? previewOf(row) : summaryOf(row)), mapping, sheets: describeSheets(sheets), fields: recordFields(row.kind) };
    }
    const dayTypes = await dayTypesOf(programId);
    const mapping = row.mapping ?? (row.status === 'uploaded' ? (templateMapping(sheets, dayTypes) ?? (await suggestMapping(programId, sheets))) : null);
    return { ...(row.plan ? previewOf(row) : summaryOf(row)), ...(await listChoices(programId, who)), mapping, sheets: sheetsFor(sheets, dayTypes), dayTypes };
  });

  /** Plans an import against the current data. */
  async function planImport(t: Db, row: ImportRow, mapping: unknown, who: Principal): Promise<RateCardPlan | RecordPlan> {
    // A purchase order file may name suppliers the program lacks: they are added only for someone who may maintain the catalog.
    if (isRecordKind(row.kind)) return planRecords(row.sheets as Sheet[], mapping as RecordImportMapping, await currentRecords(t, row.programId, row.kind, { maySuppliers: can(who, 'catalog.manage') }));
    // A unit or discipline the lists lack is added only for someone who may maintain lists; anyone else picks one from the list.
    return planRateCard(row.sheets as Sheet[], mapping as RateCardMapping, { ...(await currentRates(t, row.programId)), mayAddListValues: can(who, 'reference.manage') });
  }

  /** Map columns and preview: returns the load log and every change, writes nothing else. */
  app.post('/programs/:programId/imports/:importId/preview', async (req) => {
    const { programId, importId } = req.params as { programId: string; importId: string };
    const { row, who } = await load(req, programId, importId);
    if (row.status === 'committed' || row.status === 'discarded') throw conflict(`This import is already ${row.status}`);
    let mapping: RateCardMapping | RecordImportMapping;
    if (isRecordKind(row.kind)) {
      mapping = recordImportMappingSchema.parse({ kind: row.kind, ...(req.body as object) });
      if (mapping.kind !== row.kind) throw new HttpError(400, `This import is for ${row.kind.replace(/_/g, ' ')}`);
    } else {
      mapping = rateCardMappingSchema.parse(req.body);
      clientCardRight(who, mapping);
    }
    const planned = await planImport(db, row, mapping, who);
    const [after] = await db
      .update(imports)
      .set({ mapping, plan: planned, status: 'previewed', version: sql`${imports.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
      .where(eq(imports.id, importId))
      .returning();
    return { ...previewOf(after!), ...(isRecordKind(row.kind) ? {} : await listChoices(programId, who)) };
  });

  /** Apply the previewed import as one recorded change. */
  app.post('/programs/:programId/imports/:importId/commit', async (req) => {
    const { programId, importId } = req.params as { programId: string; importId: string };
    const { who } = await load(req, programId, importId);
    const { version } = importCommitSchema.parse(req.body);
    const committed = await db.transaction(async (tx) => {
      const t = tx as Db;
      const [row] = await t.select().from(imports).where(and(eq(imports.id, importId), eq(imports.programId, programId))).for('update');
      if (!row) throw notFound('Import not found');
      if (row.status !== 'previewed' || !row.plan || !row.mapping) throw conflict('Preview this import before committing it');
      if (row.version !== version) throw conflict('This import was changed by someone else. Reload and try again.');
      const replanned = await planImport(t, row, row.mapping, who);
      if (fingerprint(replanned) !== fingerprint(row.plan as RateCardPlan | RecordPlan)) {
        throw conflict(`The ${isRecordKind(row.kind) ? 'records' : 'catalog or rates'} changed since this preview. Preview again before committing.`);
      }
      if (replanned.summary.errors > 0) throw new HttpError(422, 'The load log has errors. Fix the mapping or the file, then preview again.');
      if (isRecordKind(row.kind)) {
        const recordPlan = replanned as RecordPlan;
        const written = await applyRecordPlan(t, { programId, actorId: who.userId, plan: recordPlan, current: await currentRecords(t, programId, row.kind, { maySuppliers: can(who, 'catalog.manage') }) });
        const [after] = await t
          .update(imports)
          .set({ status: 'committed', version: sql`${imports.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
          .where(eq(imports.id, importId))
          .returning();
        await audit(t, {
          programId, actorId: who.userId, entity: 'record_import', entityId: importId, action: 'create',
          after: { kind: row.kind, fileName: row.fileName, sha256: row.sha256, summary: recordPlan.summary, log: recordPlan.log, ...written },
        });
        return summaryOf(after!);
      }
      const mapping = row.mapping as RateCardMapping;
      clientCardRight(who, mapping);
      const plan = replanned as RateCardPlan;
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
    await logIntegrity(importId);
    return committed;
  });

  /**
   * After a commit, the integrity check runs on the whole database and its
   * result joins the import's load log. It never undoes the commit.
   */
  async function logIntegrity(importId: string) {
    const report = await integrityCheck(db);
    const entries: LogEntry[] = report.total
      ? report.findings.map((f) => ({ level: 'warning', type: 'integrity', sheet: '', row: null, code: '', message: `Integrity check after this import: ${f.label}: ${f.count}. Run pnpm db:check for the records.` }))
      : [{ level: 'info', type: 'integrity', sheet: '', row: null, code: '', message: 'Integrity check after this import: nothing to put right.' }];
    await db
      .update(imports)
      .set({ plan: sql`jsonb_set(${imports.plan}, '{log}', coalesce(${imports.plan}->'log', '[]'::jsonb) || ${JSON.stringify(entries)}::jsonb)` })
      .where(eq(imports.id, importId));
  }

  app.post('/programs/:programId/imports/:importId/discard', async (req) => {
    const { programId, importId } = req.params as { programId: string; importId: string };
    const { row, who } = await load(req, programId, importId);
    if (row.status === 'committed') throw conflict('A committed import cannot be discarded');
    const [after] = await db
      .update(imports)
      .set({ status: 'discarded', version: sql`${imports.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
      .where(eq(imports.id, importId))
      .returning();
    return summaryOf(after!);
  });
}
