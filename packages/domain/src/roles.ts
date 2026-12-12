// Roles and what each may do (requirements §1, NFR-01, NFR-02).
// Role names are generic; which people hold them is per-program data.

export const ROLES = [
  'steering_committee',
  'program_director',
  'finance_lead',
  'area_manager',
  'venue_cluster_manager',
  'installation_manager',
  'executive_viewer',
  'hr',
] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  steering_committee: 'Steering Committee',
  program_director: 'Program Director',
  finance_lead: 'Finance / Commercial lead',
  area_manager: 'Production / Install / Logistics manager',
  venue_cluster_manager: 'Venue Owner',
  installation_manager: 'Install Manager',
  executive_viewer: 'Executive viewer',
  hr: 'HR',
};

/** Roles that work at client rates only and are limited to assigned venues. */
export const VENUE_ROLES: ReadonlySet<Role> = new Set(['venue_cluster_manager', 'installation_manager']);

export type Capability =
  | 'program.read'
  | 'program.manage'
  | 'venues.manage'
  | 'reference.manage'
  | 'members.manage'
  | 'costs.view'
  /** Maintain the catalog, supplier rates, recipes and mixes; propose, adopt and agree client rates. */
  | 'rates.manage'
  /** Propose changes to assumptions. */
  | 'assumptions.propose'
  /** Adopt or discard proposed assumptions, making them the live forecast. */
  | 'assumptions.adopt'
  /** Create and change forecast lines. */
  | 'lines.manage'
  /** Enter quantities. Venue roles may do this for their assigned venues only. */
  | 'quantities.edit'
  /** Record client commitments, purchase orders and supplier invoices, by hand or by file. */
  | 'commitments.manage'
  /** Take an on-demand snapshot of the forecast. Month-end snapshots are taken automatically. */
  | 'snapshots.take'
  /** Maintain the risk register. */
  | 'risks.manage'
  /** Log contingency drawdowns. Above the program's threshold they wait for approval. */
  | 'contingency.draw'
  /** Approve or reject drawdowns above the threshold (never one's own). */
  | 'contingency.approve'
  /** Plan the program team: positions, headcount, charge rules and pay. */
  | 'team.manage'
  /** See individual pay: salaries, day costs and per-position cost. Others see team totals by workstream. */
  | 'pay.view'
  /** Staff the team plan: add people to seats, set their pay and dates, record departures, payroll actuals and expected starts. Not the plan itself. */
  | 'team.staff'
  /** See who is in each seat (names and dates), without pay. */
  | 'team.people.view';

const MATRIX: Record<Role, Capability[]> = {
  steering_committee: ['program.read', 'program.manage', 'costs.view', 'assumptions.adopt', 'contingency.approve'],
  program_director: ['program.read', 'program.manage', 'venues.manage', 'reference.manage', 'members.manage', 'costs.view', 'rates.manage', 'assumptions.propose', 'assumptions.adopt', 'lines.manage', 'quantities.edit', 'commitments.manage', 'snapshots.take', 'risks.manage', 'contingency.draw', 'contingency.approve', 'team.manage', 'pay.view', 'team.staff', 'team.people.view'],
  finance_lead: ['program.read', 'costs.view', 'rates.manage', 'assumptions.propose', 'assumptions.adopt', 'lines.manage', 'quantities.edit', 'commitments.manage', 'snapshots.take', 'risks.manage', 'contingency.draw', 'team.manage', 'pay.view', 'team.staff', 'team.people.view'],
  area_manager: ['program.read', 'costs.view', 'assumptions.propose', 'lines.manage', 'quantities.edit', 'risks.manage', 'team.people.view'],
  venue_cluster_manager: ['program.read', 'quantities.edit'],
  installation_manager: ['program.read', 'quantities.edit'],
  executive_viewer: ['program.read'],
  // HR staffs the plan and sees pay, but not client rates, revenue or margin.
  hr: ['program.read', 'pay.view', 'team.staff', 'team.people.view'],
};

export interface Principal {
  userId: string;
  isSystemAdmin: boolean;
  /** The user's roles in the program being accessed. */
  roles: Role[];
  /** Program setting: whether executive viewers see internal costs. */
  executivesSeeCosts?: boolean;
}

export const CAPABILITIES: readonly Capability[] = [
  'program.read', 'program.manage', 'venues.manage', 'reference.manage', 'members.manage', 'costs.view', 'rates.manage',
  'assumptions.propose', 'assumptions.adopt', 'lines.manage', 'quantities.edit', 'commitments.manage', 'snapshots.take',
  'risks.manage', 'contingency.draw', 'contingency.approve', 'team.manage', 'pay.view', 'team.staff', 'team.people.view',
];

/** Everything the user may do in the program, for showing and hiding controls. The API still checks every call. */
export function capabilitiesOf(p: Principal): Capability[] {
  return CAPABILITIES.filter((c) => can(p, c));
}

export function can(p: Principal, cap: Capability): boolean {
  if (p.isSystemAdmin) return true;
  if (cap === 'costs.view' && p.executivesSeeCosts && p.roles.includes('executive_viewer')) return true;
  return p.roles.some((r) => MATRIX[r].includes(cap));
}

/**
 * True when every role the user holds is a venue role, so reads must be limited
 * to their assigned venues. Holding any program-wide role lifts the limit.
 */
export function isVenueScoped(p: Principal): boolean {
  if (p.isSystemAdmin || p.roles.length === 0) return false;
  // HR works only on the team plan. Scoping it like a venue role with no venues
  // keeps forecast lines, and the client rates on them, out of its reads.
  return p.roles.every((r) => VENUE_ROLES.has(r) || r === 'hr');
}

/**
 * A venue's details and windows can be kept by whoever is named as its Venue
 * Owner, whatever their role, and by anyone who manages venues.
 */
export function canEditVenueDetails(p: Principal, venue: { ownerId: string | null }): boolean {
  return can(p, 'venues.manage') || (venue.ownerId !== null && venue.ownerId === p.userId);
}
