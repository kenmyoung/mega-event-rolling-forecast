// The frame around every program page: navigation, who you are, and the
// preview banner. Preview is a URL flag, so every page reads the same one.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { ROLE_LABELS, type Role } from '@rolling-forecast/domain';
import { api, ApiError, type AssumptionRow } from '../api';
import { useMe, usePrograms } from '../queries';
import { programRoute } from '../router';
import { ErrorBox } from './ui';

export function useProgram() {
  const { programId } = programRoute.useParams();
  const { preview = false } = programRoute.useSearch();
  const programs = usePrograms();
  const program = programs.data?.find((p) => p.id === programId);
  const can = (cap: string) => !!program?.access.capabilities.includes(cap);
  return { programId, preview, program, can, programs };
}

export function Shell() {
  const me = useMe();
  const { programId, preview, program, programs, can } = useProgram();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const openProposals = useQuery({ queryKey: ['assumptions', programId], queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions`), enabled: can('costs.view') });
  const proposals = openProposals.data?.filter((a) => a.proposed).length ?? 0;

  if (me.error instanceof ApiError && me.error.status === 401) return <Navigate to="/sign-in" />;
  if (programs.isSuccess && !program) return <Navigate to="/" />;

  const roleNames = program?.access.roles.length
    ? program.access.roles.map((r) => ROLE_LABELS[r as Role] ?? r).join(', ')
    : me.data?.isSystemAdmin
      ? 'System admin'
      : '';
  // HR staffs the team plan only: no forecast lines or venue plans (client rates).
  const teamOnly = !!program?.access.roles.length && program.access.roles.every((r) => r === 'hr');
  const nav = [
    { to: '/p/$programId/cockpit' as const, label: 'Cockpit', show: can('costs.view'), active: path.endsWith('/cockpit') },
    { to: '/p/$programId/lines' as const, label: 'Forecast lines', show: !teamOnly, active: path.includes('/lines') },
    { to: '/p/$programId/assumptions' as const, label: 'Assumptions', show: can('costs.view'), active: path.endsWith('/assumptions'), badge: proposals },
    { to: '/p/$programId/venues' as const, label: 'Venue plans', show: !teamOnly, active: path.includes('/venues') },
    { to: '/p/$programId/team' as const, label: 'Team plan', show: can('costs.view') || can('team.people.view') || can('team.staff'), active: path.endsWith('/team') },
    { to: '/p/$programId/risks' as const, label: 'Risk & contingency', show: can('costs.view'), active: path.endsWith('/risks') },
    { to: '/p/$programId/snapshots' as const, label: 'Snapshots', show: can('costs.view'), active: path.endsWith('/snapshots') },
    { to: '/p/$programId/commitments' as const, label: 'Commitments & POs', show: can('costs.view'), active: path.endsWith('/commitments') },
    { to: '/p/$programId/rates' as const, label: 'Rate cards', show: can('costs.view') || can('rates.manage'), active: path.endsWith('/rates') },
    { to: '/p/$programId/imports' as const, label: 'Imports', show: can('rates.manage') || ((can('commitments.manage') || can('lines.manage')) && can('costs.view')) || (can('team.staff') && can('pay.view')), active: path.endsWith('/imports') },
    { to: '/p/$programId/setup' as const, label: 'Program setup', show: ['venues.manage', 'reference.manage', 'members.manage', 'program.manage'].some(can), active: path.endsWith('/setup') },
    { to: '/p/$programId/settings' as const, label: 'Program settings', show: can('costs.view'), active: path.endsWith('/settings') },
  ];

  async function signOut() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    queryClient.clear();
    await navigate({ to: '/sign-in' });
  }

  return (
    <div className="app">
      <nav className="nav" aria-label="Main">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            RF
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span className="brand-name">Rolling Forecast</span>
            <span className="brand-sub">{program?.name ?? ' '}</span>
          </div>
        </div>
        {nav
          .filter((n) => n.show)
          .map((n) => (
            <Link key={n.to} to={n.to} params={{ programId }} search={preview ? { preview: true } : {}} aria-current={n.active ? 'page' : undefined}>
              {n.label}
              {'badge' in n && n.badge ? <span className="badge" aria-label={`${n.badge} open proposals`}>{n.badge}</span> : null}
            </Link>
          ))}
        <div className="nav-foot">
          <span>
            Viewing as
            <br />
            <strong>{roleNames || '—'}</strong>
          </span>
          <span>{me.data?.displayName}</span>
          {me.data?.isSystemAdmin && (
            <Link to="/new-program" className="link-button">
              New program
            </Link>
          )}
          {programs.data && programs.data.length > 1 && (
            <Link to="/" className="link-button">
              Switch program
            </Link>
          )}
          <button type="button" className="link-button" onClick={signOut}>
            Sign out
          </button>
          <span className="version" title="Release number">
            Version {__APP_VERSION__}
          </span>
        </div>
      </nav>
      <main className="main">
        {programs.error ? <ErrorBox error={programs.error} /> : null}
        {preview && (
          <div className="preview-banner" role="status">
            <strong>Preview mode</strong>
            <span>Every number includes the proposed changes that have not been adopted. The adopted forecast is untouched.</span>
            {can('costs.view') && !path.endsWith('/assumptions') && (
              <Link to="/p/$programId/assumptions" params={{ programId }} search={{ preview: true }}>
                Review and adopt
              </Link>
            )}
            <button type="button" onClick={() => navigate({ to: '.', search: (s: Record<string, unknown>) => ({ ...s, preview: undefined }) })}>
              Exit preview
            </button>
          </div>
        )}
        {program ? <Outlet /> : null}
      </main>
    </div>
  );
}

/** The header toggle for preview mode. */
export function PreviewToggle({ proposals }: { proposals: number }) {
  const { preview } = useProgram();
  const navigate = useNavigate();
  if (!proposals && !preview) return null;
  return (
    <button
      type="button"
      className="btn toggle"
      aria-pressed={preview}
      onClick={() => navigate({ to: '.', search: (s: Record<string, unknown>) => ({ ...s, preview: preview ? undefined : true }) })}
    >
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-knob" />
      </span>
      Preview {proposals} proposed change{proposals === 1 ? '' : 's'}
    </button>
  );
}
