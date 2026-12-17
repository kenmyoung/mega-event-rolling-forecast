// What purchase orders, invoices, risks and drawdowns share: the suppliers and
// people they link to, the numbers the app gives out, and the check a line
// shows when its client invoices pass its revenue.

import { and, eq, getTableColumns, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { drawdownNumber, drawdownNumberOf, numberKey, riskCode, riskCodeNumber } from '@rolling-forecast/domain';
import type { LineResult } from '@rolling-forecast/engine';
import { audit, businessFields } from '../audit.js';
import type { Db } from '../db/client.js';
import { clientCommitments, contingencyDrawdowns, programMembers, purchaseOrders, risks, supplierInvoices, suppliers, users } from '../db/schema.js';
import { conflict, HttpError } from '../http.js';

const badRequest = (msg: string) => new HttpError(400, msg);

// ---------------------------------------------------------------- suppliers

export interface SupplierRef {
  id: string;
  name: string;
  retired: boolean;
}

/** A program's suppliers that are not deleted, by id. */
export async function supplierRefs(db: Db, programId: string): Promise<Map<string, SupplierRef>> {
  const rows = await db.select({ id: suppliers.id, name: suppliers.name, retiredAt: suppliers.retiredAt }).from(suppliers).where(and(eq(suppliers.programId, programId), isNull(suppliers.deletedAt)));
  return new Map(rows.map((s) => [s.id, { id: s.id, name: s.name, retired: !!s.retiredAt }]));
}

/**
 * The supplier a purchase order is given. A retired supplier is refused for
 * a new order, and for an order that did not already have it.
 */
export async function requireSupplier(db: Db, programId: string, supplierId: string, currentId?: string | null): Promise<SupplierRef> {
  const s = (await supplierRefs(db, programId)).get(supplierId);
  if (!s) throw badRequest('Unknown supplier');
  if (s.retired && supplierId !== currentId) throw badRequest(`${s.name} is retired. Restore it on Suppliers to use it on a purchase order.`);
  return s;
}

/**
 * The supplier records for a list of names, adding the ones the program
 * lacks. Names are matched ignoring capitals and end spaces. Returns the id
 * for each name's key (numberKey). Run inside a transaction.
 */
export async function suppliersByName(tx: Db, programId: string, actorId: string | null, names: string[]): Promise<Map<string, string>> {
  const have = new Map([...(await supplierRefs(tx, programId)).values()].map((s) => [numberKey(s.name), s.id]));
  for (const name of names) {
    const k = numberKey(name);
    if (!k || have.has(k)) continue;
    const [row] = await tx.insert(suppliers).values({ programId, name: name.trim(), createdBy: actorId, updatedBy: actorId }).returning();
    if (actorId) await audit(tx, { programId, actorId, entity: 'supplier', entityId: row!.id, action: 'create', after: businessFields(row!) });
    have.set(k, row!.id);
  }
  return have;
}

// ------------------------------------------------------------ typed numbers

/** A PO number is unique in its program, ignoring capitals and end spaces. */
export async function assertPoNumberFree(db: Db, programId: string, poNumber: string, selfId?: string) {
  const [clash] = await db
    .select({ poNumber: purchaseOrders.poNumber })
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.programId, programId), isNull(purchaseOrders.deletedAt), sql`lower(btrim(${purchaseOrders.poNumber})) = ${numberKey(poNumber)}`, selfId ? ne(purchaseOrders.id, selfId) : undefined));
  if (clash) throw conflict(`There is already a purchase order numbered ${clash.poNumber}. Numbers are compared ignoring capitals.`);
}

/** A client invoice reference is unique in its program, ignoring capitals and end spaces. */
export async function assertReferenceFree(db: Db, programId: string, reference: string) {
  const [clash] = await db
    .select({ reference: clientCommitments.reference })
    .from(clientCommitments)
    .where(and(eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt), sql`lower(btrim(${clientCommitments.reference})) = ${numberKey(reference)}`));
  if (clash) throw conflict(`There is already a client invoice numbered ${clash.reference}. Numbers are compared ignoring capitals.`);
}

/** Every live supplier invoice of a program with its order's number and supplier. */
export function invoicesWithOrders(db: Db, programId: string) {
  return db
    .select({ id: supplierInvoices.id, invoiceNumber: supplierInvoices.invoiceNumber, purchaseOrderId: supplierInvoices.purchaseOrderId, poNumber: purchaseOrders.poNumber, supplierId: purchaseOrders.supplierId })
    .from(supplierInvoices)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, supplierInvoices.purchaseOrderId))
    .where(and(eq(supplierInvoices.programId, programId), isNull(supplierInvoices.deletedAt), isNull(purchaseOrders.deletedAt)));
}

/**
 * A supplier invoice number is unique within its supplier, ignoring capitals
 * and end spaces, so one invoice cannot be entered on two of the supplier's
 * orders. An order with no supplier yet holds the rule within itself.
 * Run inside the transaction that writes, so two entries cannot pass together.
 */
export async function assertInvoiceNumbersFree(tx: Db, programId: string, o: { purchaseOrderId: string; supplierId: string | null; supplierName: string; numbers: string[]; adding: boolean }) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`supplier-invoices:${programId}`}))`);
  const keys = new Set(o.numbers.map(numberKey));
  const clash = (await invoicesWithOrders(tx, programId)).find(
    (i) => keys.has(numberKey(i.invoiceNumber)) && (i.purchaseOrderId === o.purchaseOrderId ? o.adding : !!o.supplierId && i.supplierId === o.supplierId),
  );
  if (!clash) return;
  throw conflict(
    clash.purchaseOrderId === o.purchaseOrderId
      ? `Invoice ${clash.invoiceNumber} is already on this purchase order. Numbers are compared ignoring capitals.`
      : `Invoice ${clash.invoiceNumber} is already on ${clash.poNumber}, another order for ${o.supplierName}. A supplier's invoice number is entered once.`,
  );
}

// ------------------------------------------------------------------- risks

const ownerOf = alias(users, 'risk_owner');
const riskColumns = {
  ...getTableColumns(risks),
  /** The owner's name as it is now, '' where there is none. */
  ownerName: sql<string>`coalesce(${ownerOf.displayName}, '')`,
  /** False once the owner is no longer on the program's team. */
  ownerOnTeam: sql<boolean>`exists (select 1 from program_members m where m.program_id = ${risks.programId} and m.user_id = ${risks.ownerId})`,
};
export type RiskView = typeof risks.$inferSelect & { ownerName: string; ownerOnTeam: boolean };

/** A program's live risks with their owners' names, narrowed by `where`. */
export function readRisks(db: Db, programId: string, where?: SQL): Promise<RiskView[]> {
  return db.select(riskColumns).from(risks).leftJoin(ownerOf, eq(ownerOf.id, risks.ownerId)).where(and(eq(risks.programId, programId), isNull(risks.deletedAt), where));
}

/** The next codes the app hands out to a program's risks. Codes are never reused, so deleted risks count too. Run inside the transaction that adds the risks. */
export async function nextRiskCodes(tx: Db, programId: string, n: number): Promise<string[]> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`risk-codes:${programId}`}))`);
  const taken = await tx.select({ code: risks.code }).from(risks).where(eq(risks.programId, programId));
  const top = taken.reduce((m, r) => Math.max(m, riskCodeNumber(r.code)), 0);
  return Array.from({ length: n }, (_, i) => riskCode(top + 1 + i));
}

/** The next numbers the app hands out to a program's drawdowns, never reused. Run inside the transaction that adds them. */
export async function nextDrawdownNumbers(tx: Db, programId: string, n: number): Promise<string[]> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`drawdown-numbers:${programId}`}))`);
  const taken = await tx.select({ number: contingencyDrawdowns.number }).from(contingencyDrawdowns).where(eq(contingencyDrawdowns.programId, programId));
  const top = taken.reduce((m, r) => Math.max(m, drawdownNumberOf(r.number)), 0);
  return Array.from({ length: n }, (_, i) => drawdownNumber(top + 1 + i));
}

/** The names of the people on a program's team, by user id. */
export async function teamNames(db: Db, programId: string): Promise<Map<string, string>> {
  const rows = await db.select({ id: users.id, name: users.displayName }).from(programMembers).innerJoin(users, eq(users.id, programMembers.userId)).where(eq(programMembers.programId, programId));
  return new Map(rows.map((r) => [r.id, r.name]));
}

// -------------------------------------------------------------- line check

/** Shown on a line whose client invoices add up to more than its revenue. The forecast is not changed by it. */
export const INVOICED_ABOVE_REVENUE = 'Client invoiced above revenue';
export const invoicedAboveRevenue = (r: Pick<LineResult, 'invoiced' | 'revenueEac'> | undefined) => !!r && r.invoiced > r.revenueEac + 0.005;
/** A line's check as the screens show it: the forecast's own, or the invoice flag when the forecast has none. */
export const lineCheck = (r: LineResult | undefined) => (!r ? 'OK' : r.check !== 'OK' ? r.check : invoicedAboveRevenue(r) ? INVOICED_ABOVE_REVENUE : 'OK');
