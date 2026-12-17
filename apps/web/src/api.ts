// Thin fetch wrapper. The dev server proxies /api to the API, so cookies work
// without CORS. Errors carry the API's message for display.

import type { AssumptionPurpose, AssumptionUseCounts, ProgramStage, ValueType } from '@rolling-forecast/domain';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Sends a file as the raw request body, as the import endpoints expect. */
export async function upload<T>(path: string, file: File): Promise<T> {
  const csv = /\.csv$/i.test(file.name);
  const type = csv ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const res = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': type }, body: file, credentials: 'same-origin' });
  return read<T>(res);
}

async function read<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = res.statusText;
    try {
      message = ((await res.json()) as { error?: string }).error ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init?.method ?? 'GET',
    headers: init?.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: 'same-origin',
  });
  return read<T>(res);
}

// ---- Response shapes used by the screens ----

export interface Me {
  id: string;
  email: string;
  displayName: string;
  isSystemAdmin: boolean;
}

export interface Band {
  tier: string;
  low: number;
  high: number;
}

export interface Program {
  id: string;
  code: string;
  name: string;
  client: string;
  /** Where the deal stands. In Pursuit all revenue reads as an assumption. */
  stage: ProgramStage;
  currency: string;
  asOfDate: string;
  /** Tier percentages, each list least firm first. Names and order are fixed. People who do not see costs get the client-side lists only. */
  bands: { quantity: Band[]; clientRate: Band[]; supplierRate?: Band[]; costCommitment?: Band[] };
  /** The roles the user holds here, and the rights those roles add up to. */
  access: { roles: { id: string; name: string }[]; capabilities: string[]; venueScoped: boolean };
  version: number;
  phasingStart: string;
  phasingMonths: number;
  /** Cost-side settings, sent only to people who see costs. */
  contingencyBudget?: number;
  managementReservePct?: number;
  drawdownApprovalThreshold?: number;
}

/** Revenue by tier, firmest first: Actual is what the client has been invoiced, the rest is at its line's tier. */
export type FirmnessKey = 'actual' | 'approved' | 'submitted' | 'estimate' | 'allowance';
export type Firmness = Record<FirmnessKey, number>;

export interface Breakdown {
  revenueEac: number;
  costEac: number;
  grossProfit: number;
  gpPct: number;
  firmness: Firmness;
  lines: number;
}

export interface Scenario {
  revenue: number;
  cost: number;
  grossProfit: number;
  gpPct: number;
  openRisk: number;
  managementReserve: number;
  riskAdjustedGp: number;
  riskAdjustedGpPct: number;
}

export interface Cockpit {
  set: 'active' | 'preview';
  asOfDate: string;
  currency: string;
  kpis: {
    revenueEac: number;
    costEac: number;
    grossProfit: number;
    gpPct: number;
    riskAdjustedGpPct: number;
    downsideGpPct: number;
    pctRevenueRateCard: number;
    pctCostCommitted: number;
  };
  atCompletion: { expected: Scenario; downside: Scenario; upside: Scenario };
  managementReservePct: number;
  stage: ProgramStage;
  firmness: Firmness;
  costLadder: { actual: number; openPO: number; signed: number; quoted: number; fallback: number };
  venues: (Breakdown & { id: string; code: string; name: string; cluster: string; isShared: boolean; /** Team plan row only: its workstreams. */ workstreams?: (Breakdown & { name: string })[] })[];
  workstreams: (Breakdown & { name: string })[];
  bridge: (import('./bridge').BridgeData & { since: { id: string; label: string; takenAt: string } }) | null;
  phasing: PhasingSeries & { timeline: PhasingSeries };
  proposals: { assumptions: number; clientRates: number };
  attention: {
    /** Rate-card items in use on quantity rows and still costed on a fallback margin. */
    itemsOnFallback: number;
    /** Their codes. Absent from older servers. */
    fallbackItems?: string[];
    /** Codes of items in use that have several quotes and no supplier assigned, and of items whose assigned supplier has no quote. */
    suppliersUnassigned?: string[];
    suppliersWithoutQuote?: string[];
    /** The program's phasing window, for the unphased item. Absent from older servers. */
    phasingPeriod?: { start: string; end: string };
    /** Rate-card lines with quantities that are not in the forecast yet, and approved lines being revised. */
    estimatesNotReady?: number;
    revisionsOpen?: number;
    linesFlagged: number;
    rowsFlagged: number;
    unphasedEac: number;
    /** Team positions with revenue but no salary or day cost. Absent from older servers. */
    teamWithoutPay?: number;
    teamEstimatedCost?: number;
    teamSeatsLate?: number;
    teamOffPlan?: number;
    oneTimeHighOverrides?: number;
    oneTimeUnpaid?: number;
    expenseNoRows?: number;
    expenseOverPlan?: number;
    overInvoicedPOs: number;
    /** Lines the client has been invoiced more on than they are worth. */
    linesInvoicedAboveRevenue: number;
    venuesWithoutOwner?: number;
    flaggedLines: { code: string; check: string }[];
  };
}

/** A line as the list returns it. Cost fields are absent for venue roles. */
export interface Line {
  id: string;
  /** Given by the app (L-001 and up); it never changes. */
  code: string;
  /** What the line is, in a few words; '' when none was given. */
  description: string;
  venueId: string;
  venue: string;
  /** Links to the Workstreams, Revenue categories and Expense categories lists, with each value's name as it is now. */
  workstreamId: string;
  workstream: string;
  /** Rate card and Fixed lines have one; an Expense line has none. */
  revenueCategoryId: string | null;
  revenueCategory: string;
  /** Expense lines have one; other lines may. */
  expenseCategoryId: string | null;
  expenseCategory: string;
  /** A person on the program's team; null = nobody yet. */
  ownerId: string | null;
  owner: string;
  /** The owner is no longer on the program's team. */
  ownerLeft: boolean;
  startMonth: string | null;
  endMonth: string | null;
  model: string;
  note: string;
  version: number;
  revenueEac: number;
  revenueBasis: string;
  rateCardRevenue: number;
  rateCardRevenueAgreed: number;
  downsideRevenue: number;
  upsideRevenue: number;
  costEac?: number;
  grossProfit?: number;
  gpPct?: number;
  committedCost?: number;
  etc?: number;
  marginSource?: string;
  /** The margin the forecast applies to revenue no purchase order covers yet. */
  marginUncommitted?: number;
  check?: string;
  rateCardCost?: number;
  downsideCost?: number;
  upsideCost?: number;
  assumedRevenue?: number;
  supplierInvoiced?: number;
  /** What the client has been invoiced: the line's Actual. */
  clientInvoiced?: number;
  /** Where the line is on its path: Allowance, Estimate, Submitted or Approved. An Expense line stays at Allowance. */
  tier: LineTier;
  /** Open while an approved line is being changed: 'draft' until it goes back to the client, then 'submitted'. */
  revision: 'draft' | 'submitted' | null;
  tierAt?: string | null;
  /** A Fixed line's amount, and while it is revised the amount the client approved. */
  amount: number | null;
  approvedAmount: number | null;
  /** The line is submitted and approved with its venue's plan, not on its own. */
  onPlan?: boolean;
  /** The line's revenue range at its tier. */
  revenueLow?: number;
  revenueHigh?: number;
  /** Quantity rows priced but not in the forecast: the estimate is not ready, or they are a revision not yet approved. */
  uncountedRevenue?: number;
  uncountedCost?: number;
}

export type LineTier = 'Allowance' | 'Estimate' | 'Submitted' | 'Approved';
export type LineStep = 'ready' | 'unready' | 'submit' | 'approve' | 'revise';

/** A quantity row's shape, from the pricing model of its item: a Labor item, a Rental item, or anything priced per unit (a mix included). */
export type RowShape = 'labor' | 'rental' | 'quantity';

export interface LineRow {
  id: string;
  shape: RowShape;
  /** The catalog item or the mix the row is for: one of the two. Both null only on an old row whose code matched nothing. */
  itemId: string | null;
  mixId: string | null;
  code: string;
  /** False for an old row whose code matched nothing in the catalog: it is not priced until it is given an item. */
  inCatalog: boolean;
  /** The item's pricing model; null for a mix. */
  pricing: PricingModel | null;
  /** The item's discipline from the Disciplines list, '' where it has none. */
  itemDiscipline: string;
  description: string;
  unit: string;
  tier: string;
  note: string;
  quantity?: number;
  crew?: number;
  units?: number;
  days?: number;
  /** Labor: the phase the row shows, its window's when it is on one, else its own from the Phases list. */
  phase?: string;
  /** Labor with no window: the row's own phase, a value of the Phases list. */
  phaseId?: string | null;
  /** Labor: the window at the venue the row is placed on. Null = days not set. */
  windowId?: string | null;
  billable?: boolean;
  /** No longer entered: above zero only on a row from before, where it can be cleared. */
  uplift?: number;
  /** Labor: the shift worked, one of the program's shifts. */
  shiftId?: string | null;
  /** Labor priced by day type ('' = base day): crew-days and prices. Present only when some days price differently. */
  dayMix?: { dayType: string; quantity: number; clientRate: number; costRate?: number }[];
  /** Rental rows: unit-days charged and the hire periods and charges on each side (cost side only for roles that see costs). */
  rental?: { unitDays: number; client: RentalHire; cost?: RentalHire };
  /** Labor and rental rows planned by day: ISO date → people or units. Null until days are entered. */
  daily?: Record<string, number> | null;
  billableQuantity: number;
  clientRate: number;
  clientStatus: string;
  revenue: number;
  downsideRevenue: number;
  upsideRevenue: number;
  /** While the row's line is revised: what the client approved for this row, null for a row added in the revision. */
  approvedRevenue?: number | null;
  costRate?: number;
  supplierBasis?: string;
  cost?: number;
  check?: string;
  /** Who the row is costed from, how that was decided, and what is wrong with it, if anything. For roles that see costs. */
  suppliers?: string[];
  costedVia?: CostedVia;
  supplyFlag?: string;
}

export interface LineDetail extends Line {
  revenueAssumptionKey?: string;
  marginAssumptionKey?: string;
  planStatus: PlanStatus;
  /** The steps this person can take on the line now. */
  steps: { step: LineStep; label: string }[];
  /** At Allowance: why the estimate cannot be marked ready yet, or null when it can. */
  readyProblem: string | null;
  /** Why the quantity rows or the amount cannot be changed now, or null when they can. */
  locked: string | null;
  /** While a rate-card line is revised: how many approved rows are kept, and how many of them the revision removes. */
  revisionRows?: { approved: number; removed: number };
  rows: (LineRow & { version: number })[];
  /** Expense lines only, costs.view only. */
  expenseRows?: ExpenseRow[];
  /** Purchase orders on the line that are with a supplier its rows are not costed from. For roles that see costs. */
  orderNotes?: string[];
}

/** A cost row on an Expense line. */
export interface ExpenseRow {
  id: string;
  description: string;
  quantity: number;
  /** A value of the Units list, or none. */
  unitId: string | null;
  unit: string;
  unitCost: number;
  unitCostAssumptionKey: string;
  /** Fallback (shown as Estimate), Quoted or Signed. */
  basis: 'Estimated' | 'Quoted' | 'Signed';
  month: string | null;
  note: string;
  version: number;
  /** The unit cost used: from the assumption when set. */
  appliedUnitCost: number;
  cost: number;
  downsideCost: number;
  upsideCost: number;
}

export interface ReferenceItem {
  id: string;
  list: string;
  value: string;
  sortOrder: number;
  /** Retired values leave the pickers and stay on the records that have them. */
  retired: boolean;
  version: number;
  /** Only when usage is asked for: how many records hold the value, and in words. */
  uses?: number;
  usedBy?: string;
}

export interface Member {
  userId: string;
  displayName: string;
  email: string;
  roleId: string;
  /** The role's name, for display. */
  role: string;
}

/** A program role: a name the program chose, the rights it holds and which venues they reach. */
export interface RoleRow {
  id: string;
  name: string;
  venueAccess: 'all' | 'assigned';
  rights: string[];
  sortOrder: number;
  version: number;
  /** How many people hold it. */
  members: number;
}
export interface RolesView {
  canManage: boolean;
  roles: RoleRow[];
}

export interface Person {
  id: string;
  email: string;
  displayName: string;
}

/** How an item is priced: Labor (day-type prices), Rental (hire periods and charges) or Unit. */
export type PricingModel = 'Labor' | 'Rental' | 'Unit';

/** Rental items: periods longer than a day, and drop-off / pick-up per unit. The rate is the one-day price. */
export interface RentalTerms {
  periods?: { name: string; days: number; price: number }[];
  dropOff?: number;
  pickUp?: number;
  /** Shortest hire this side charges for; absent = the item's minimum hire. */
  minHireDays?: number;
}

export interface RentalHire {
  hire: number;
  charges: number;
  /** Periods used, summed over the row's hires: count × name (days, price). */
  mix: { name: string; days: number; price: number; count: number }[];
}

export interface RateVersionRef {
  id: string;
  version: number;
  agreement: string;
  rate: number;
  /** Prices by day type code or 'overnight', as entered on the card. */
  dayPrices?: Record<string, number>;
  rental?: RentalTerms;
}

export interface CatalogItem {
  id: string;
  code: string;
  /** The value of the Disciplines list the item links to, and its name now. */
  disciplineId: string | null;
  discipline: string;
  description: string;
  /** The value of the Units list the item links to, and its name now. */
  unitId: string | null;
  unit: string;
  side: string;
  pricing: PricingModel;
  minHireDays: number;
  variant: string;
  /** The item this one is a variant of, and that item's code now. */
  parentId: string | null;
  parentCode: string;
  /** A retired item is not offered for new records and keeps pricing the ones that have it. */
  retired: boolean;
  version: number;
  /** For people who maintain the catalog: how many records use the item, in words, and how many of them are quantity rows or team positions. */
  uses?: number;
  usedBy?: string;
  rowUses?: number;
  clientRate: number;
  clientAgreement: string;
  /** Client price by day type or shift id where it differs from the base (card price or program uplift). */
  clientDay?: Record<string, number>;
  active: RateVersionRef | null;
  proposed: RateVersionRef | null;
  /** Cost-side fields, for roles that see costs. */
  fallbackMarginKey?: string;
  fallbackMargin?: number;
  supplierRate?: number;
  supplierBasis?: string;
  /** Who the item is costed from as the whole program's assignments have it, and how that was decided. A row with an assignment on its venue or line can differ. */
  costedFrom?: string[];
  costedVia?: CostedVia;
  recipeRows?: number;
  recipeCost?: number;
  cost?: number;
  costDay?: Record<string, number>;
  costBasis?: string;
  impliedMargin?: number | null;
  check?: string;
}

export interface ClientRateVersion {
  id: string;
  version: number;
  lifecycle: string;
  agreement: string;
  rate: number;
  dayPrices: Record<string, number>;
  rental?: RentalTerms;
  changeId: string | null;
  createdAt: string;
}

export interface Supplier {
  id: string;
  name: string;
  description: string;
  address: string;
  /** A retired supplier is not offered for new quotes or purchase orders and keeps the ones it has. */
  retired: boolean;
  /** How many quotes it has, expired ones included. */
  quotes: number;
  /** How many purchase orders link to it. */
  orders: number;
  /** How many supplier assignments name it. */
  assignments: number;
  version: number;
}

/**
 * How a row's or an item's supplier was decided: an assignment on the line,
 * for the venue or for the whole program; the item's one quote; its dearest
 * quote because it has several and nobody is assigned; no quote at all; or
 * several of these, for a mix.
 */
export type CostedVia = 'line' | 'venue' | 'program' | 'quote' | 'dearest' | 'none' | 'several';

/** Who does the work: where it applies, what it covers and the supplier, or the split of suppliers, that gets it. */
export interface SupplierAssignment {
  id: string;
  version: number;
  place: 'program' | 'venue' | 'line';
  venue: { id: string; code: string; name: string } | null;
  line: { id: string; code: string; description: string; venueId: string } | null;
  cover: 'everything' | 'discipline' | 'item';
  item: { id: string; code: string; description: string } | null;
  discipline: { id: string; name: string } | null;
  /** Shares are fractions that add up to 1. */
  suppliers: { supplierId: string; supplier: string; retired: boolean; share: number }[];
  /** For an assignment that names an item: its suppliers with no live quote for that item. */
  withoutQuote: string[];
}

export interface SupplierRate {
  id: string;
  supplierId: string;
  supplier: string;
  itemId: string;
  itemCode: string;
  status: 'Quoted' | 'Signed' | 'Expired';
  rate: number;
  dayPrices: Record<string, number>;
  rental?: RentalTerms;
  reference: string;
  version: number;
}

export interface RateChange {
  id: string;
  kind: string;
  note: string;
  itemCount: number;
  createdAt: string;
}

export interface MixProfile {
  id: string;
  code: string;
  description: string;
  unit: string;
  clientRate?: number;
  /** A retired mix is not offered for new rows. */
  retired?: boolean;
}

export interface AssumptionVersion {
  id: string;
  versionNo: number;
  status: string;
  value: number;
  /** Why the value was set or changed. */
  note: string;
  updatedAt: string;
  updatedBy: string | null;
  updatedByName?: string;
}

/** One assumption: what it is, its live versions and what uses it. */
export interface AssumptionRow {
  id: string;
  /** Given by the app and never changed. */
  key: string;
  description: string;
  purpose: AssumptionPurpose;
  valueType: ValueType;
  /** How the value reads: "%" for a percentage, the program's currency for money, nothing for a number. */
  unit: string;
  /** What a money or number value is per: a value of the Units list. */
  per: { id: string; name: string } | null;
  owner: { id: string; name: string; onTeam: boolean } | null;
  active: AssumptionVersion | null;
  proposed: AssumptionVersion | null;
  change: number | null;
  /** Only with ?include=retired: the retired version, when the assumption has no active or proposed one. */
  retired?: AssumptionVersion | null;
  uses: AssumptionUseCounts;
  /** Uses its purpose does not cover, in words; empty for anything added since purposes. */
  misused: string;
}

/** A change to an assumption that made no new version: details edited, retired, restored. */
export interface AssumptionEvent {
  id: number;
  at: string;
  by: string;
  versionNo: number | null;
  kind: 'details' | 'retire' | 'reactivate';
  note: string;
  before: Record<string, string>;
  after: Record<string, string>;
}

export interface ImpactFigures {
  revenueEac: number;
  grossProfit: number;
  gpPct: number;
  downsideGrossProfit: number;
  downsideGpPct: number;
}

export interface AssumptionImpact {
  selected: string[];
  active: ImpactFigures;
  preview: ImpactFigures;
  delta: ImpactFigures;
  perKey: Record<string, ImpactFigures>;
  usedBy: Record<string, AssumptionUseCounts>;
}

export interface AssumptionHistory extends AssumptionVersion {
  discarded: boolean;
  discardReason: string | null;
  createdAt: string;
}

// ---- Venue plans ----

export type PlanStatus = 'draft' | 'submitted' | 'signed_off';

export interface VenueWindow {
  id: string;
  /** The window's own name. */
  label: string;
  /** Its phase, from the Phases list; null for a window that is information only. */
  phaseId: string | null;
  phase: string;
  start: string;
  end: string;
  /** Labor rows placed on it. */
  rows?: number;
}

export interface Venue {
  id: string;
  code: string;
  name: string;
  clusterId: string | null;
  cluster: string;
  ownerId: string | null;
  installManagerId: string | null;
  addressLine1: string;
  addressLine2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  windows: VenueWindow[];
  windowsUpdatedAt: string | null;
  /** The venue's kind: true for the program-wide venue. */
  isShared: boolean;
  retired: boolean;
  /** Forecast lines at the venue. */
  lines: number;
  planStatus: PlanStatus;
  planVersion: number;
  planStatusAt: string | null;
  version: number;
}

export interface PhaseWindowView {
  key: string;
  label: string;
  phaseId: string | null;
  phase: string;
  start: string;
  end: string;
  days: number;
}

export interface PlanRow extends LineRow {
  version: number;
  lineId: string;
  lineCode: string;
  /** Labor and rental rows: the days entered, or the assumed front-loaded spread; null when there is no window to spread from. */
  byDay?: Record<string, number> | null;
  spreadAssumed?: boolean;
}

export interface VenuePlan {
  venue: Venue & { planStatusByName: string | null; ownerName: string | null; installManagerName: string | null };
  tiers: { submitted: string; signedOff: string } | null;
  /** The venue's windows in the team's order, with their length in days. */
  windows: PhaseWindowView[];
  canEditDetails: boolean;
  windowsChangedSinceSignOff: boolean;
  canEdit: boolean;
  canEditDays: boolean;
  canChangeStatus: boolean;
  /** False for the program-wide venue: its lines are submitted and approved one by one. */
  hasPlan?: boolean;
  lines: {
    id: string; code: string; description: string; workstream: string; category: string; version: number;
    tier: LineTier; revision: 'draft' | 'submitted' | null; rows: number;
    /** The line has quantities but its estimate is not marked ready, so they are not in the forecast and the plan cannot go to the client. */
    notReady: boolean;
    canMarkReady: boolean;
    /** The client's approval holds the line's quantities. */
    locked: boolean;
  }[];
  rows: PlanRow[];
}

// ---- Day types and holidays ----

/** A labor day type. One with no id has not been saved yet. */
export interface DayTypeSetting {
  id?: string;
  name: string;
  weekdays: number[];
  holidays: boolean;
  /** Keys of Labor uplift assumptions. */
  clientUpliftId?: string;
  supplierUpliftId?: string;
  /** A retired day type covers nothing; the prices rates hold for it are kept. */
  retired: boolean;
  /** Rates that hold a price for it. With any, it can be retired but not removed. */
  prices?: number;
}

/** A shift a labor row can be worked on. One with no id has not been saved yet. */
export interface ShiftSetting {
  id?: string;
  name: string;
  /** The standard shift prices at the day's own price. */
  standard?: boolean;
  clientUpliftId?: string;
  supplierUpliftId?: string;
  /** A retired shift is not offered for new rows; rows already on it keep it. */
  retired: boolean;
  prices?: number;
  /** Labor rows on it. */
  rows?: number;
}

export interface DayRates {
  dayTypes: DayTypeSetting[];
  holidays: { date: string; name: string }[];
  shifts: ShiftSetting[];
}

export interface DayRatesView {
  dayRates: DayRates;
  version: number;
  canEdit: boolean;
}

// ---- Snapshots ----

export interface Snapshot {
  id: string;
  label: string;
  kind: 'manual' | 'month_end';
  period: string | null;
  takenAt: string;
  takenByName: string | null;
  revenueEac: number;
  costEac: number;
  grossProfit: number;
}

export type CompareLevel = 'program' | 'venue' | 'workstream' | 'line';

/** What the integrity check (pnpm db:check) found. */
export interface IntegrityReport {
  checkedAt: string;
  total: number;
  findings: { key: string; label: string; count: number; examples: { table: string; id: string }[] }[];
}

export interface CompareResult {
  from: { id: string; label: string; takenAt: string | null };
  to: { id: string; label: string; takenAt: string | null };
  level: CompareLevel;
  rows: {
    key: string;
    name?: string;
    status: 'both' | 'added' | 'removed';
    from: { revenue: number; cost: number; gp: number };
    to: { revenue: number; cost: number; gp: number };
    delta: { revenue: number; cost: number; gp: number };
  }[];
  bridge: import('./bridge').BridgeData;
  /** link: workstreams and venues matched by link and shown by today's names. name: one side is a snapshot from before links were kept. */
  matchedBy?: 'link' | 'name';
}

// ---- Risk and contingency ----

export interface RiskRow {
  id: string;
  code: string;
  title: string;
  status: 'Open' | 'Occurred' | 'Closed';
  probability: number;
  min: number;
  mostLikely: number;
  max: number;
  /** A person on the program's team; null = nobody. */
  ownerId: string | null;
  owner: string;
  /** The owner is no longer on the program's team. */
  ownerLeft: boolean;
  lineId: string | null;
  lineCode: string | null;
  trigger: string;
  response: string;
  version: number;
  pert: number;
  expected: number;
  drawn: number;
  pending: number;
}

export interface Drawdown {
  id: string;
  /** Given by the app (D-001 and up). */
  number: string;
  riskId: string;
  riskCode: string;
  riskTitle: string;
  lineId: string;
  lineCode: string;
  amount: number;
  date: string;
  note: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  version: number;
  requestedByName: string;
  decidedByName: string;
  decidedAt: string | null;
  decisionNote: string;
  canDecide: boolean;
}

export interface Contingency {
  currency: string;
  budget: number;
  drawn: number;
  remaining: number;
  requiredForOpenRisks: number;
  surplus: number;
  openRisks: number;
  approvalThreshold: number;
  pendingAmount: number;
  pendingCount: number;
  exposure: { expected: number; downside: number; upside: number };
  managementReserve: number;
  grossProfit: number;
  riskAdjustedGp: number;
  riskAdjustedGpPct: number;
}

// ---- File imports ----

export type ImportKind = 'rate_card' | 'purchase_orders' | 'supplier_invoices' | 'client_commitments' | 'expense_rows' | 'one_time_costs';
export type ImportStatus = 'uploaded' | 'previewed' | 'committed' | 'discarded';
export type Cell = string | number | boolean | null;

export interface ImportSummary {
  id: string;
  kind: ImportKind;
  fileName: string;
  status: ImportStatus;
  version: number;
  createdAt: string;
  createdBy: string;
  summary: Record<string, number> | null;
  changeId: string | null;
}

export interface SheetInfo {
  file: string;
  name: string;
  rowCount: number;
  headerRow: number;
  columns: { letter: string; heading: string }[];
  sample: Cell[][];
  /** The first rows of the sheet as they are. */
  top?: Cell[][];
  /** Laid out as a rate-card upload template (rate cards only). */
  template?: boolean;
}

export interface RecordField {
  field: string;
  type: 'text' | 'amount' | 'date' | 'line' | 'po' | 'choice';
  required: boolean;
  choices: string[] | null;
}

export interface LogEntry {
  level: 'info' | 'warning' | 'error';
  type: string;
  sheet: string;
  row: number | null;
  code: string;
  message: string;
}

export interface RecordMapping {
  kind?: ImportKind;
  sheet: string;
  file?: string;
  headerRow: number;
  columns: Record<string, string>;
  defaults: Record<string, string | number>;
  note?: string;
}

export interface ImportDetail extends ImportSummary {
  sheets: SheetInfo[];
  fields?: RecordField[];
  mapping: unknown;
  log?: LogEntry[];
  records?: { key: string; action: 'create' | 'update'; fields: Record<string, Cell>; changed: string[]; before: Record<string, Cell>; row: number }[];
  newItems?: { code: string; description: string; unit: string; discipline: string; pricing?: PricingModel }[];
  clientRates?: { code: string; rate: number; mode: 'active' | 'proposed'; from: number | null; dayPrices?: Record<string, number>; rental?: RentalTerms }[];
  supplierRates?: { supplier: string; code: string; rate: number; status: string; replaces: number; dayPrices?: Record<string, number>; rental?: RentalTerms }[];
  newSuppliers?: string[];
  /** Units and disciplines the file names that the program's lists do not have and no pick settles. Committing adds them. */
  newListValues?: { unit: string[]; discipline: string[] };
  /** Values the lists lack that a pick from the list settles: the file's value and the list value used. */
  pickedListValues?: { unit: { value: string; to: string }[]; discipline: { value: string; to: string }[] };
  /** The lists' live values, offered for a value the lists lack, and whether the person may add one instead. */
  listChoices?: { unit: string[]; discipline: string[] };
  canAddListValues?: boolean;
  /** The program's day types, for rate-card price columns. */
  dayTypes?: { code: string; name: string }[];
}

// ---- Commitments, purchase orders and invoices ----

/** A client invoice: on a forecast line, or on a workstream's team. */
export interface Commitment {
  id: string;
  reference: string;
  lineId: string | null;
  /** '' on a team. */
  lineCode: string;
  teamId: string | null;
  /** The team's workstream, or '' on a line. */
  team: string;
  amount: number;
  date: string | null;
  note: string;
  version: number;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  amount: number;
  invoicedOn: string | null;
  note: string;
  version: number;
}

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  /** What the order buys, in a few words; '' when none was given. */
  description: string;
  /** The supplier record; null only on an order from before orders linked to suppliers that named none. */
  supplierId: string | null;
  /** The supplier's name as it is now. */
  supplier: string;
  supplierRetired: boolean;
  lineId: string;
  lineCode: string;
  status: 'Open' | 'Closed' | 'Cancelled';
  amount: number;
  sellValueCovered: number;
  issuedOn: string | null;
  note: string;
  version: number;
  invoiced: number;
  remaining: number;
  overInvoiced: boolean;
  invoices?: Invoice[];
}

// ------------------------------------------------------------------ team plan

export interface TeamMonth {
  days: number;
  chargedDays: number;
  /** Charged days from open seats not yet filled. */
  unfilledChargedDays?: number;
  revenue: number;
  /** pay.view only. */
  cost?: number;
  actual?: boolean;
}

export interface TeamPosition {
  id: string;
  /** Given by the app: P-001 and up. */
  code: string;
  /** A value of the Workstreams list. */
  workstreamId: string;
  /** The workstream's name as it is now. */
  area: string;
  title: string;
  employment: 'Employee' | 'Contractor';
  /** The charge-out role: a catalog item priced as Labor, or none. */
  roleItemId: string | null;
  /** The role item's code now, or a code from before roles were links. */
  roleCode: string;
  /** False for a code from before roles were links that names no item: it earns nothing. */
  roleInCatalog: boolean;
  /** The workstream team's tier. */
  tier: string;
  /** Added while the team's revision is open: costs money, earns nothing until the client approves. */
  pending: boolean;
  benefitsAssumptionKey: string;
  bonusAssumptionKey: string;
  bonusMonth: string | null;
  chargedShare: number;
  unchargedWindows: { from: string; to: string }[];
  weeks: Record<string, number>;
  note: string;
  version: number;
  days: number;
  chargedDays: number;
  clientRate: number;
  clientStatus: string;
  revenue: number;
  firstDay: string | null;
  lastDay: string | null;
  check: string;
  /** No pay figures yet: cost is estimated from the role's client rate at its fallback margin. */
  costEstimated?: boolean;
  estimateMargin?: number;
  months: Record<string, TeamMonth>;
  earnedRevenue: number;
  firmRevenue: number;
  unfilledRevenue: number;
  gapDays: number;
  gapRevenue: number;
  unbilledDays: number;
  unbilledSpans: TeamUnbilledSpan[];
  openSeatsFrom: string | null;
  seats: TeamSeats | null;
  opening: TeamOpening | null;
  /** team.people.view only. */
  people?: TeamPerson[];
  /** pay.view only. */
  annualSalary?: number;
  dayCost?: number;
  loadedDayCost?: number;
  bonus?: number;
  paidBonusMonth?: string | null;
  cost?: number;
  actualCost?: number;
  oneTimeCost?: number;
  openSeatHires?: TeamOpenSeatHire[];
}

/** One rule's one-time cost for a person or a forecast open seat. pay.view only. */
export interface TeamOneTimeCost {
  ruleId: string;
  name: string;
  forecast: number;
  override: number | null;
  actual: number | null;
  amount: number;
  months: Record<string, number>;
  /** Salary used is the position's budget (pay not entered) or an estimate. */
  budget: boolean;
}

/** An open seat forecast to be filled by a new person. pay.view only. */
export interface TeamOpenSeatHire {
  start: string;
  replacement: boolean;
  oneTime: TeamOneTimeCost[];
}

export type TeamOneTimeBasis = 'Salary %' | 'Per person';
export type TeamOneTimeScope = 'Employees' | 'Contractors' | 'All' | 'Positions';

export interface TeamOneTimeRule {
  id: string;
  name: string;
  basis: TeamOneTimeBasis;
  assumptionKey: string;
  offsetMonths: number;
  spreadMonths: number;
  appliesTo: TeamOneTimeScope;
  positionIds: string[];
  everyNewPerson: boolean;
  note: string;
  version: number;
  total: number;
  people: number;
  openSeats: number;
}

export interface TeamUnbilledSpan {
  from: string;
  to: string;
  days: number;
  /** unplanned = no planned headcount those days; over = more people than seats. */
  kind: 'unplanned' | 'over';
}

export interface TeamSeats {
  day: string | null;
  planned: number;
  filled: number;
  offers: number;
  open: number;
  gap: number;
}

export interface TeamOpening {
  seats: number;
  neededFrom: string;
  expectedFrom: string | null;
  late: boolean;
  /** costs.view only. */
  weeklyRevenuePerSeat?: number;
}

export type TeamEndReason = '' | 'Resigned' | 'Terminated' | 'Moved' | 'End of role';

export interface TeamPerson {
  id: string;
  positionId: string;
  name: string;
  status: 'Offer' | 'Confirmed';
  startDate: string;
  endDate: string | null;
  /** The last day used: their end date, else the end of the plan. */
  lastDay: string | null;
  endReason: TeamEndReason;
  replacesId: string | null;
  /** The record on the position this person was moved from. */
  movedFromId: string | null;
  note: string;
  version: number;
  days: number;
  chargedDays: number;
  unbilledDays: number;
  /** Share of full time, 0–1. */
  fte: number;
  /** Moved in from another position: no one-time costs. */
  movedIn: boolean;
  /** pay.view only. */
  oneTime?: TeamOneTimeCost[];
  oneTimeCost?: number;
  annualSalary?: number;
  dayCost?: number;
  benefits?: number | null;
  keepBonus?: boolean | null;
  payKnown?: boolean;
  loadedDayCost?: number;
  bonus?: number;
  cost?: number;
  actualCost?: number;
}

/** A position as the staffing view shows it: no rates, revenue or margin. */
export interface StaffingPosition {
  id: string;
  code: string;
  workstreamId: string;
  area: string;
  title: string;
  employment: 'Employee' | 'Contractor';
  weeks: Record<string, number>;
  openSeatsFrom: string | null;
  version: number;
  seats: TeamSeats | null;
  opening: TeamOpening | null;
  gapDays: number;
  unbilledDays: number;
  unbilledSpans: TeamUnbilledSpan[];
  firstDay: string | null;
  lastDay: string | null;
  people: TeamPerson[];
  /** pay.view only. */
  annualSalary?: number;
  dayCost?: number;
  loadedDayCost?: number;
  costEstimated?: boolean;
  openSeatHires?: TeamOpenSeatHire[];
}

export interface TeamOpeningRow extends TeamOpening {
  positionId: string;
  code: string;
  title: string;
  area: string;
  annualSalary?: number;
  dayCost?: number;
  employment?: 'Employee' | 'Contractor';
}

export interface TeamStaffing {
  asOfDate: string;
  currency: string;
  timeToFillWeeks: number;
  canStaff: boolean;
  canManage: boolean;
  canSeePay: boolean;
  oneTimeRules: { id: string; name: string; basis: TeamOneTimeBasis }[];
  positions: StaffingPosition[];
  openings: TeamOpeningRow[];
}

export interface TeamPlan {
  set: 'active' | 'preview';
  currency: string;
  settings: { daysPerWeek: number; workingDaysPerYear: number; timeToFillWeeks: number; version: number };
  asOfDate: string;
  canManage: boolean;
  canStaff: boolean;
  canSeePeople: boolean;
  canSeePay: boolean;
  /** May add values to the Workstreams list (from a staffing sheet). */
  canAddWorkstreams: boolean;
  positions: TeamPosition[];
  areas: TeamArea[];
  oneTime: {
    rules: TeamOneTimeRule[];
    /** area → month → rule id → amount */
    byArea: Record<string, Record<string, Record<string, number>>>;
    actual: number;
  };
  totals: {
    positions: number; days: number; chargedDays: number; revenue: number; cost: number; grossProfit: number; uncharged?: number; estimatedCost?: number; withoutPay?: number;
    earnedRevenue: number; firmRevenue: number; unfilledRevenue: number; gapRevenue: number; seatsLate: number; offPlan: number; oneTimeCost: number;
    invoiced: number;
  };
}

export type TeamStep = 'ready' | 'unready' | 'submit' | 'approve' | 'revise';

/** A workstream's team on the plan: its tier, the steps the reader may take, and its figures. */
export interface TeamArea {
  area: string;
  workstreamId: string;
  teamId: string | null;
  tier: string;
  revision: 'draft' | 'submitted' | null;
  version: number;
  steps: { step: TeamStep; label: string }[];
  /** Why what the client approved can't change now, or null. */
  locked: string | null;
  /** With the client or approved: its positions stay in this workstream. */
  held: boolean;
  invoiced: number;
  invoicedAboveRevenue: boolean;
  revActual: number;
  positions: number;
  days: number;
  chargedDays: number;
  revenue: number;
  cost?: number;
  grossProfit?: number;
}

/** A staffing sheet's workstream matched to the Workstreams list; id null = no live match. */
export interface SheetWorkstream {
  name: string;
  id: string | null;
  retired: boolean;
}

export interface TeamActual {
  id: string;
  positionId: string;
  personId: string | null;
  person: string | null;
  code: string;
  title: string;
  month: string;
  days: number;
  cost: number;
  source: string;
  version: number;
}

export interface SheetPosition {
  row: number;
  area: string;
  title: string;
  sheetRate: number | null;
  sheetDays: number | null;
  weeks: Record<string, number>;
  headcountWeeks: number;
  excluded: boolean;
  warning: string;
}

export interface TeamSheet {
  sheet: string;
  weekColumns: number;
  firstWeek: string | null;
  lastWeek: string | null;
  positions: SheetPosition[];
  problem?: string;
}

export interface PhasingSeries {
  months: string[];
  revenue: number[];
  cost: number[];
  unphasedRevenue: number;
  unphasedCost: number;
}
