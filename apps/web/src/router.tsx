// Routes: sign-in, then everything inside a program. Preview mode lives in
// the URL (?preview=1) so a preview view can be shared and survives reloads.

import { createRootRoute, createRoute, createRouter, Navigate, Outlet } from '@tanstack/react-router';
import { Shell, useProgram } from './components/Shell';
import { UnsavedChangesProvider } from './components/Unsaved';
import { AssumptionsPage } from './pages/Assumptions';
import { CockpitPage } from './pages/Cockpit';
import { LineDetailPage } from './pages/LineDetail';
import { LinesPage } from './pages/Lines';
import { ProgramPicker } from './pages/ProgramPicker';
import { SignInPage } from './pages/SignIn';
import { SnapshotsPage } from './pages/Snapshots';
import { RisksPage } from './pages/Risks';
import { ImportsPage } from './pages/Imports';
import { SettingsPage } from './pages/Settings';
import { RateCardsPage } from './pages/RateCards';
import { CommitmentsPage } from './pages/Commitments';
import { TeamPlanPage } from './pages/TeamPlan';
import { SetupPage } from './pages/Setup';
import { NewProgramPage } from './pages/NewProgram';
import type { CompareLevel } from './api';
import { VenuePlanPage } from './pages/VenuePlan';
import { VenuePlansPage } from './pages/VenuePlans';

export interface ProgramSearch {
  preview?: boolean;
}
export interface LinesSearch extends ProgramSearch {
  venue?: string;
  workstream?: string;
  q?: string;
}

const rootRoute = createRootRoute({
  component: () => (
    <UnsavedChangesProvider>
      <Outlet />
    </UnsavedChangesProvider>
  ),
});

const signInRoute = createRoute({ getParentRoute: () => rootRoute, path: '/sign-in', component: SignInPage });
const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: ProgramPicker });
const newProgramRoute = createRoute({ getParentRoute: () => rootRoute, path: '/new-program', component: NewProgramPage });

const programRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/p/$programId',
  validateSearch: (s: Record<string, unknown>): ProgramSearch => (s.preview === true || s.preview === 1 || s.preview === '1' || s.preview === 'true' ? { preview: true } : {}),
  component: Shell,
});

const programIndexRoute = createRoute({
  getParentRoute: () => programRoute,
  path: '/',
  component: function ProgramHome() {
    const { programId } = programIndexRoute.useParams();
    const { program, can } = useProgram();
    if (!program) return null;
    // Someone who works on the team plan but does not see the forecast starts on the team plan.
    if (!can('forecast.view') && (can('team.staff') || can('team.people.view')))
      return <Navigate to="/p/$programId/team" params={{ programId }} search={(s: ProgramSearch) => s} replace />;
    return <Navigate to="/p/$programId/cockpit" params={{ programId }} search={(s: ProgramSearch) => s} replace />;
  },
});

export const cockpitRoute = createRoute({ getParentRoute: () => programRoute, path: '/cockpit', component: CockpitPage });

export const linesRoute = createRoute({
  getParentRoute: () => programRoute,
  path: '/lines',
  validateSearch: (s: Record<string, unknown>): LinesSearch => ({
    ...(s.venue ? { venue: String(s.venue) } : {}),
    ...(s.workstream ? { workstream: String(s.workstream) } : {}),
    ...(s.q ? { q: String(s.q) } : {}),
  }),
  component: LinesPage,
});

export const assumptionsRoute = createRoute({ getParentRoute: () => programRoute, path: '/assumptions', component: AssumptionsPage });

export const lineRoute = createRoute({ getParentRoute: () => programRoute, path: '/lines/$lineId', component: LineDetailPage });

export const venuesRoute = createRoute({ getParentRoute: () => programRoute, path: '/venues', component: VenuePlansPage });

export const venuePlanRoute = createRoute({ getParentRoute: () => programRoute, path: '/venues/$venueId', component: VenuePlanPage });

export interface SnapshotsSearch {
  from?: string;
  to?: string;
  level?: CompareLevel;
}

export const snapshotsRoute = createRoute({
  getParentRoute: () => programRoute,
  path: '/snapshots',
  validateSearch: (s: Record<string, unknown>): SnapshotsSearch => ({
    ...(s.from ? { from: String(s.from) } : {}),
    ...(s.to ? { to: String(s.to) } : {}),
    ...(['program', 'venue', 'line'].includes(String(s.level)) ? { level: s.level as CompareLevel } : {}),
  }),
  component: SnapshotsPage,
});

export const risksRoute = createRoute({ getParentRoute: () => programRoute, path: '/risks', component: RisksPage });

export interface ImportsSearch {
  import?: string;
}

export const importsRoute = createRoute({
  getParentRoute: () => programRoute,
  path: '/imports',
  validateSearch: (s: Record<string, unknown>): ImportsSearch => (s.import ? { import: String(s.import) } : {}),
  component: ImportsPage,
});

export const settingsRoute = createRoute({ getParentRoute: () => programRoute, path: '/settings', component: SettingsPage });

export type RatesTab = 'catalog' | 'suppliers' | 'assignments' | 'supplier-list' | 'changes';
const RATES_TABS: RatesTab[] = ['catalog', 'suppliers', 'assignments', 'supplier-list', 'changes'];

export const ratesRoute = createRoute({
  getParentRoute: () => programRoute,
  path: '/rates',
  // `items`: comma-separated item codes to show on the catalog (from the cockpit's Needs attention).
  validateSearch: (s: Record<string, unknown>): { tab?: RatesTab; items?: string } => ({
    ...(RATES_TABS.includes(s.tab as RatesTab) ? { tab: s.tab as RatesTab } : {}),
    ...(typeof s.items === 'string' && s.items ? { items: s.items } : {}),
  }),
  component: RateCardsPage,
});

export type SetupTab = 'venues' | 'lists' | 'team' | 'roles' | 'tiers' | 'days';
const SETUP_TABS: SetupTab[] = ['venues', 'lists', 'team', 'roles', 'tiers', 'days'];

export const setupRoute = createRoute({
  getParentRoute: () => programRoute,
  path: '/setup',
  validateSearch: (s: Record<string, unknown>): { tab?: SetupTab } => (SETUP_TABS.includes(s.tab as SetupTab) ? { tab: s.tab as SetupTab } : {}),
  component: SetupPage,
});

export type CommitmentsTab = 'pos' | 'commitments';

export const commitmentsRoute = createRoute({
  getParentRoute: () => programRoute,
  path: '/commitments',
  validateSearch: (s: Record<string, unknown>): { tab?: CommitmentsTab } => (s.tab === 'pos' || s.tab === 'commitments' ? { tab: s.tab } : {}),
  component: CommitmentsPage,
});

export type TeamTab = 'plan' | 'people' | 'one-time' | 'actuals' | 'import';
const TEAM_TABS: TeamTab[] = ['plan', 'people', 'one-time', 'actuals', 'import'];

export const teamRoute = createRoute({
  getParentRoute: () => programRoute,
  path: '/team',
  validateSearch: (s: Record<string, unknown>): { tab?: TeamTab } => (TEAM_TABS.includes(s.tab as TeamTab) ? { tab: s.tab as TeamTab } : {}),
  component: TeamPlanPage,
});

const routeTree = rootRoute.addChildren([signInRoute, indexRoute, newProgramRoute, programRoute.addChildren([programIndexRoute, cockpitRoute, linesRoute, lineRoute, assumptionsRoute, venuesRoute, venuePlanRoute, snapshotsRoute, risksRoute, importsRoute, settingsRoute, setupRoute, ratesRoute, commitmentsRoute, teamRoute])]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });
export { programRoute };

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
