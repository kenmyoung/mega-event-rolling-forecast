// Day types and shifts for labor rates. A program can price labor differently
// on some days (for example weekends and public holidays) and on some shifts
// (for example nights). Which days and shifts those are, and the uplifts used
// where a rate card gives no price, are program data. With none set, every day
// prices at the base rate.

/** The key of the base day type: every day no other day type claims. */
export const BASE_DAY = '';
/** The key of the overnight price on a rate, for programs that do not list their own shifts. */
export const OVERNIGHT = 'overnight';

/**
 * The shift a labor row works: the code of one of the program's shifts.
 * Empty or 'Day' is the standard shift, which prices at the day's own price.
 * 'Overnight' names the built-in overnight shift where the program lists none.
 */
export type Shift = string;
export const SHIFTS: Shift[] = ['Day', 'Overnight'];

/** A shift priced apart from the standard one. */
export interface ShiftSetting {
  /** Key used on rates and on labor rows. Not '' and not 'Day'. */
  code: string;
  name?: string;
  /** Assumptions holding the uplift used where a rate has no price for this shift. */
  clientUpliftId?: string;
  supplierUpliftId?: string;
}

export interface DayType {
  /** Key used on rates, e.g. 'sun'. Not '' and not 'overnight'. */
  code: string;
  name: string;
  /** Days of the week this type covers, 0 = Sunday … 6 = Saturday. */
  weekdays: number[];
  /** Covers the program's holidays. */
  holidays: boolean;
  /** Assumptions holding the uplift (0.5 = +50%) used where a rate has no price for this day type. */
  clientUpliftId?: string;
  supplierUpliftId?: string;
}

export interface Holiday {
  /** 'YYYY-MM-DD'. */
  date: string;
  name: string;
}

export interface DayRateSettings {
  /** In order of precedence: a day takes the first type that covers it. */
  dayTypes: DayType[];
  holidays: Holiday[];
  /**
   * The shifts priced apart from the standard one. Left out, the program has
   * the one built-in overnight shift, with the uplifts in `overnight`.
   */
  shifts?: ShiftSetting[];
  /** Uplift assumptions for the built-in overnight shift, used where a rate has no overnight price. */
  overnight?: { clientUpliftId?: string; supplierUpliftId?: string };
}

/** The program's shifts apart from the standard one. */
export function shiftsOf(s: DayRateSettings | undefined): ShiftSetting[] {
  if (s?.shifts) return s.shifts;
  return [{ code: OVERNIGHT, ...(s?.overnight?.clientUpliftId ? { clientUpliftId: s.overnight.clientUpliftId } : {}), ...(s?.overnight?.supplierUpliftId ? { supplierUpliftId: s.overnight.supplierUpliftId } : {}) }];
}

/** The price key of a row's shift, or '' for the standard shift. */
export function shiftKey(shift: Shift | undefined): string {
  if (!shift || shift === 'Day') return '';
  return shift === 'Overnight' ? OVERNIGHT : shift;
}

/** Day types are set up: day-type pricing applies and the old per-row labor uplift is retired. */
export const dayTypesActive = (s: DayRateSettings | undefined): s is DayRateSettings => !!s && s.dayTypes.length > 0;

/** Every price key a rate can carry for a program: its day types and its shifts. */
export function priceKeys(s: DayRateSettings | undefined): string[] {
  return [...(s?.dayTypes ?? []).map((d) => d.code), ...shiftsOf(s).map((x) => x.code)];
}

const weekdayOf = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** Returns a function giving the day type of an ISO date ('' = base). */
export function dayTypeResolver(s: DayRateSettings | undefined): (iso: string) => string {
  if (!dayTypesActive(s)) return () => BASE_DAY;
  const holidays = new Set(s.holidays.map((h) => h.date));
  return (iso) => {
    const wd = weekdayOf(iso);
    for (const t of s.dayTypes) if ((t.holidays && holidays.has(iso)) || t.weekdays.includes(wd)) return t.code;
    return BASE_DAY;
  };
}

/**
 * Splits a quantity (crew-days) across day types in proportion to a row's days.
 * Without days, or without day types, it all goes to the base day.
 */
export function splitByDayType(total: number, daily: Record<string, number> | undefined | null, s: DayRateSettings | undefined): Map<string, number> {
  const out = new Map<string, number>();
  const sum = daily ? Object.values(daily).reduce((a, v) => a + (v > 0 ? v : 0), 0) : 0;
  if (!dayTypesActive(s) || !daily || sum <= 0) {
    out.set(BASE_DAY, total);
    return out;
  }
  const typeOf = dayTypeResolver(s);
  for (const [day, v] of Object.entries(daily)) {
    if (!(v > 0)) continue;
    const k = typeOf(day);
    out.set(k, (out.get(k) ?? 0) + (total * v) / sum);
  }
  return out;
}

/**
 * The price for one day type and shift. A day type with no price of its own
 * uses the base. A shift other than the standard one takes the higher of the
 * day's price and the shift's price.
 */
export function priceFor(base: number, byKey: Record<string, number> | undefined, dayKey: string, shift: Shift | undefined): number {
  const day = dayKey ? (byKey?.[dayKey] ?? base) : base;
  const key = shiftKey(shift);
  if (!key) return day;
  return Math.max(day, byKey?.[key] ?? base);
}
