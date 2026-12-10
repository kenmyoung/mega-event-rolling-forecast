// Developer sign-in: pick any demo user. The API refuses this mode in
// production; Microsoft 365 sign-in replaces it when hosting arrives.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ROLE_LABELS, type Role } from '@rolling-forecast/domain';
import { api } from '../api';
import { ErrorBox } from '../components/ui';

interface DevUser {
  id: string;
  email: string;
  displayName: string;
  isSystemAdmin: boolean;
  roles: { role: string; program: string }[];
}

export function SignInPage() {
  const mode = useQuery({ queryKey: ['auth-mode'], queryFn: () => api<{ mode: string }>('/auth/mode') });
  const users = useQuery({ queryKey: ['dev-users'], queryFn: () => api<DevUser[]>('/auth/dev-users'), enabled: mode.data?.mode === 'dev' });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const login = useMutation({
    mutationFn: (userId: string) => api('/auth/dev-login', { method: 'POST', body: { userId } }),
    onSuccess: async () => {
      queryClient.clear();
      await navigate({ to: '/' });
    },
  });

  return (
    <div className="signin">
      <div className="card">
        <div className="brand" style={{ padding: 0 }}>
          <div className="brand-mark" aria-hidden="true">
            RF
          </div>
          <span className="brand-name">Rolling Forecast</span>
        </div>
        <div>
          <h1 style={{ fontSize: 22 }}>Sign in</h1>
          <p className="small" style={{ marginTop: 4 }}>
            Developer sign-in for local use. Pick a person to see the app as their role sees it.
          </p>
        </div>
        {mode.error || users.error ? <ErrorBox error={mode.error ?? users.error} /> : null}
        {login.error ? <ErrorBox error={login.error} /> : null}
        {mode.data && mode.data.mode !== 'dev' && <p className="small">Microsoft 365 sign-in is not configured yet.</p>}
        <div className="user-list">
          {users.data?.map((u) => (
            <button key={u.id} type="button" className="user-option" onClick={() => login.mutate(u.id)} disabled={login.isPending}>
              <span>
                <strong style={{ fontWeight: 600 }}>{u.displayName}</strong>
                <span className="sub">{u.email}</span>
              </span>
              <span className="chip">{u.isSystemAdmin ? 'System admin' : u.roles.map((r) => ROLE_LABELS[r.role as Role] ?? r.role).join(', ') || 'No role'}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
