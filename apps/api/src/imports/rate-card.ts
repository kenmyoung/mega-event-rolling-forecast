// Plans a rate-card import: reads mapped sheets, compares them with the
// program's current catalog and rates, and returns what would change plus a
// load log. Pure: no database access, so the same plan can be previewed and
// then re-checked at commit.

import type { RateCardMapping } from '@rolling-forecast/domain';
import { columnIndex, type Cell, type Sheet } from './workbook.js';

export interface CurrentRates {
  items: Map<string, { side: string }>;
  activeClient: Map<string, number>;
  proposedClient: Map<string, number>;
  /** Live, non-expired supplier rates keyed by "supplier|code". */
  supplierRates: Map<string, { id: string; rate: number; status: string; share: number; dayPrices?: Record<string, number> }[]>;
  suppliers: Set<string>;
  /** Day prices on the Active and Proposed client rates, by code. */
  activeClientDays?: Map<string, Record<string, number>>;
  proposedClientDays?: Map<string, Record<string, number>>;
  /** The program's day type codes; a mapping can load prices for these and 'overnight'. */
  dayTypeCodes?: Set<string>;
}

export type LogLevel = 'info' | 'warning' | 'error';
export type LogType =
  | 'no_bid'
  | 'duplicate_code'
  | 'duplicate_identical'
  | 'conflict'
  | 'same_on_cards'
  | 'cost_item'
  | 'unknown_item'
  | 'invalid'
  | 'missing_sheet'
  | 'tiers'
  | 'excluded'
  | 'mapping'
  | 'changed'
  | 'over_invoiced';

export interface LogEntry {
  level: LogLevel;
  type: LogType;
  sheet: string;
  row: number | null;
  code: string;
  message: string;
}

export interface NewItem {
  code: string;
  discipline: string;
  description: string;
  unit: string;
  side: 'Sell' | 'Cost' | 'Both';
  fallbackMarginKey: string;
  variant: string;
  parentCode: string;
}

export interface PlannedClientRate {
  code: string;
  rate: number;
  /** active: the item has no active rate yet. proposed: a new rate to adopt later. */
  mode: 'active' | 'proposed';
  from: number | null;
  /** An open proposal this replaces. */
  replacesProposal: number | null;
  /** Prices by day type or overnight, from the mapping's day-type columns. */
  dayPrices?: Record<string, number>;
}

export interface PlannedSupplierRate {
  supplier: string;
  code: string;
  rate: number;
  status: 'Quoted' | 'Signed';
  share: number;
  /** Existing rows from the same supplier for the item, to mark Expired. */
  replaces: string[];
  dayPrices?: Record<string, number>;
}

export interface RateCardPlan {
  newItems: NewItem[];
  clientRates: PlannedClientRate[];
  supplierRates: PlannedSupplierRate[];
  newSuppliers: string[];
  log: LogEntry[];
  summary: {
    rowsRead: number;
    newItems: number;
    activeRates: number;
    proposedRates: number;
    unchanged: number;
    supplierRates: number;
    /** Rates loaded with day-type or overnight prices. */
    dayPriced: number;
    noBids: number;
    duplicates: number;
    conflicts: number;
    errors: number;
  };
}

const text = (v: Cell | undefined) => (v === null || v === undefined ? '' : String(v).trim());

/** Reads a price: a number, empty, or something else (a no-bid such as "No Bid" or "TBC"). */
/** Values that mean "does not apply" rather than "no bid". */
const NOT_APPLICABLE = /^(n\/?a|-+|–|none|not applicable)$/i;

export function readPrice(v: Cell | undefined): { kind: 'number'; value: number } | { kind: 'empty' } | { kind: 'other'; raw: string } {
  if (typeof v === 'number') return Number.isFinite(v) ? { kind: 'number', value: v } : { kind: 'other', raw: String(v) };
  const raw = text(v);
  if (raw === '' || NOT_APPLICABLE.test(raw)) return { kind: 'empty' };
  const cleaned = raw.replace(/[\s,]/g, '').replace(/^[^\d.-]{1,3}(?=[\d.-])/, '');
  if (/^-?\d+(\.\d+)?$/.test(cleaned)) return { kind: 'number', value: Number(cleaned) };
  return { kind: 'other', raw };
}

const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const sameDays = (a: Record<string, number> | undefined, b: Record<string, number> | undefined) => {
  const ka = Object.keys(a ?? {});
  const kb = Object.keys(b ?? {});
  return ka.length === kb.length && ka.every((k) => b?.[k] !== undefined && same(a![k]!, b[k]!));
};
const OVERNIGHT = 'overnight';
const fmt = (n: number) => String(Math.round(n * 1e6) / 1e6);

export function planRateCard(sheets: Sheet[], mapping: RateCardMapping, current: CurrentRates): RateCardPlan {
  const log: LogEntry[] = [];
  const newItems = new Map<string, NewItem>();
  const clientRates = new Map<string, PlannedClientRate>();
  const supplierRates: PlannedSupplierRate[] = [];
  const newSuppliers = new Set<string>();
  /** Client prices taken so far across sheets: code → where from. */
  const loaded = new Map<string, { rate: number; label: string }>();
  let rowsRead = 0;
  let unchanged = 0;


  for (const m of mapping.sheets) {
    const sheet = sheets.find((s) => s.name === m.sheet && (m.file === undefined || s.file === m.file));
    const label = m.label || m.sheet;
    if (!sheet) {
      log.push({ level: 'error', type: 'missing_sheet', sheet: m.sheet, row: null, code: '', message: `Sheet '${m.sheet}' is not in ${m.file ?? 'the uploaded files'}` });
      continue;
    }
    const col = (letter: string | undefined) => (letter === undefined ? -1 : columnIndex(letter));
    const cCode = col(m.columns.code);
    const cDescs = m.columns.description.map(col);
    const cUnit = col(m.columns.unit);
    const cDisc = col(m.columns.discipline);
    const cShare = col(m.columns.share);
    const cTier = col(m.columns.tier);
    // Day-type columns must name the program's day types (or overnight).
    const unknownDayTypes = new Set<string>();
    for (const spec of m.rates) {
      for (const k of spec.dayTypes ?? []) {
        if (k === OVERNIGHT || current.dayTypeCodes?.has(k)) continue;
        if (!unknownDayTypes.has(k)) log.push({ level: 'error', type: 'mapping', sheet: label, row: null, code: '', message: `Column ${spec.column} is mapped to day type '${k}', which is not set up in Program setup – not loaded` });
        unknownDayTypes.add(k);
      }
    }
    /** Codes seen in this sheet: final code → price and description. */
    const inSheet = new Map<string, { rate: number; description: string }>();

    // Group each coded row with the uncoded rows under it (volume tiers).
    const codePattern = m.codePattern ? new RegExp(m.codePattern) : null;
    const exclude = m.exclude ? new RegExp(m.exclude) : null;
    const groups: { rowNo: number; code: string; rows: Cell[][] }[] = [];
    let open: (typeof groups)[number] | null = null;
    for (let r = m.headerRow; r < sheet.rows.length; r++) {
      const row = sheet.rows[r]!;
      const code = text(row[cCode]);
      if (code && codePattern && !codePattern.test(code)) {
        open = null; // a heading ends the previous item's tier rows
      } else if (code) {
        open = { rowNo: r + 1, code, rows: [row] };
        groups.push(open);
      } else if (open && row.some((v) => text(v) !== '')) {
        open.rows.push(row);
      }
    }

    /** The price for a column: the first priced row of the group; later different prices are volume tiers. */
    const priceFor = (g: (typeof groups)[number], column: string) => {
      const ci = columnIndex(column);
      let first: ReturnType<typeof readPrice> = { kind: 'empty' };
      const tiers: string[] = [];
      for (const row of g.rows) {
        const p = readPrice(row[ci]);
        if (p.kind === 'number' && p.value === 0 && m.zeroMeansNotOffered) continue;
        if (p.kind === 'empty') continue;
        if (first.kind === 'empty') first = p;
        if (p.kind === 'number') tiers.push(`${cTier >= 0 && text(row[cTier]) ? `${text(row[cTier])} = ` : ''}${fmt(p.value)}`);
      }
      return { price: first, tiers };
    };

    for (const g of groups) {
      const row = g.rows[0]!;
      const rowNo = g.rowNo;
      const code = g.code;
      rowsRead++;
      if (exclude?.test(code)) {
        log.push({ level: 'info', type: 'excluded', sheet: label, row: rowNo, code, message: `${code} skipped by the mapping's exclude rule` });
        continue;
      }
      const description = cDescs.map((c) => text(row[c])).filter(Boolean).join(' – ');
      const rowUnit = (cUnit >= 0 ? text(row[cUnit]) : '') || m.defaults.unit;
      const discipline = (cDisc >= 0 ? text(row[cDisc]) : '') || m.defaults.discipline;
      const short = description.length > 60 ? `${description.slice(0, 60)}…` : description;
      // Resolve each price column, falling back to orColumn where empty.
      const consumed = new Set<string>();
      const prices = m.rates.map((spec) => {
        let p = priceFor(g, spec.column);
        if (p.price.kind === 'empty' && spec.orColumn) {
          p = priceFor(g, spec.orColumn);
          if (p.price.kind !== 'empty') consumed.add(spec.orColumn.toUpperCase());
        }
        return p;
      });
      const mainIndex = m.rates.findIndex((r) => r.suffix === '' && !r.dayTypes?.length);
      const mainPrice = mainIndex >= 0 ? prices[mainIndex]!.price : ({ kind: 'empty' } as const);
      const round = (v: number) => (mapping.roundTo === undefined ? v : Math.round(v * 10 ** mapping.roundTo) / 10 ** mapping.roundTo);

      // Day-type columns: prices for the main item by day type, not variant items.
      const dayPrices: Record<string, number> = {};
      for (const [i, spec] of m.rates.entries()) {
        if (!spec.dayTypes?.length || consumed.has(spec.column.toUpperCase())) continue;
        const { price } = prices[i]!;
        if (price.kind === 'other') {
          log.push({ level: 'warning', type: 'no_bid', sheet: label, row: rowNo, code, message: `No price: ${code} (${label}) ${spec.variant || spec.dayTypes.join('/')} – value '${price.raw}' – base price used on those days` });
          continue;
        }
        if (price.kind !== 'number' || price.value < 0) continue;
        if (spec.onlyIfDifferent && mainPrice.kind === 'number' && same(mainPrice.value, price.value)) continue;
        for (const k of spec.dayTypes) if (!unknownDayTypes.has(k)) dayPrices[k] = round(price.value);
      }
      const hasDays = Object.keys(dayPrices).length > 0;
      // A mapping with no day-type columns leaves an item's day prices as they are.
      const mapsDays = m.rates.some((r) => r.dayTypes?.length);
      if (hasDays && mainPrice.kind !== 'number') {
        log.push({ level: 'warning', type: 'invalid', sheet: label, row: rowNo, code, message: `${code} has day-type prices but no base price – not loaded` });
      }

      for (const [i, spec] of m.rates.entries()) {
        let finalCode = code + spec.suffix;
        if (spec.dayTypes?.length) continue;
        if (consumed.has(spec.column.toUpperCase())) continue;
        const days = i === mainIndex && hasDays ? dayPrices : undefined;
        const nonEmpty = (d: Record<string, number> | undefined) => (d && Object.keys(d).length ? d : undefined);
        const { price, tiers } = prices[i]!;
        if (price.kind === 'empty') continue;
        if (price.kind === 'other') {
          log.push({ level: 'warning', type: 'no_bid', sheet: label, row: rowNo, code: finalCode, message: `No bid / no price: ${finalCode} (${label}) ${short} – value '${price.raw}' – not loaded` });
          continue;
        }
        if (price.value < 0) {
          log.push({ level: 'error', type: 'invalid', sheet: label, row: rowNo, code: finalCode, message: `Negative price for ${finalCode} – not loaded` });
          continue;
        }
        if (spec.onlyIfDifferent && spec.suffix !== '' && mainPrice.kind === 'number' && same(mainPrice.value, price.value)) continue;
        const rate = round(price.value);
        if (new Set(tiers.map((t) => t.split(' = ').pop())).size > 1) {
          log.push({ level: 'info', type: 'tiers', sheet: label, row: rowNo, code: finalCode, message: `Volume tiers on ${finalCode}: ${tiers.join('; ')} – first tier loaded` });
        }

        // A code repeated within this sheet.
        const seen = inSheet.get(finalCode);
        if (seen) {
          if (same(seen.rate, rate) && seen.description === description) {
            log.push({ level: 'info', type: 'duplicate_identical', sheet: label, row: rowNo, code: finalCode, message: `${finalCode} appears twice on ${label} with the same values – loaded once` });
            continue;
          }
          if (mapping.onDuplicate === 'first') {
            log.push({ level: 'warning', type: 'duplicate_code', sheet: label, row: rowNo, code: finalCode, message: `Duplicate code ${finalCode} on ${label} ('${short}') – first row kept, this row not loaded` });
            continue;
          }
          let letter = 66; // B
          while (inSheet.has(`${finalCode}-${String.fromCharCode(letter)}`) || loaded.has(`${finalCode}-${String.fromCharCode(letter)}`)) letter++;
          const renamed = `${finalCode}-${String.fromCharCode(letter)}`;
          log.push({ level: 'warning', type: 'duplicate_code', sheet: label, row: rowNo, code: finalCode, message: `Duplicate code ${finalCode} on ${label} ('${short}') loaded as ${renamed}` });
          finalCode = renamed;
        }
        inSheet.set(finalCode, { rate, description });

        if (m.kind === 'supplier') {
          if (!current.items.has(finalCode) && !newItems.has(finalCode)) {
            log.push({ level: 'warning', type: 'unknown_item', sheet: label, row: rowNo, code: finalCode, message: `${finalCode} is not in the catalog – supplier rate not loaded` });
            continue;
          }
          const share = cShare >= 0 ? readPrice(row[cShare]) : { kind: 'empty' as const };
          const shareValue = share.kind === 'number' ? (share.value > 1 ? share.value / 100 : share.value) : 1;
          const existing = current.supplierRates.get(`${m.supplier}|${finalCode}`) ?? [];
          if (existing.length === 1 && same(existing[0]!.rate, rate) && existing[0]!.status === m.supplierStatus && same(existing[0]!.share, shareValue) && (!mapsDays || sameDays(existing[0]!.dayPrices, days))) {
            unchanged++;
            continue;
          }
          if (!current.suppliers.has(m.supplier)) newSuppliers.add(m.supplier);
          supplierRates.push({ supplier: m.supplier, code: finalCode, rate, status: m.supplierStatus, share: shareValue, replaces: existing.map((e) => e.id), ...(mapsDays ? (days ? { dayPrices: days } : {}) : nonEmpty(existing[0]?.dayPrices) ? { dayPrices: existing[0]!.dayPrices! } : {}) });
          continue;
        }

        // The same code priced on an earlier client sheet.
        const earlier = loaded.get(finalCode);
        if (earlier) {
          if (same(earlier.rate, rate)) {
            log.push({ level: 'info', type: 'same_on_cards', sheet: label, row: rowNo, code: finalCode, message: `${finalCode}: same price on ${earlier.label} and ${label} – loaded once` });
          } else {
            log.push({ level: 'warning', type: 'conflict', sheet: label, row: rowNo, code: finalCode, message: `${finalCode}: ${earlier.label} (${fmt(earlier.rate)}) vs ${label} (${fmt(rate)}) – ${earlier.label} value loaded` });
          }
          continue;
        }

        const existingItem = current.items.get(finalCode);
        if (existingItem?.side === 'Cost') {
          log.push({ level: 'error', type: 'cost_item', sheet: label, row: rowNo, code: finalCode, message: `${finalCode} is a cost-only component and cannot take a client rate – not loaded` });
          continue;
        }
        loaded.set(finalCode, { rate, label });
        if (!existingItem) {
          const item: NewItem = {
            code: finalCode,
            discipline,
            description,
            unit: spec.unit || rowUnit || 'each',
            side: m.defaults.side === 'Cost' ? 'Sell' : m.defaults.side,
            fallbackMarginKey: spec.fallbackMarginKey ?? m.defaults.fallbackMarginKey,
            variant: spec.variant || (spec.suffix ? spec.suffix.replace(/^-/, '') : 'Standard'),
            parentCode: code,
          };
          for (const rule of m.rules) {
            if (!new RegExp(rule.match).test(finalCode)) continue;
            if (rule.discipline !== undefined) item.discipline = rule.discipline;
            if (rule.unit !== undefined) item.unit = rule.unit;
            if (rule.side !== undefined && rule.side !== 'Cost') item.side = rule.side;
            if (rule.fallbackMarginKey !== undefined) item.fallbackMarginKey = rule.fallbackMarginKey;
          }
          newItems.set(finalCode, item);
        }
        const active = current.activeClient.get(finalCode);
        const proposed = current.proposedClient.get(finalCode);
        const kept = nonEmpty(current.activeClientDays?.get(finalCode));
        const withDays = mapsDays ? (days ? { dayPrices: days } : {}) : kept ? { dayPrices: kept } : {};
        const matches = (price: number | undefined, days_?: Map<string, Record<string, number>>) => price !== undefined && same(price, rate) && (!mapsDays || sameDays(days_?.get(finalCode), days));
        if (active === undefined) clientRates.set(finalCode, { code: finalCode, rate, mode: 'active', from: null, replacesProposal: null, ...withDays });
        else if (matches(active, current.activeClientDays) || matches(proposed, current.proposedClientDays)) unchanged++;
        else clientRates.set(finalCode, { code: finalCode, rate, mode: 'proposed', from: active, replacesProposal: proposed ?? null, ...withDays });
      }
    }
  }

  const rates = [...clientRates.values()];
  const count = (t: LogType) => log.filter((l) => l.type === t).length;
  return {
    newItems: [...newItems.values()],
    clientRates: rates,
    supplierRates,
    newSuppliers: [...newSuppliers],
    log,
    summary: {
      rowsRead,
      newItems: newItems.size,
      activeRates: rates.filter((r) => r.mode === 'active').length,
      proposedRates: rates.filter((r) => r.mode === 'proposed').length,
      unchanged,
      supplierRates: supplierRates.length,
      dayPriced: rates.filter((r) => r.dayPrices).length + supplierRates.filter((r) => r.dayPrices).length,
      noBids: count('no_bid'),
      duplicates: count('duplicate_code'),
      conflicts: count('conflict'),
      errors: log.filter((l) => l.level === 'error').length,
    },
  };
}
