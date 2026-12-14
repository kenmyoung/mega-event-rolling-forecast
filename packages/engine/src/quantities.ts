// Section 5.2: quantity rows. Prices print, labor and equipment rows at the
// resolved item rates and applies the quantity / rate bands for ranges.

import { CLIENT_TIERS, SUPPLIER_TIERS, type RateBook } from './rates.js';
import { BASE_DAY, dayTypesActive, priceFor, splitByDayType, type DayRateSettings } from './daytypes.js';
import { chargedUnitDays, hiresOf, priceHires, type HirePrice, type MixPart } from './rental.js';
import type { Band, Bands, EquipmentRow, LaborRow, PrintRow } from './types.js';

export type Discipline = 'print' | 'labor' | 'equipment' | 'team' | 'expense';

export interface PricedRow {
  discipline: Discipline;
  lineId: string;
  code: string;
  /** Billable quantity (m², man-days, charged machine-days, …). */
  quantity: number;
  tier: string;
  clientRate: number;
  costRate: number;
  revenue: number;
  cost: number;
  clientStatus: string; // Proposed | Submitted | Agreed | Missing | ''
  supplierBasis: string; // Fallback | Quoted | Signed | ''
  downsideRevenue: number;
  downsideCost: number;
  upsideRevenue: number;
  upsideCost: number;
  check: string;
  /** Labor priced by day type: crew-days and prices per day type ('' = base), when not all at the base price. */
  dayMix?: DayMix[];
  /** Rental rows: the hire periods and charges behind the amounts. */
  rental?: RentalTrace;
}

export interface RentalTrace {
  /** Unit-days charged, after the minimum hire. */
  unitDays: number;
  client: { hire: number; charges: number; mix: MixPart[] };
  /** The supplier side, where the cost comes from one quote; otherwise absent. */
  cost?: { hire: number; charges: number; mix: MixPart[] };
}

export interface DayMix {
  /** Day type code, '' for the base day. */
  dayType: string;
  quantity: number;
  clientRate: number;
  costRate: number;
}

const ZERO: Band = { low: 0, high: 0 };
const band = (table: Record<string, Band>, key: string): Band => table[key] ?? ZERO;

export function applyRanges(
  bands: Bands,
  r: Omit<PricedRow, 'downsideRevenue' | 'downsideCost' | 'upsideRevenue' | 'upsideCost'>,
): PricedRow {
  const q = band(bands.quantity, r.tier);
  const c = band(bands.clientRate, r.clientStatus);
  const s = band(bands.supplierRate, r.supplierBasis);
  return {
    ...r,
    // Downside pairs low quantity and low client rate with high supplier rate; upside the reverse.
    downsideRevenue: r.revenue * (1 + q.low) * (1 + c.low),
    downsideCost: r.cost * (1 + q.low) * (1 + s.high),
    upsideRevenue: r.revenue * (1 + q.high) * (1 + c.high),
    upsideCost: r.cost * (1 + q.high) * (1 + s.low),
  };
}

function rowCheck(lineIds: Set<string>, lineId: string, clientRate: number, tier: string, what: string) {
  if (!lineIds.has(lineId)) return 'Unknown line ID';
  if (clientRate === 0) return `Unknown ${what} / no client rate`;
  if (!tier) return 'Missing quantity tier';
  return 'OK';
}

export function priceRows(
  input: { printRows: PrintRow[]; laborRows: LaborRow[]; equipmentRows: EquipmentRow[]; dayRates?: DayRateSettings },
  book: RateBook,
  bands: Bands,
  lineIds: Set<string>,
): PricedRow[] {
  const out: PricedRow[] = [];

  for (const r of input.printRows) {
    const item = book.items.get(r.code);
    const mix = item ? undefined : book.mixes.get(r.code);
    const clientRate = item?.clientRate ?? mix?.clientRate ?? 0;
    const costRate = item?.cost ?? mix?.cost ?? 0;
    const cRank = item?.clientRank ?? mix?.clientRank ?? 0;
    const sRank = item?.costRank ?? mix?.costRank ?? 0;
    out.push(
      applyRanges(bands, {
        discipline: 'print',
        lineId: r.lineId,
        code: r.code,
        quantity: r.quantity,
        tier: r.tier,
        clientRate,
        costRate,
        revenue: r.quantity * clientRate,
        cost: r.quantity * costRate,
        clientStatus: !r.code ? '' : clientRate === 0 ? 'Missing' : CLIENT_TIERS[cRank]!,
        supplierBasis: !r.code ? '' : SUPPLIER_TIERS[sRank]!,
        check: rowCheck(lineIds, r.lineId, clientRate, r.tier, 'code'),
      }),
    );
  }

  // Once the program has day types, they replace the old per-row uplift.
  const retireUplift = dayTypesActive(input.dayRates);
  for (const r of input.laborRows) {
    const item = book.items.get(r.roleCode);
    const manDays = r.crew * r.days;
    const baseClient = item?.clientRate ?? 0;
    const baseCost = item?.cost ?? 0;
    const uplift = retireUplift ? 1 : 1 + r.uplift;
    let clientValue = 0;
    let costValue = 0;
    const mix: DayMix[] = [];
    for (const [dayType, q] of splitByDayType(manDays, r.daily, input.dayRates)) {
      const c = priceFor(baseClient, item?.clientDay, dayType, r.shift);
      const k = priceFor(baseCost, item?.costDay, dayType, r.shift);
      clientValue += q * c;
      costValue += q * k;
      mix.push({ dayType, quantity: q, clientRate: c, costRate: k });
    }
    const plain = mix.length === 1 && mix[0]!.dayType === BASE_DAY && mix[0]!.clientRate === baseClient && mix[0]!.costRate === baseCost;
    out.push(
      applyRanges(bands, {
        discipline: 'labor',
        lineId: r.lineId,
        code: r.roleCode,
        quantity: manDays,
        tier: r.tier,
        // The average price over the row's days, so quantity × rate still gives the amount.
        clientRate: plain || manDays === 0 ? baseClient : clientValue / manDays,
        costRate: plain || manDays === 0 ? baseCost : costValue / manDays,
        revenue: r.billable ? (plain ? manDays * baseClient : clientValue) * uplift : 0,
        cost: (plain ? manDays * baseCost : costValue) * uplift,
        clientStatus: !r.roleCode ? '' : baseClient === 0 ? 'Missing' : CLIENT_TIERS[item?.clientRank ?? 0]!,
        supplierBasis: !r.roleCode ? '' : SUPPLIER_TIERS[item?.costRank ?? 0]!,
        check: rowCheck(lineIds, r.lineId, baseClient, r.tier, 'role'),
        ...(plain ? {} : { dayMix: mix }),
      }),
    );
  }

  for (const r of input.equipmentRows) {
    const item = book.items.get(r.code);
    if (item?.rental) {
      out.push(applyRanges(bands, rentalRow(r, item, lineIds)));
      continue;
    }
    // Priced per unit: one charge per unit, however long it stays.
    const charged = !r.code ? 0 : r.units;
    const clientRate = item?.clientRate ?? 0;
    const costRate = item?.cost ?? 0;
    out.push(
      applyRanges(bands, {
        discipline: 'equipment',
        lineId: r.lineId,
        code: r.code,
        quantity: charged,
        tier: r.tier,
        clientRate,
        costRate,
        revenue: charged * clientRate,
        cost: charged * costRate,
        clientStatus: !r.code ? '' : clientRate === 0 ? 'Missing' : CLIENT_TIERS[item?.clientRank ?? 0]!,
        supplierBasis: !r.code ? '' : SUPPLIER_TIERS[item?.costRank ?? 0]!,
        check: rowCheck(lineIds, r.lineId, clientRate, r.tier, 'code'),
      }),
    );
  }

  return out;
}

type ResolvedItem = NonNullable<ReturnType<RateBook['items']['get']>>;

/**
 * A rental row: each unit's hire priced at the cheapest mix of the periods on
 * offer, plus drop-off and pick-up per unit, on the client and supplier side
 * separately. The cost follows the item's basis: a supplier quote, a recipe,
 * or the client price less the fallback margin.
 */
function rentalRow(r: EquipmentRow, item: ResolvedItem, lineIds: Set<string>): Omit<PricedRow, 'downsideRevenue' | 'downsideCost' | 'upsideRevenue' | 'upsideCost'> {
  const rental = item.rental!;
  const hires = hiresOf(r);
  const client = priceHires(rental.client, hires);
  const unitDays = rental.client.periods.length ? client.unitDays : chargedUnitDays(hires, rental.client.minHireDays);
  const supplierTotal = (sides: typeof rental.suppliers) => {
    const share = sides.reduce((s, x) => s + x.share, 0);
    return share === 0 ? 0 : sides.reduce((s, x) => s + priceHires(x.side, hires).total * x.share, 0) / share;
  };
  let cost: number;
  let costTrace: HirePrice | undefined;
  if (item.costBasis === 'Component') cost = supplierTotal(rental.suppliers);
  else if (item.costRank === 0) cost = client.total * (1 - item.fallbackMargin);
  else if (item.recipeRows > 0) cost = item.recipeCost * unitDays;
  else cost = supplierTotal(rental.suppliers);
  if ((item.costBasis === 'Component' || (item.costRank > 0 && item.recipeRows === 0)) && rental.suppliers.length === 1) costTrace = priceHires(rental.suppliers[0]!.side, hires);
  const revenue = client.total;
  return {
    discipline: 'equipment',
    lineId: r.lineId,
    code: r.code,
    quantity: unitDays,
    tier: r.tier,
    // The average per unit-day, so quantity × rate still gives the amount.
    clientRate: unitDays > 0 ? revenue / unitDays : item.clientRate,
    costRate: unitDays > 0 ? cost / unitDays : item.cost,
    revenue,
    cost,
    clientStatus: item.clientRate === 0 ? 'Missing' : CLIENT_TIERS[item.clientRank]!,
    supplierBasis: SUPPLIER_TIERS[item.costRank]!,
    check: rowCheck(lineIds, r.lineId, item.clientRate, r.tier, 'code'),
    rental: {
      unitDays,
      client: { hire: client.hire, charges: client.charges, mix: client.mix },
      ...(costTrace ? { cost: { hire: costTrace.hire, charges: costTrace.charges, mix: costTrace.mix } } : {}),
    },
  };
}
