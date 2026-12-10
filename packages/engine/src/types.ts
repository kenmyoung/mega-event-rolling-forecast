// Domain types for the forecast engine.
//
// Everything program-specific (venues, workstreams, tier bands, margins, rate
// cards) arrives as data in ProgramInput. The engine itself has no knowledge of
// any particular event.

/** Which assumption and client-rate versions to calculate with. */
export type AssumptionSet = 'active' | 'preview';

export type Lifecycle = 'Active' | 'Proposed' | 'Superseded';
export type ClientAgreement = 'Proposed' | 'Submitted' | 'Agreed';
export type SupplierRateStatus = 'Quoted' | 'Signed' | 'Expired';
export type SupplierBasis = 'Fallback' | 'Quoted' | 'Signed';
export type QuantityTier = 'Allowance' | 'Design estimate' | 'Approved' | 'Actual';
export type ItemSide = 'Sell' | 'Cost' | 'Both';
export type CommercialModel = 'Rate card' | 'Fixed';
export type CommitmentType = 'Budget Approved' | 'Fixed Contract' | 'CO Approved' | 'CO Pending' | 'Invoice';
export type POStatus = 'Open' | 'Closed' | 'Cancelled';
export type RiskStatus = 'Open' | 'Occurred' | 'Closed';
export type RevenueBasis = 'Fixed contract' | 'Rate card' | 'Budget approved' | 'Assumption';

/** Low / high adjustment for one confidence tier, e.g. { low: -0.3, high: 0.25 }. */
export interface Band {
  low: number;
  high: number;
}

/**
 * Confidence bands, keyed by tier name. Unknown tier names adjust by 0.
 * lumpSum keys: 'Invoiced', 'Fixed contract', 'Budget approved', 'Assumption',
 * 'PO issued', 'Target margin'.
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
}

export interface ClientRate {
  itemCode: string;
  version: number;
  lifecycle: Lifecycle;
  agreement: ClientAgreement;
  rate: number;
}

export interface SupplierRate {
  supplier: string;
  itemCode: string;
  status: SupplierRateStatus;
  rate: number;
  /** Volume share, 0–1. Shares per item should total 1. */
  share: number;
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
  tier: QuantityTier | string;
}

export interface LaborRow {
  lineId: string;
  phase?: string;
  roleCode: string;
  crew: number;
  days: number;
  billable: boolean;
  uplift: number;
  tier: QuantityTier | string;
}

export interface EquipmentRow {
  lineId: string;
  code: string;
  units: number;
  days: number;
  tier: QuantityTier | string;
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
}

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
}

export interface ProgramInput {
  settings: ProgramSettings;
  bands: Bands;
  assumptions: Assumption[];
  catalog: CatalogItem[];
  clientRates: ClientRate[];
  supplierRates: SupplierRate[];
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
}

export interface TeamActual {
  positionId: string;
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
  /** Pay or timesheet actuals by position and month. A month with actuals uses them in place of the plan's cost. */
  actuals?: TeamActual[];
}
