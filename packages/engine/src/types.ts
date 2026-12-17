// Domain types for the forecast engine.
//
// Everything program-specific (venues, workstreams, tier bands, margins, rate
// cards) arrives as data in ProgramInput. The engine itself has no knowledge of
// any particular event.

import type { DayRateSettings, Shift } from './daytypes.js';
import type { PricingModel, RentalTerms } from './rental.js';

/** Which assumption and client-rate versions to calculate with. */
export type AssumptionSet = 'active' | 'preview';

export type Lifecycle = 'Active' | 'Proposed' | 'Superseded';
export type ClientAgreement = 'Draft' | 'Submitted' | 'Agreed';
export type SupplierRateStatus = 'Quoted' | 'Signed' | 'Expired';
export type SupplierBasis = 'Estimated' | 'Quoted' | 'Signed';
export type QuantityTier = 'Allowance' | 'Estimate' | 'Submitted' | 'Approved' | 'Actual';
/** The tiers a forecast line itself can be at. Actual is not one: the invoiced part of a line is its Actual. */
export type LineTier = 'Allowance' | 'Estimate' | 'Submitted' | 'Approved';
export const LINE_TIERS: readonly LineTier[] = ['Allowance', 'Estimate', 'Submitted', 'Approved'];
export type ItemSide = 'Sell' | 'Cost' | 'Both';
/** Expense: cost only, from cost rows; no revenue. */
export type CommercialModel = 'Rate card' | 'Fixed' | 'Expense';
/** What the client has committed to is the line's tier. The only client record is an invoice, which is an actual. */
export type CommitmentType = 'Invoice';
export type POStatus = 'Open' | 'Closed' | 'Cancelled';
export type RiskStatus = 'Open' | 'Occurred' | 'Closed';
/** Where a line's revenue comes from: its assumption while at Allowance, then its quantity rows (Rate card) or its amount (Fixed). */
export type RevenueBasis = 'Assumption' | 'Rate card' | 'Amount';

/** Low / high adjustment for one confidence tier, e.g. { low: -0.3, high: 0.25 }. */
export interface Band {
  low: number;
  high: number;
}

/**
 * Confidence bands, keyed by tier name. Unknown tier names adjust by 0.
 * `quantity` ranges every line's revenue by the line's tier: a rate-card
 * line's quantities, a Fixed line's amount, and the revenue assumption of a
 * line still at Allowance. lumpSum keys are the cost commitment tiers:
 * 'Margin assumption', 'PO issued', 'Invoiced'.
 */
export interface Bands {
  quantity: Record<string, Band>;
  clientRate: Record<string, Band>;
  supplierRate: Record<string, Band>;
  lumpSum: Record<string, Band>;
}

export interface ProgramSettings {
  name: string;
  client?: string;
  currency: string;
  /** ISO date the forecast reflects. */
  asOfDate: string;
  assumptionSet: AssumptionSet;
  contingencyBudget: number;
  /** Management reserve as a fraction of cost EAC. */
  managementReservePct: number;
  /** First phasing month, 'YYYY-MM'. */
  phasingStart: string;
  /** Number of months in the phasing window. */
  phasingMonths: number;
}

export interface Assumption {
  id: string;
  version: number;
  status: Lifecycle;
  value: number;
  driverType?: string;
  description?: string;
  unit?: string;
  confidence?: string;
  owner?: string;
}

export interface CatalogItem {
  code: string;
  discipline: string;
  description?: string;
  unit: string;
  side: ItemSide;
  minHireDays: number;
  fallbackMarginId: string;
  variant?: string;
  parentCode?: string;
  /** How the item is priced. Absent = Rental for the 'machine-day' unit, else Unit. */
  pricing?: PricingModel;
}

export interface ClientRate {
  itemCode: string;
  version: number;
  lifecycle: Lifecycle;
  agreement: ClientAgreement;
  rate: number;
  /** Prices by day type code or 'overnight', where the card gives them. The base rate covers the rest. */
  dayPrices?: Record<string, number>;
  /** Hire periods and charges, for Rental items. The base rate is the one-day price. */
  rental?: RentalTerms;
}

export interface SupplierRate {
  supplier: string;
  itemCode: string;
  status: SupplierRateStatus;
  rate: number;
  /** Prices by day type code or 'overnight', where the quote gives them. */
  dayPrices?: Record<string, number>;
  /** Hire periods and charges, for Rental items. The base rate is the one-day price. */
  rental?: RentalTerms;
}

/** One supplier's part of an assignment. */
export interface SupplierSplit {
  supplier: string;
  /** Weight of the work this supplier gets, 0–1. One supplier alone has 1; a split should total 1. */
  share: number;
}

/**
 * Who does the work. A supplier quote says only what a supplier charges; an
 * assignment says which supplier's quote costs a quantity row.
 *
 * Where it applies: one line (`lineId`), one venue (`venue`, as a line names
 * its venue), or the whole program (neither). The closest wins: the row's
 * line, then its venue, then the program.
 *
 * What it covers: one catalog item (`itemCode`), every item of one discipline
 * (`discipline`), or everything (neither). At the same place an item wins over
 * a discipline, and a discipline over everything.
 */
export interface SupplierAssignment {
  lineId?: string;
  venue?: string;
  itemCode?: string;
  discipline?: string;
  suppliers: SupplierSplit[];
}

export interface Recipe {
  clientItem: string;
  component: string;
  /** Component quantity per client unit, incl. waste. */
  factor: number;
}

export interface MixProfile {
  code: string;
  description?: string;
  unit?: string;
}

export interface MixComponent {
  mixCode: string;
  itemCode: string;
  share: number;
}

export interface PrintRow {
  lineId: string;
  /** Catalog item code or mix code. */
  code: string;
  quantity: number;
  /** Part of a revision the client has not approved yet: priced and reported, not counted in the line. */
  pending?: boolean;
}

export interface LaborRow {
  lineId: string;
  phase?: string;
  roleCode: string;
  crew: number;
  days: number;
  billable: boolean;
  /** Per-row uplift. Retired once the program has day types; ignored then. */
  uplift: number;
  /** Part of a revision the client has not approved yet: priced and reported, not counted in the line. */
  pending?: boolean;
  /** The code of one of the program's shifts: priced at the shift's rate, or the day's if higher. Left out or 'Day' is the standard shift. */
  shift?: Shift;
  /** Crew on each date, 'YYYY-MM-DD'. Splits the crew-days across day types. */
  daily?: Record<string, number>;
}

export interface EquipmentRow {
  lineId: string;
  code: string;
  units: number;
  days: number;
  /** Part of a revision the client has not approved yet: priced and reported, not counted in the line. */
  pending?: boolean;
  /** Units on site on each date, 'YYYY-MM-DD'. Rental items price one hire per unit layer from these. */
  daily?: Record<string, number>;
}

export interface ForecastLine {
  id: string;
  venue: string;
  workstream: string;
  category: string;
  subcategory: string;
  owner?: string;
  /** 'YYYY-MM' */
  startMonth: string | null;
  /** 'YYYY-MM' */
  endMonth: string | null;
  model: CommercialModel;
  revenueAssumptionId: string;
  marginAssumptionId: string;
  /**
   * How far the line has matured. At Allowance (or absent) its revenue is its
   * revenue assumption, and any quantity rows are priced but not counted. From
   * Estimate on, a rate-card line's revenue is its quantity rows and a Fixed
   * line's is its amount. Every quantity row on the line is at the line's tier.
   */
  tier?: LineTier | string;
  /** Fixed lines: the amount put to the client. Counted once the line is past Allowance. */
  amount?: number;
}

/**
 * A cost row on an Expense line: spending that doesn't come from a rate card,
 * such as travel, software or events. Cost = quantity × unit cost.
 */
export interface ExpenseRow {
  id: string;
  lineId: string;
  description: string;
  quantity: number;
  unit: string;
  /** Typed unit cost, used when no assumption is set. */
  unitCost: number;
  /** Assumption holding the unit cost (a program-wide rate). '' or absent = the typed unit cost. */
  unitCostAssumptionId?: string;
  /** How firm the cost is: Estimated, Quoted or Signed. */
  basis: SupplierBasis;
  /** 'YYYY-MM' the cost falls in. Null = spread evenly over the line's months. */
  month: string | null;
}

/** A client invoice against a line: the invoiced part of the line's revenue is Actual. */
export interface ClientCommitment {
  id: string;
  lineId: string;
  type: CommitmentType;
  amount: number;
}

export interface PurchaseOrder {
  poNumber: string;
  supplier?: string;
  lineId: string;
  status: POStatus | '';
  amount: number;
  sellValueCovered: number;
  supplierInvoiced: number;
}

export interface Risk {
  id: string;
  status: RiskStatus;
  probability: number;
  min: number;
  mostLikely: number;
  max: number;
}

export interface ContingencyDrawdown {
  riskId: string;
  lineId: string;
  amount: number;
}

export interface SnapshotLine {
  lineId: string;
  workstream: string;
  revenueEac: number;
  costEac: number;
  /** An Expense line (bridged under Expenses). */
  expense?: boolean;
  /** A team line's one-time costs (bridged under One-time team costs). */
  oneTimeCost?: number;
}

export interface ProgramInput {
  settings: ProgramSettings;
  bands: Bands;
  assumptions: Assumption[];
  catalog: CatalogItem[];
  clientRates: ClientRate[];
  supplierRates: SupplierRate[];
  /** Which supplier does which work. Absent or empty = no assignments. */
  supplierAssignments?: SupplierAssignment[];
  recipes: Recipe[];
  mixes: MixProfile[];
  mixComponents: MixComponent[];
  printRows: PrintRow[];
  laborRows: LaborRow[];
  equipmentRows: EquipmentRow[];
  lines: ForecastLine[];
  commitments: ClientCommitment[];
  purchaseOrders: PurchaseOrder[];
  risks: Risk[];
  drawdowns: ContingencyDrawdown[];
  priorSnapshot?: { lines: SnapshotLine[] };
  /** The program team plan: people engaged over a period, costed from pay. */
  team?: TeamPlan;
  /** Cost rows on Expense lines. */
  expenseRows?: ExpenseRow[];
  /** Day types, holidays and uplifts for labor rates. Absent = one rate every day. */
  dayRates?: DayRateSettings;
}

export type EmploymentType = 'Employee' | 'Contractor';

/** Inclusive date window, 'YYYY-MM-DD'. */
export interface DateWindow {
  from: string;
  to: string;
}

/**
 * One position on the program team. Headcount is planned by week; each
 * headcount-week is `daysPerWeek` working days starting on the week's first day.
 */
export interface TeamPosition {
  id: string;
  /** Workstream the position's cost and revenue report under. */
  area: string;
  title: string;
  employment: EmploymentType;
  /** Catalog item whose client rate is the charge-out day rate. '' = no charge-out rate. */
  roleCode: string;
  tier: QuantityTier | string;
  /** Employees: annual salary before benefits. */
  annualSalary: number;
  /** Contractors: cost per day. */
  dayCost: number;
  /** Assumption holding benefits as a fraction of salary. '' = none. */
  benefitsAssumptionId: string;
  /** Assumption holding the end-of-project bonus as a fraction of salary earned on the program. '' = none. */
  bonusAssumptionId: string;
  /** Month the bonus is paid, 'YYYY-MM'. Null = the month of the last day worked. */
  bonusMonth: string | null;
  /** Share of worked days charged to the client, 0–1. */
  chargedShare: number;
  /** Days inside these windows are not charged, whatever the charged share. */
  unchargedWindows: DateWindow[];
  /** Headcount per week, keyed by the week's first day 'YYYY-MM-DD'. Fractions allowed. */
  weeks: Record<string, number>;
  /**
   * Expected start for this position's open seats, when recruiting has a real
   * date. Null or absent = worked out from the plan, departures and the
   * program's time to fill.
   */
  openSeatsFrom?: string | null;
}

/** Why a person left a position. Resigned and Terminated forfeit the bonus by default. */
export type TeamEndReason = '' | 'Resigned' | 'Terminated' | 'Moved' | 'End of role';
/** Offer = accepted, start not yet confirmed. Counts as filled. */
export type TeamPersonStatus = 'Offer' | 'Confirmed';

/** A person filling one seat on a position, with their own dates and pay. */
export interface TeamPerson {
  id: string;
  positionId: string;
  name: string;
  status: TeamPersonStatus;
  /** First day on the program, 'YYYY-MM-DD'. */
  start: string;
  /** Last day, inclusive. Null = to the end of the position's plan. */
  end: string | null;
  /** Employees: annual salary. 0 = not known yet, use the position's budget. */
  annualSalary: number;
  /** Contractors: cost per day. 0 = not known yet, use the position's budget. */
  dayCost: number;
  /** Benefits as a fraction of salary, overriding the position's assumption. Null = use the assumption. */
  benefits: number | null;
  endReason: TeamEndReason;
  /** Whether the bonus is paid. Null = by end reason (forfeited on Resigned and Terminated). */
  keepBonus: boolean | null;
  /** The person this one replaced, for history. */
  replacesId?: string | null;
  /** Share of full time worked, 0–1. Absent = 1 (full time). Scales days, pay and the seats they fill. */
  fte?: number;
  /** Moved in from another position on the program: already onboarded, so one-time costs don't apply. */
  movedIn?: boolean;
}

/** How a one-time cost is worked out for each new person. */
export type TeamOneTimeBasis = 'Salary %' | 'Per person';
/** Which positions a one-time cost applies to. */
export type TeamOneTimeScope = 'Employees' | 'Contractors' | 'All' | 'Positions';

/**
 * A cost paid once for each new person in a seat, such as onboarding
 * (recruiting, visas, relocation) or IT equipment. Triggered by each person's
 * start and by each open seat forecast to be filled.
 */
export interface TeamOneTimeRule {
  id: string;
  name: string;
  basis: TeamOneTimeBasis;
  /** Assumption holding the value: a fraction of annual salary, or an amount per person. */
  assumptionId: string;
  /** Months from the start month when the cost begins (negative = before the start). */
  offsetMonths: number;
  /** Months the cost is spread over, evenly. At least 1. */
  spreadMonths: number;
  appliesTo: TeamOneTimeScope;
  /** Position ids when `appliesTo` is 'Positions'. */
  positionIds?: string[];
  /** True: every new person, replacements too. False: only a seat's first hire (not people who replace someone). */
  everyNewPerson: boolean;
}

/** A person's own amount for a one-time cost: an override of the forecast, and the actual once paid. */
export interface TeamOneTimeEntry {
  personId: string;
  ruleId: string;
  /** Replaces the rule's forecast for this person. Null = the rule's amount. */
  amount: number | null;
  /** Amount actually paid. Replaces the forecast or override. Null = not recorded. */
  actual: number | null;
  /** Month the actual was paid, 'YYYY-MM'. Null = the forecast's first month. */
  actualMonth?: string | null;
}

export interface TeamActual {
  positionId: string;
  /**
   * Set for a person's payroll actual: it replaces that person's planned cost
   * for the month. Absent = a position-level actual, replacing the whole
   * position's days and cost for the month.
   */
  personId?: string | null;
  /** 'YYYY-MM' */
  month: string;
  days: number;
  cost: number;
}

export interface TeamPlan {
  /** Working days in a headcount-week. */
  daysPerWeek: number;
  /** Working days in a year, to turn annual pay into a day cost. */
  workingDaysPerYear: number;
  positions: TeamPosition[];
  /** People filling the positions' seats. */
  people?: TeamPerson[];
  /** Weeks a seat stays empty after a departure, or after it was due and still unfilled. Default 4. */
  timeToFillWeeks?: number;
  /** Pay or timesheet actuals by position and month. A month with actuals uses them in place of the plan's cost. */
  actuals?: TeamActual[];
  /** Costs paid once per new person (onboarding, equipment). */
  oneTimeRules?: TeamOneTimeRule[];
  /** Per-person overrides and actuals for the one-time rules. */
  oneTimeEntries?: TeamOneTimeEntry[];
  /**
   * What the client has been invoiced for each workstream's team, by the
   * positions' `area`. The invoiced part of a team line's revenue is Actual;
   * the rest keeps its tiers in proportion.
   */
  invoiced?: Record<string, number>;
}
