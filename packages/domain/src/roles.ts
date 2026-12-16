// Roles & Rights (requirements §1, NFR-01, NFR-02).
//
// Rights are a fixed system list: the things the application can allow. Roles
// are program data: each program names its own roles and ticks the rights each
// one holds. Nothing in the application refers to a role by name. The starter
// roles below are only what a new program is seeded with; from then on they are
// rows like any other and can be renamed, changed or removed.

export const RIGHTS = [
  'program.read',
  'forecast.view',
  'costs.view',
  'program.manage',
  'roles.manage',
  'members.manage',
  'venues.manage',
  'reference.manage',
  'catalog.manage',
  'client_rates.manage',
  'assumptions.propose',
  'assumptions.adopt',
  'lines.manage',
  'quantities.edit',
  'plan.submit',
  'plan.approve',
  'commitments.manage',
  'snapshots.take',
  'risks.manage',
  'contingency.draw',
  'contingency.approve',
  'team.manage',
  'pay.view',
  'team.staff',
  'team.people.view',
] as const;
export type Right = (typeof RIGHTS)[number];
/** Older name for a right, kept so call sites read the same. */
export type Capability = Right;
export const CAPABILITIES: readonly Right[] = RIGHTS;

export const isRight = (value: string): value is Right => (RIGHTS as readonly string[]).includes(value);

/** What each right allows, in the words shown on the Roles & Rights screen. */
export const RIGHT_LABELS: Record<Right, string> = {
  'program.read': 'Open the program',
  'forecast.view': 'See the forecast',
  'costs.view': 'See costs, supplier rates and margin',
  'program.manage': 'Change program settings and tier percentages',
  'roles.manage': 'Manage roles and rights',
  'members.manage': 'Add and remove team members',
  'venues.manage': 'Add and change venues',
  'reference.manage': 'Maintain the program lists',
  'catalog.manage': 'Maintain the catalog, rate cards, supplier rates and day types',
  'client_rates.manage': 'Propose, adopt and agree client rates',
  'assumptions.propose': 'Propose assumptions',
  'assumptions.adopt': 'Adopt or discard proposed assumptions',
  'lines.manage': 'Create and change forecast lines',
  'quantities.edit': 'Enter quantities',
  'plan.submit': 'Submit to client',
  'plan.approve': 'Record client approval',
  'commitments.manage': 'Record commitments, purchase orders and invoices',
  'snapshots.take': 'Take a snapshot',
  'risks.manage': 'Maintain the risk register',
  'contingency.draw': 'Log contingency drawdowns',
  'contingency.approve': 'Approve contingency drawdowns',
  'team.manage': 'Plan the program team',
  'pay.view': 'See individual pay',
  'team.staff': 'Staff the team plan',
  'team.people.view': 'See who is in each seat',
};

/** Rights grouped for the Roles & Rights screen, in the order they are shown. */
export const RIGHT_GROUPS: readonly { label: string; rights: readonly Right[] }[] = [
  { label: 'See', rights: ['program.read', 'forecast.view', 'costs.view'] },
  { label: 'Program setup', rights: ['program.manage', 'roles.manage', 'members.manage', 'venues.manage', 'reference.manage'] },
  { label: 'Rates and assumptions', rights: ['catalog.manage', 'client_rates.manage', 'assumptions.propose', 'assumptions.adopt'] },
  { label: 'Forecast', rights: ['lines.manage', 'quantities.edit', 'plan.submit', 'plan.approve', 'commitments.manage', 'snapshots.take'] },
  { label: 'Risk and contingency', rights: ['risks.manage', 'contingency.draw', 'contingency.approve'] },
  { label: 'Team plan', rights: ['team.manage', 'pay.view', 'team.staff', 'team.people.view'] },
];

/** Which venues a role's forecast rights reach: every venue, or only venues the person is assigned to. */
export const VENUE_ACCESS = ['all', 'assigned'] as const;
export type VenueAccess = (typeof VENUE_ACCESS)[number];
export const VENUE_ACCESS_LABELS: Record<VenueAccess, string> = { all: 'All venues', assigned: 'Assigned venues only' };

export interface RoleDefinition {
  name: string;
  venueAccess: VenueAccess;
  rights: Right[];
}

/**
 * The roles a new program starts with. Seed data only: once a program exists
 * its roles are its own rows, and the application never looks a role up by name.
 */
export const STARTER_ROLES: readonly RoleDefinition[] = [
  {
    name: 'Steering Committee',
    venueAccess: 'all',
    rights: ['program.read', 'forecast.view', 'costs.view', 'program.manage', 'assumptions.adopt', 'contingency.approve'],
  },
  {
    name: 'Program Director',
    venueAccess: 'all',
    rights: [
      'program.read', 'forecast.view', 'costs.view', 'program.manage', 'roles.manage', 'members.manage', 'venues.manage', 'reference.manage',
      'catalog.manage', 'client_rates.manage', 'assumptions.propose', 'assumptions.adopt', 'lines.manage', 'quantities.edit', 'plan.submit',
      'plan.approve', 'commitments.manage', 'snapshots.take', 'risks.manage', 'contingency.draw', 'contingency.approve', 'team.manage',
      'pay.view', 'team.staff', 'team.people.view',
    ],
  },
  {
    name: 'Finance / Commercial lead',
    venueAccess: 'all',
    rights: [
      'program.read', 'forecast.view', 'costs.view', 'catalog.manage', 'client_rates.manage', 'assumptions.propose', 'assumptions.adopt',
      'lines.manage', 'quantities.edit', 'plan.submit', 'plan.approve', 'commitments.manage', 'snapshots.take', 'risks.manage',
      'contingency.draw', 'team.manage', 'pay.view', 'team.staff', 'team.people.view',
    ],
  },
  {
    name: 'Production / Install / Logistics manager',
    venueAccess: 'all',
    rights: ['program.read', 'forecast.view', 'costs.view', 'assumptions.propose', 'lines.manage', 'quantities.edit', 'plan.submit', 'plan.approve', 'risks.manage', 'team.people.view'],
  },
  { name: 'Venue Owner', venueAccess: 'assigned', rights: ['program.read', 'forecast.view', 'quantities.edit', 'plan.submit', 'plan.approve'] },
  { name: 'Install Manager', venueAccess: 'assigned', rights: ['program.read', 'forecast.view', 'quantities.edit', 'plan.submit', 'plan.approve'] },
  { name: 'Executive viewer', venueAccess: 'all', rights: ['program.read', 'forecast.view'] },
  // Staffs the plan and sees pay, but not client rates, revenue or margin.
  { name: 'HR', venueAccess: 'assigned', rights: ['program.read', 'pay.view', 'team.staff', 'team.people.view'] },
];

/** The rights a person needs to keep a program administrable: someone must always hold both. */
export const ADMIN_RIGHTS: readonly Right[] = ['roles.manage', 'members.manage'];

/** True when a role can manage both roles and members, so its holders can repair any other access. */
export const isAdminRole = (rights: readonly string[]) => ADMIN_RIGHTS.every((r) => rights.includes(r));

export interface Principal {
  userId: string;
  isSystemAdmin: boolean;
  /** The roles the user holds in the program being accessed. Shown, never tested by name. */
  roles: { id: string; name: string }[];
  /** Every right those roles grant, added together. */
  rights: Right[];
  /** The widest venue access among the user's roles that let them see the forecast. */
  venueAccess: VenueAccess;
}

/** Builds what a person may do from the roles they hold: rights add up, venue access is the widest. */
export function combineRoles(roles: readonly { rights: readonly string[]; venueAccess: VenueAccess }[]): { rights: Right[]; venueAccess: VenueAccess } {
  const held = new Set<string>();
  for (const r of roles) for (const right of r.rights) held.add(right);
  const seesAll = roles.some((r) => r.venueAccess === 'all' && r.rights.includes('forecast.view'));
  return { rights: RIGHTS.filter((r) => held.has(r)), venueAccess: seesAll ? 'all' : 'assigned' };
}

/** Everything the user may do in the program, for showing and hiding controls. The API still checks every call. */
export function capabilitiesOf(p: Principal): Right[] {
  return RIGHTS.filter((c) => can(p, c));
}

export function can(p: Principal, right: Right): boolean {
  if (p.isSystemAdmin) return true;
  return p.rights.includes(right);
}

/**
 * True when reads must be limited to the venues the user is assigned to: none
 * of their roles sees the forecast across all venues. A person with no right
 * to see the forecast is limited the same way, which keeps forecast lines, and
 * the client rates on them, out of their reads.
 */
export function isVenueScoped(p: Principal): boolean {
  if (p.isSystemAdmin || p.roles.length === 0) return false;
  return p.venueAccess === 'assigned' || !p.rights.includes('forecast.view');
}

/**
 * A venue's details and windows can be kept by whoever is named as its Venue
 * Owner, whatever their role, and by anyone who manages venues.
 */
export function canEditVenueDetails(p: Principal, venue: { ownerId: string | null }): boolean {
  return can(p, 'venues.manage') || (venue.ownerId !== null && venue.ownerId === p.userId);
}
