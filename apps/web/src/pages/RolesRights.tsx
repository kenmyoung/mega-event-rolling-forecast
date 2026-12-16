// Roles & Rights: the program's own roles down the columns, the system's
// rights down the rows. Roles can be named anything; the application only
// ever looks at the rights a role holds.

import { RIGHT_GROUPS, RIGHT_LABELS, VENUE_ACCESS, VENUE_ACCESS_LABELS, type Right, type VenueAccess } from '@rolling-forecast/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api, type RoleRow } from '../api';
import { useProgram } from '../components/Shell';
import { UnsavedNote, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Skeletons } from '../components/ui';
import { useRoles } from '../queries';
import { copyName, leavesNobodyInCharge, nameProblem, roleChange, toDraft, withRight, type RoleDraft } from '../roles-rules';

export function RolesTab() {
  const { programId } = useProgram();
  const roles = useRoles(programId);
  // Kept here: a save changes the versions, which starts a fresh form.
  const [saved, setSaved] = useState(false);
  if (roles.error) return <ErrorBox error={roles.error} />;
  if (!roles.data) return <Skeletons count={2} />;
  const stamp = roles.data.roles.map((r) => `${r.id}:${r.version}:${r.members}`).join('|');
  return (
    <>
      <RolesMatrix key={stamp} programId={programId} roles={roles.data.roles} saved={saved} setSaved={setSaved} />
      <AddRole programId={programId} roles={roles.data.roles} />
    </>
  );
}

function useRefresh() {
  const qc = useQueryClient();
  // The user's own rights may have changed, so the program list is read again too.
  return () => Promise.all(['roles', 'members', 'programs'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

function RolesMatrix({ programId, roles, saved, setSaved }: { programId: string; roles: RoleRow[]; saved: boolean; setSaved: (v: boolean) => void }) {
  const refresh = useRefresh();
  const [drafts, setDrafts] = useState<RoleDraft[]>(() => roles.map(toDraft));
  const [confirming, setConfirming] = useState<string | null>(null);
  const { dirty } = useUnsavedChanges(drafts);
  const change = (id: string, next: (d: RoleDraft) => RoleDraft) => {
    setSaved(false);
    setDrafts(drafts.map((d) => (d.id === id ? next(d) : d)));
  };
  const changes = roles.map((r) => ({ role: r, change: roleChange(r, drafts.find((d) => d.id === r.id)!) })).filter((c) => c.change);
  const problem = nameProblem(drafts) ?? (leavesNobodyInCharge(roles, drafts) ? 'Someone must still be able to manage roles and rights and to add and remove team members. Keep both rights on a role that people hold.' : null);

  const save = useMutation({
    mutationFn: async () => {
      for (const c of changes) await api(`/programs/${programId}/roles/${c.role.id}`, { method: 'PATCH', body: { ...c.change, version: c.role.version } });
    },
    onSuccess: () => setSaved(true),
    // Some roles may have saved before one was refused, so read them again either way.
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (r: RoleRow) => api(`/programs/${programId}/roles/${r.id}`, { method: 'DELETE', body: { version: r.version } }),
    onSettled: refresh,
  });

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem && changes.length) save.mutate();
      }}
    >
      <section className="card" aria-label="Roles and rights">
        <div className="card-head">
          <h2>Roles &amp; Rights</h2>
          <span className="hint">Tick what each role may do. A person with several roles has all of their rights.</span>
        </div>
        <div className="table-wrap">
          <table className="data compact rights-matrix">
            <thead>
              <tr>
                <th scope="col">Role</th>
                {drafts.map((d) => (
                  <th key={d.id} scope="col">
                    <input className="field" value={d.name} title={d.name} maxLength={80} aria-label={`Name of the ${roles.find((r) => r.id === d.id)!.name} role`} onChange={(e) => change(d.id, (x) => ({ ...x, name: e.target.value }))} />
                  </th>
                ))}
              </tr>
              <tr>
                <th scope="row">Venues</th>
                {drafts.map((d) => (
                  <td key={d.id}>
                    <select className="field" value={d.venueAccess} aria-label={`${d.name}: venues`} onChange={(e) => change(d.id, (x) => ({ ...x, venueAccess: e.target.value as VenueAccess }))}>
                      {VENUE_ACCESS.map((v) => (
                        <option key={v} value={v}>
                          {VENUE_ACCESS_LABELS[v]}
                        </option>
                      ))}
                    </select>
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row">People</th>
                {roles.map((r) => (
                  <td key={r.id}>
                    {r.members > 0 ? (
                      <span className="hint">
                        {r.members} {r.members === 1 ? 'person' : 'people'}
                      </span>
                    ) : confirming === r.id ? (
                      <span className="confirm">
                        <button type="button" className="btn small danger" disabled={remove.isPending} onClick={() => remove.mutate(r)}>
                          Delete
                        </button>
                        <button type="button" className="btn small" onClick={() => setConfirming(null)}>
                          Keep
                        </button>
                      </span>
                    ) : (
                      <span className="confirm">
                        <span className="hint">Nobody</span>
                        <button type="button" className="btn small" onClick={() => setConfirming(r.id)} aria-label={`Delete the ${r.name} role`}>
                          Delete role
                        </button>
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            </thead>
            <tbody>
              {RIGHT_GROUPS.map((g) => (
                <RightGroup key={g.label} label={g.label} rights={g.rights} drafts={drafts} onToggle={(id, right, on) => change(id, (x) => withRight(x, right, on))} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="action-bar">
        <button type="submit" className="btn primary" disabled={!!problem || !changes.length || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save roles and rights'}
        </button>
        <UnsavedNote dirty={dirty && !save.isPending} />
        {problem && <span className="hint risk-text">{problem}</span>}
        {saved && !save.isPending && !dirty && (
          <span className="hint" role="status">
            Saved. The new rights apply straight away.
          </span>
        )}
      </div>
      {(save.error || remove.error) && <ErrorBox error={save.error ?? remove.error} />}
    </form>
  );
}

function RightGroup({ label, rights, drafts, onToggle }: { label: string; rights: readonly Right[]; drafts: RoleDraft[]; onToggle: (roleId: string, right: Right, on: boolean) => void }) {
  return (
    <>
      <tr className="group">
        <th colSpan={drafts.length + 1} scope="colgroup">
          {label}
        </th>
      </tr>
      {rights.map((right) => (
        <tr key={right}>
          <th scope="row">{RIGHT_LABELS[right]}</th>
          {drafts.map((d) => (
            <td key={d.id} className="tick">
              <input type="checkbox" checked={d.rights.includes(right)} aria-label={`${d.name}: ${RIGHT_LABELS[right]}`} onChange={(e) => onToggle(d.id, right, e.target.checked)} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

function AddRole({ programId, roles }: { programId: string; roles: RoleRow[] }) {
  const refresh = useRefresh();
  const nameId = useId();
  const fromId = useId();
  const [name, setName] = useState('');
  const [from, setFrom] = useState('');
  useUnsavedChanges({ name }, { baseline: { name: '' } });
  const source = roles.find((r) => r.id === from);
  const taken = roles.some((r) => r.name.toLowerCase() === name.trim().toLowerCase());
  const add = useMutation({
    mutationFn: () => api(`/programs/${programId}/roles`, { method: 'POST', body: { name: name.trim(), venueAccess: source?.venueAccess ?? 'all', rights: source?.rights ?? ['program.read'] } }),
    onSuccess: async () => {
      setName('');
      setFrom('');
      await refresh();
    },
  });
  return (
    <section className="card" aria-label="Add a role">
      <div className="card-head">
        <h2>Add a role</h2>
        <span className="hint">Start blank, or from the rights of a role you already have</span>
      </div>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && !taken) add.mutate();
        }}
      >
        <div className="form-field">
          <label htmlFor={nameId}>Role name</label>
          <input id={nameId} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          {taken && <span className="hint risk-text">There is already a role with this name.</span>}
        </div>
        <div className="form-field">
          <label htmlFor={fromId}>Start from</label>
          <select
            id={fromId}
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              const picked = roles.find((r) => r.id === e.target.value);
              if (picked && !name.trim()) setName(copyName(picked.name, roles.map((r) => r.name)));
            }}
          >
            <option value="">A blank role</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
        <div className="form-check">
          <button type="submit" className="btn primary small" disabled={!name.trim() || taken || add.isPending}>
            {add.isPending ? 'Adding…' : 'Add role'}
          </button>
        </div>
      </form>
      {add.error && <ErrorBox error={add.error} />}
    </section>
  );
}
