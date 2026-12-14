// Section 5.2: quantity rows. Prices print, labor and equipment rows at the
// resolved item rates and applies the quantity / rate bands for ranges.

import { CLIENT_TIERS, SUPPLIER_TIERS, type RateBook } from './rates.js';
import { BASE_DAY, dayTypesActive, priceFor, splitByDayType, type DayRateSettings } from './daytypes.js';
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
    const minHire = item?.minHireDays ?? 0;
    const charged = !r.code ? 0 : item?.unit === 'machine-day' ? r.units * Math.max(r.days, minHire) : r.units;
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
