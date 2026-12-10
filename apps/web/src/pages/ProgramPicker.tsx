import { Link, Navigate } from '@tanstack/react-router';
import { ApiError } from '../api';
import { ErrorBox } from '../components/ui';
import { date } from '../format';
import { useMe, usePrograms } from '../queries';

/** Goes straight to the only program, or lists them. */
export function ProgramPicker() {
  const me = useMe();
  const programs = usePrograms(me.isSuccess);
  if (me.error instanceof ApiError && me.error.status === 401) return <Navigate to="/sign-in" />;
  if (me.error) return <div className="signin"><ErrorBox error={me.error} /></div>;
  if (programs.data?.length === 1) {
    const p = programs.data[0]!;
    return <Navigate to={p.access.capabilities.includes('costs.view') ? '/p/$programId/cockpit' : '/p/$programId/lines'} params={{ programId: p.id }} replace />;
  }
  return (
    <div className="signin">
      <div className="card">
        <h1 style={{ fontSize: 22 }}>Choose a program</h1>
        {programs.error ? <ErrorBox error={programs.error} /> : null}
        {programs.data?.length === 0 && !me.data?.isSystemAdmin && <p className="small">You are not a member of any program yet. Ask a Program Director to add you.</p>}
        {programs.data?.length === 0 && me.data?.isSystemAdmin && <p className="small">No programs yet.</p>}
        <div className="user-list">
          {programs.data?.map((p) => (
            <Link key={p.id} to={p.access.capabilities.includes('costs.view') ? '/p/$programId/cockpit' : '/p/$programId/lines'} params={{ programId: p.id }} className="user-option" style={{ textDecoration: 'none' }}>
              <span>
                <strong style={{ fontWeight: 600 }}>{p.name}</strong>
                <span className="sub">
                  {p.client} · as of {date(p.asOfDate)}
                </span>
              </span>
            </Link>
          ))}
        </div>
        {me.data?.isSystemAdmin && (
          <Link to="/new-program" className="btn primary" style={{ marginTop: 16 }}>
            New program
          </Link>
        )}
      </div>
    </div>
  );
}
