// Plans a rate-card import: reads mapped sheets, compares them with the
// program's current catalog and rates, and returns what would change plus a
// load log. Pure: no database access, so the same plan can be previewed and
// then re-checked at commit.

import { listKey, type PricingModel, type RateCardMapping, type RentalTermsInput } from '@rolling-forecast/domain';
import { columnIndex, type Cell, type Sheet } from './workbook.js';

export interface CurrentRates {
  items: Map<string, { side: string; pricing?: string }>;
  activeClient: Map<string, number>;
  proposedClient: Map<string, number>;
  /** Live, non-expired supplier rates keyed by "supplier|code". */
  supplierRates: Map<string, { id: string; rate: number; status: string; dayPrices?: Record<string, number>; rental?: RentalTermsInput }[]>;
  suppliers: Set<string>;
  /** Supplier names as stored, by name key (capitals and end spaces ignored), so a card's spelling finds the supplier it means. */
  supplierNames?: Map<string, string>;
  /** Name keys of retired suppliers: they take no new quotes. */
  retiredSuppliers?: Set<string>;
  /** Item codes as stored, by code key (capitals and end spaces ignored). */
  itemCodes?: Map<string, string>;
  /** Code keys of the program's mixes: an item cannot take one. */
  mixCodes?: Set<string>;
  /** Day prices on the Active and Proposed client rates, by code. */
  activeClientDays?: Map<string, Record<string, number>>;
  proposedClientDays?: Map<string, Record<string, number>>;
  /** Rental periods and charges on the Active and Proposed client rates, by code. */
  activeClientRental?: Map<string, RentalTermsInput>;
  proposedClientRental?: Map<string, RentalTermsInput>;
  /** The ids of the program's day types and shifts that a rate can carry a price for. */
  dayTypeCodes?: Set<string>;
  /** The program's Units and Disciplines lists: name key (see listKey) → the value as the list spells it. */
  units?: Map<string, string>;
  disciplines?: Map<string, string>;
  /** Whether the person loading may add values to the lists. Left out, they may. */
  mayAddListValues?: boolean;
  /** Keys of the live assumptions whose purpose is Margin: the ones an item's estimated cost margin may name. */
  marginKeys?: Set<string>;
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
  | 'new_supplier'
  | 'over_invoiced'
  | 'integrity';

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
  pricing: PricingModel;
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
  /** Prices by day type or shift, from the mapping's day-type columns. */
  dayPrices?: Record<string, number>;
  /** Rental periods and charges, from the mapping's period and charge columns. */
  rental?: RentalTermsInput;
}

export interface PlannedSupplierRate {
  supplier: string;
  code: string;
  rate: number;
  status: 'Quoted' | 'Signed';
  /** Existing rows from the same supplier for the item, to mark Expired. */
  replaces: string[];
  dayPrices?: Record<string, number>;
  rental?: RentalTermsInput;
}

export interface RateCardPlan {
  newItems: NewItem[];
  clientRates: PlannedClientRate[];
  supplierRates: PlannedSupplierRate[];
  newSuppliers: string[];
  /** Units and disciplines on the new items that the program's lists don't have and that no pick settles. A commit adds them. */
  newListValues: { unit: string[]; discipline: string[] };
  /** Values the lists lack that the preview settled with a pick from the list: the file's value and the list value used. */
  pickedListValues?: { unit: { value: string; to: string }[]; discipline: { value: string; to: string }[] };
  log: LogEntry[];
  summary: {
    rowsRead: number;
    newItems: number;
    activeRates: number;
    proposedRates: number;
    unchanged: number;
    supplierRates: number;
    /** Rates loaded with day-type or shift prices. */
    dayPriced: number;
    /** Rates loaded with rental periods or charges. */
    rentalPriced: number;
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
/** Same periods (by length and price) and the same charges. */
const sameRental = (a: RentalTermsInput | undefined, b: RentalTermsInput | undefined) => {
  const pa = [...(a?.periods ?? [])].sort((x, y) => x.days - y.days);
  const pb = [...(b?.periods ?? [])].sort((x, y) => x.days - y.days);
  return (
    pa.length === pb.length &&
    pa.every((p, i) => p.days === pb[i]!.days && same(p.price, pb[i]!.price) && p.name === pb[i]!.name) &&
    same(a?.dropOff ?? 0, b?.dropOff ?? 0) &&
    same(a?.pickUp ?? 0, b?.pickUp ?? 0)
  );
};
const hasRental = (r: RentalTermsInput | undefined) => !!r && ((r.periods?.length ?? 0) > 0 || r.dropOff !== undefined || r.pickUp !== undefined);
/** A price column that loads onto the main item rather than as a variant. */
const onMain = (spec: { dayTypes?: string[]; period?: unknown; charge?: unknown }) => !!spec.dayTypes?.length || !!spec.period || !!spec.charge;
const fmt = (n: number) => String(Math.round(n * 1e6) / 1e6);

export function planRateCard(sheets: Sheet[], mapping: RateCardMapping, current: CurrentRates): RateCardPlan {
  const log: LogEntry[] = [];
  const newItems = new Map<string, NewItem>();
  const clientRates = new Map<string, PlannedClientRate>();
  const supplierRates: PlannedSupplierRate[] = [];
  const newSuppliers = new Set<string>();
  // Codes and supplier names are compared ignoring capitals: a card's spelling resolves to the one already stored, or to the first one this card uses.
  const codeSpelling = new Map(current.itemCodes ?? []);
  const supplierSpelling = new Map(current.supplierNames ?? []);
  const spelled = (known: Map<string, string>, value: string) => known.get(listKey(value)) ?? (known.set(listKey(value), value), value);
  /** Client prices taken so far across sheets: code → where from. */
  const loaded = new Map<string, { rate: number; label: string }>();
  let rowsRead = 0;
  let unchanged = 0;


  for (const m of mapping.sheets) {
    const sheet = sheets.find((s) => s.name === m.sheet && (m.file === undefined || s.file === m.file));
    const label = m.label || m.sheet;
    if (m.kind === 'supplier' && current.retiredSuppliers?.has(listKey(m.supplier))) {
      log.push({ level: 'error', type: 'mapping', sheet: label, row: null, code: '', message: `${spelled(supplierSpelling, m.supplier)} is a retired supplier. Restore it on the Suppliers tab of Rate cards to load quotes for it` });
      continue;
    }
    if (!sheet) {
      log.push({ level: 'error', type: 'missing_sheet', sheet: m.sheet, row: null, code: '', message: `Sheet '${m.sheet}' is not in ${m.file ?? 'the uploaded files'}` });
      continue;
    }
    const col = (letter: string | undefined) => (letter === undefined ? -1 : columnIndex(letter));
    const cCode = col(m.columns.code);
    const cDescs = m.columns.description.map(col);
    const cUnit = col(m.columns.unit);
    const cDisc = col(m.columns.discipline);
    const cTier = col(m.columns.tier);
    // Day-type columns must name the program's day types or shifts.
    const unknownDayTypes = new Set<string>();
    for (const spec of m.rates) {
      for (const k of spec.dayTypes ?? []) {
        if (current.dayTypeCodes?.has(k)) continue;
        if (!unknownDayTypes.has(k)) log.push({ level: 'error', type: 'mapping', sheet: label, row: null, code: '', message: `Column ${spec.column} is mapped to a day type or shift that is not set up in Program setup – not loaded` });
        unknownDayTypes.add(k);
      }
    }
    // A rental card may have hire periods and charges but no one-day price
    // column: load them onto an item with no day price of its own.
    const rates: typeof m.rates =
      m.rates.some((r) => r.suffix === '' && !onMain(r)) || !m.rates.some((r) => r.period || r.charge)
        ? m.rates
        : [{ column: '', suffix: '', variant: '', onlyIfDifferent: false }, ...m.rates];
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
      const prices = rates.map((spec) => {
        let p = priceFor(g, spec.column);
        if (p.price.kind === 'empty' && spec.orColumn) {
          p = priceFor(g, spec.orColumn);
          if (p.price.kind !== 'empty') consumed.add(spec.orColumn.toUpperCase());
        }
        return p;
      });
      const mainIndex = rates.findIndex((r) => r.suffix === '' && !onMain(r));
      const mainPrice = mainIndex >= 0 ? prices[mainIndex]!.price : ({ kind: 'empty' } as const);
      const round = (v: number) => (mapping.roundTo === undefined ? v : Math.round(v * 10 ** mapping.roundTo) / 10 ** mapping.roundTo);

      // Day-type columns: prices for the main item by day type, not variant items.
      const dayPrices: Record<string, number> = {};
      for (const [i, spec] of rates.entries()) {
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

      // Rental period and charge columns: the main item's hire periods and per-unit charges.
      const rental: RentalTermsInput = { periods: [] };
      for (const [i, spec] of rates.entries()) {
        if (!(spec.period || spec.charge) || consumed.has(spec.column.toUpperCase())) continue;
        const { price } = prices[i]!;
        const what = spec.period ? spec.period.name : spec.charge === 'dropOff' ? 'drop-off' : 'pick-up';
        if (price.kind === 'other') {
          log.push({ level: 'warning', type: 'no_bid', sheet: label, row: rowNo, code, message: `No price: ${code} (${label}) ${what} – value '${price.raw}' – not loaded` });
          continue;
        }
        if (price.kind !== 'number' || price.value < 0) continue;
        if (spec.period) rental.periods.push({ name: spec.period.name, days: spec.period.days, price: round(price.value) });
        else if (spec.charge === 'dropOff') rental.dropOff = round(price.value);
        else rental.pickUp = round(price.value);
      }
      const mapsRental = rates.some((r) => r.period || r.charge);
      const rentalLoaded = hasRental(rental) ? rental : undefined;
      // A mapping with no day-type columns leaves an item's day prices as they are.
      const mapsDays = rates.some((r) => r.dayTypes?.length);
      if (hasDays && mainPrice.kind !== 'number') {
        log.push({ level: 'warning', type: 'invalid', sheet: label, row: rowNo, code, message: `${code} has day-type prices but no base price – not loaded` });
      }

      for (const [i, spec] of rates.entries()) {
        let finalCode = spelled(codeSpelling, code + spec.suffix);
        if (onMain(spec)) continue;
        if (consumed.has(spec.column.toUpperCase())) continue;
        let days = i === mainIndex && hasDays ? dayPrices : undefined;
        // Only labor items take a price by day type or shift.
        const pricedAs = current.items.get(finalCode)?.pricing ?? (current.items.has(finalCode) ? undefined : m.defaults.pricing);
        if (days && pricedAs && pricedAs !== 'Labor') {
          log.push({ level: 'warning', type: 'invalid', sheet: label, row: rowNo, code: finalCode, message: `${finalCode} is not priced as labor, so its day-type prices were not loaded` });
          days = undefined;
        }
        const hire = i === mainIndex ? rentalLoaded : undefined;
        const nonEmpty = (d: Record<string, number> | undefined) => (d && Object.keys(d).length ? d : undefined);
        const { tiers } = prices[i]!;
        // A rental card may have no one-day price; its periods still load, with no day price.
        const price = prices[i]!.price.kind === 'empty' && hire?.periods?.length ? ({ kind: 'number', value: 0 } as const) : prices[i]!.price;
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
          const supplier = spelled(supplierSpelling, m.supplier);
          const existing = current.supplierRates.get(`${supplier}|${finalCode}`) ?? [];
          if (existing.length === 1 && same(existing[0]!.rate, rate) && existing[0]!.status === m.supplierStatus && (!mapsDays || sameDays(existing[0]!.dayPrices, days)) && (!mapsRental || sameRental(existing[0]!.rental, hire))) {
            unchanged++;
            continue;
          }
          if (!current.suppliers.has(supplier)) newSuppliers.add(supplier);
          supplierRates.push({ supplier, code: finalCode, rate, status: m.supplierStatus, replaces: existing.map((e) => e.id), ...(mapsDays ? (days ? { dayPrices: days } : {}) : nonEmpty(existing[0]?.dayPrices) ? { dayPrices: existing[0]!.dayPrices! } : {}), ...(mapsRental ? (hire ? { rental: hire } : {}) : hasRental(existing[0]?.rental) ? { rental: existing[0]!.rental! } : {}) });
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
        if (!existingItem && current.mixCodes?.has(listKey(finalCode))) {
          log.push({ level: 'error', type: 'invalid', sheet: label, row: rowNo, code: finalCode, message: `${finalCode} is the code of a mix, so an item cannot take it – not loaded` });
          continue;
        }
        loaded.set(finalCode, { rate, label });
        if (!existingItem) {
          const item: NewItem = {
            code: finalCode,
            discipline,
            description: description || finalCode,
            unit: spec.unit || rowUnit || 'each',
            side: m.defaults.side === 'Cost' ? 'Sell' : m.defaults.side,
            pricing: m.defaults.pricing ?? (mapsRental ? 'Rental' : mapsDays ? 'Labor' : 'Unit'),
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
            if (rule.pricing !== undefined) item.pricing = rule.pricing;
          }
          newItems.set(finalCode, item);
        }
        const active = current.activeClient.get(finalCode);
        const proposed = current.proposedClient.get(finalCode);
        const kept = nonEmpty(current.activeClientDays?.get(finalCode));
        const keptHire = current.activeClientRental?.get(finalCode);
        const withDays = {
          ...(mapsDays ? (days ? { dayPrices: days } : {}) : kept ? { dayPrices: kept } : {}),
          ...(mapsRental ? (hire ? { rental: hire } : {}) : hasRental(keptHire) ? { rental: keptHire! } : {}),
        };
        const matches = (price: number | undefined, days_?: Map<string, Record<string, number>>, hire_?: Map<string, RentalTermsInput>) =>
          price !== undefined && same(price, rate) && (!mapsDays || sameDays(days_?.get(finalCode), days)) && (!mapsRental || sameRental(hire_?.get(finalCode), hire));
        if (active === undefined) clientRates.set(finalCode, { code: finalCode, rate, mode: 'active', from: null, replacesProposal: null, ...withDays });
        else if (matches(active, current.activeClientDays, current.activeClientRental) || matches(proposed, current.proposedClientDays, current.proposedClientRental)) unchanged++;
        else clientRates.set(finalCode, { code: finalCode, rate, mode: 'proposed', from: active, replacesProposal: proposed ?? null, ...withDays });
      }
    }
  }

  const rates = [...clientRates.values()];
  const created = [...newItems.values()];
  // An estimated cost margin must be a live assumption whose purpose is Margin; an item that names anything else loads without one.
  if (current.marginKeys) {
    const refused = new Set<string>();
    for (const item of created) {
      if (!item.fallbackMarginKey || current.marginKeys.has(item.fallbackMarginKey)) continue;
      refused.add(item.fallbackMarginKey);
      item.fallbackMarginKey = '';
    }
    for (const key of refused) log.push({ level: 'warning', type: 'mapping', sheet: '', row: null, code: '', message: `Estimated cost margin '${key}' is not a live assumption with the purpose Margin – new items load without one` });
  }
  // A unit or discipline matches its list ignoring capitals and links to that list value, whether it came from
  // the file or from the saved layout. A value the list lacks takes the list value picked for it in the preview;
  // otherwise the commit adds it to the list, which needs the right to maintain lists.
  const settle = (list: 'unit' | 'discipline', have: Map<string, string> | undefined) => {
    const picks = mapping.listPicks?.[list] ?? {};
    const missing = new Map<string, string>();
    const picked = new Map<string, { value: string; to: string }>();
    for (const item of created) {
      const value = item[list].trim();
      if (!value) continue;
      const key = listKey(value);
      const known = have?.get(key);
      const pick = picks[key] !== undefined ? have?.get(listKey(picks[key]!)) : undefined;
      // A value the list has keeps the file's spelling here: the commit links it to the list value by its key,
      // so adding a value to the list by hand after the preview does not make the preview stale.
      if (known) continue;
      if (pick) {
        if (!picked.has(key)) picked.set(key, { value, to: pick });
        item[list] = pick;
      } else if (!missing.has(key)) missing.set(key, value);
    }
    if (current.mayAddListValues === false)
      for (const value of missing.values())
        log.push({ level: 'error', type: 'unknown_item', sheet: '', row: null, code: value, message: `${value} is not in the ${list === 'unit' ? 'Units' : 'Disciplines'} list. Pick a ${list} from the list for it, or ask someone who maintains lists to add it.` });
    return { missing: [...missing.values()], picked: [...picked.values()] };
  };
  const units = settle('unit', current.units);
  const disciplines = settle('discipline', current.disciplines);
  const newListValues = { unit: units.missing, discipline: disciplines.missing };
  const count = (t: LogType) => log.filter((l) => l.type === t).length;
  return {
    newItems: [...newItems.values()],
    clientRates: rates,
    supplierRates,
    newSuppliers: [...newSuppliers],
    newListValues,
    pickedListValues: { unit: units.picked, discipline: disciplines.picked },
    log,
    summary: {
      rowsRead,
      newItems: newItems.size,
      activeRates: rates.filter((r) => r.mode === 'active').length,
      proposedRates: rates.filter((r) => r.mode === 'proposed').length,
      unchanged,
      supplierRates: supplierRates.length,
      dayPriced: rates.filter((r) => r.dayPrices).length + supplierRates.filter((r) => r.dayPrices).length,
      rentalPriced: rates.filter((r) => r.rental).length + supplierRates.filter((r) => r.rental).length,
      noBids: count('no_bid'),
      duplicates: count('duplicate_code'),
      conflicts: count('conflict'),
      errors: log.filter((l) => l.level === 'error').length,
    },
  };
}
