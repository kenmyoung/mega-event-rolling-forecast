// Program setup: venues and their phase dates, the program's lists, the team
// and their roles, and the tiers that drive confidence bands. Each tab shows
// only to roles that can change it. The tab lives in the URL (?tab=…).

import { ROLE_LABELS, ROLES, REFERENCE_LISTS, type Role } from '@rolling-forecast/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useId, useState, type ReactNode } from 'react';
import { api, type Band, type Member, type Person, type Program, type ReferenceItem, type Venue } from '../api';
import { DeleteWithReason } from '../components/LineEditing';
import { useProgram } from '../components/Shell';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Skeletons } from '../components/ui';
import { date } from '../format';
import { FORECAST_KEYS, useReference, useVenues } from '../queries';
import { setupRoute, type SetupTab } from '../router';
import { PHASES, phaseOrderError, rowsToBands, toRows, type BandRow } from '../setup-rules';

const TABS: { key: SetupTab; label: string; cap: string }[] = [
  { key: 'venues', label: 'Venues', cap: 'venues.manage' },
  { key: 'lists', label: 'Lists', cap: 'reference.manage' },
  { key: 'team', label: 'Team', cap: 'members.manage' },
  { key: 'tiers', label: 'Tiers and phasing', cap: 'program.manage' },
];

export function SetupPage() {
  const { can } = useProgram();
  const { tab } = setupRoute.useSearch();
  const navigate = useNavigate();
  const tabs = TABS.filter((t) => can(t.cap));
  const current = tabs.find((t) => t.key === tab) ?? tabs[0];

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Program setup</h1>
          <p className="sub">Venues, lists, the team and tiers. Every change is recorded in the audit log.</p>
        </div>
      </header>
      {!current ? (
        <div className="error" role="alert">
          Your role does not include program setup.
        </div>
      ) : (
        <>
          <div className="tabs" role="tablist" aria-label="Setup" style={{ maxWidth: 560 }}>
            {tabs.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={t.key === current.key} onClick={() => navigate({ to: '.', search: (s: Record<string, unknown>) => ({ ...s, tab: t.key }) })}>
                {t.label}
              </button>
            ))}
          </div>
          {current.key === 'venues' && <VenuesTab />}
          {current.key === 'lists' && <ListsTab />}
          {current.key === 'team' && <TeamTab />}
          {current.key === 'tiers' && <TiersTab />}
        </>
      )}
    </>
  );
}

const useMembers = (programId: string) => useQuery({ queryKey: ['members', programId], queryFn: () => api<Member[]>(`/programs/${programId}/members`) });

function Field({ label, hint, wide, children }: { label: string; hint?: string; wide?: boolean; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={`form-field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

// -------------------------------------------------------------------- venues

function VenuesTab() {
  const { programId } = useProgram();
  const venues = useVenues(programId);
  const members = useMembers(programId);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Venue | null>(null);
  const edit = useDiscardGuard();
  const qc = useQueryClient();
  if (venues.error) return <ErrorBox error={venues.error} />;
  if (!venues.data) return <Skeletons count={1} />;
  const name = (id: string | null) => members.data?.find((m) => m.userId === id)?.displayName ?? '';
  const span = (v: Venue) => {
    const s = v.phaseDates.exclusiveUseStart ?? v.phaseDates.installStart;
    const e = v.phaseDates.derigEnd;
    return s && e ? `${date(s)} – ${date(e)}` : s ? `From ${date(s)}` : 'Not set';
  };
  return (
    <UnsavedScope scope={edit.scope}>
    <section className="card" aria-label="Venues">
      <div className="card-head">
        <h2>Venues</h2>
        {editing !== 'new' && (
          <button type="button" className="btn primary small" onClick={() => void edit.guard(() => (setEditing('new'), setRemoving(null)))}>
            Add venue
          </button>
        )}
      </div>
      {editing === 'new' && <VenueForm members={members.data ?? []} onDone={() => setEditing(null)} />}
      {!venues.data.length && editing !== 'new' ? (
        <p className="empty">No venues yet. Add the first one to start planning.</p>
      ) : (
        <div className="table-wrap">
          <table className="data" style={{ minWidth: 860 }}>
            <thead>
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th>Cluster</th>
                <th>Cluster manager</th>
                <th>Installation manager</th>
                <th>On site</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {venues.data.map((v) =>
                editing === v.id ? (
                  <tr key={v.id}>
                    <td colSpan={7}>
                      <VenueForm venue={v} members={members.data ?? []} onDone={() => setEditing(null)} />
                    </td>
                  </tr>
                ) : removing?.id === v.id ? (
                  <tr key={v.id}>
                    <td colSpan={7}>
                      <DeleteWithReason
                        what={`venue ${v.code}`}
                        path={`/programs/${programId}/venues/${v.id}`}
                        version={v.version}
                        onDone={async () => {
                          setRemoving(null);
                          await qc.invalidateQueries({ queryKey: ['venues', programId] });
                        }}
                        onCancel={() => setRemoving(null)}
                      />
                    </td>
                  </tr>
                ) : (
                  <tr key={v.id}>
                    <td className="mono">{v.code}</td>
                    <td>
                      {v.name}
                      {v.isShared && <span className="chip"> Shared</span>}
                    </td>
                    <td>{v.cluster}</td>
                    <td>{name(v.clusterManagerId)}</td>
                    <td>{name(v.installationManagerId)}</td>
                    <td>{span(v)}</td>
                    <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                      <button type="button" className="btn small" onClick={() => void edit.guard(() => (setEditing(v.id), setRemoving(null)))} aria-label={`Edit ${v.name}`}>
                        Edit
                      </button>{' '}
                      <button type="button" className="icon-btn" onClick={() => void edit.guard(() => (setRemoving(v), setEditing(null)))} aria-label={`Remove ${v.name}`} title="Remove">
                        ×
                      </button>
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
    </UnsavedScope>
  );
}

function VenueForm({ venue, members, onDone }: { venue?: Venue; members: Member[]; onDone: () => void }) {
  const { programId } = useProgram();
  const qc = useQueryClient();
  const [f, setF] = useState({
    code: venue?.code ?? '',
    name: venue?.name ?? '',
    cluster: venue?.cluster ?? '',
    isShared: venue?.isShared ?? false,
    clusterManagerId: venue?.clusterManagerId ?? '',
    installationManagerId: venue?.installationManagerId ?? '',
  });
  const [dates, setDates] = useState<Record<string, string>>({ ...(venue?.phaseDates ?? {}) });
  const { dirty } = useUnsavedChanges({ f, dates });
  const people = [...new Map(members.map((m) => [m.userId, m])).values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  const withRole = (role: string) => people.filter((p) => members.some((m) => m.userId === p.userId && m.role === role));
  const orderError = phaseOrderError(dates);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        code: f.code.trim(),
        name: f.name.trim(),
        cluster: f.cluster.trim(),
        isShared: f.isShared,
        clusterManagerId: f.clusterManagerId || null,
        installationManagerId: f.installationManagerId || null,
        phaseDates: Object.fromEntries(Object.entries(dates).filter(([, v]) => v)),
      };
      return venue
        ? api(`/programs/${programId}/venues/${venue.id}`, { method: 'PATCH', body: { ...body, version: venue.version } })
        : api(`/programs/${programId}/venues`, { method: 'POST', body });
    },
    onSuccess: async () => {
      await Promise.all(['venues', 'venue-plan'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      onDone();
    },
  });
  const managerSelect = (key: 'clusterManagerId' | 'installationManagerId', role: string) => (id: string) => {
    const preferred = withRole(role);
    const others = people.filter((p) => !preferred.includes(p));
    return (
      <select id={id} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })}>
        <option value="">Nobody yet</option>
        {preferred.length > 0 && (
          <optgroup label={ROLE_LABELS[role as Role]}>
            {preferred.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.displayName}
              </option>
            ))}
          </optgroup>
        )}
        {others.length > 0 && (
          <optgroup label="Other team members">
            {others.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.displayName}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    );
  };
  return (
    <form
      className="inline-form"
      aria-label={venue ? `Edit ${venue.name}` : 'New venue'}
      onSubmit={(e) => {
        e.preventDefault();
        if (!orderError) save.mutate();
      }}
    >
      <div className="form-grid">
        <Field label="Code">{(id) => <input id={id} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required maxLength={32} />}</Field>
        <Field label="Name" wide>
          {(id) => <input id={id} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={200} />}
        </Field>
        <Field label="Cluster">{(id) => <input id={id} value={f.cluster} onChange={(e) => setF({ ...f, cluster: e.target.value })} maxLength={100} />}</Field>
        <Field label="Cluster manager">{managerSelect('clusterManagerId', 'venue_cluster_manager')}</Field>
        <Field label="Installation manager">{managerSelect('installationManagerId', 'installation_manager')}</Field>
        <label className="form-check">
          <input type="checkbox" checked={f.isShared} onChange={(e) => setF({ ...f, isShared: e.target.checked })} /> Shared venue
        </label>
      </div>
      <h3 className="mini-head" style={{ marginTop: 16 }}>
        Phase dates
      </h3>
      <div className="form-grid">
        {PHASES.map((p) => (
          <Field key={p.key} label={p.label}>
            {(id) => <input id={id} type="date" value={dates[p.key] ?? ''} onChange={(e) => setDates({ ...dates, [p.key]: e.target.value })} aria-invalid={!!orderError || undefined} />}
          </Field>
        ))}
      </div>
      {orderError && (
        <p className="hint risk-text" role="alert">
          {orderError}.
        </p>
      )}
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={save.isPending || !f.code.trim() || !f.name.trim() || !!orderError}>
          {save.isPending ? 'Saving…' : venue ? 'Save venue' : 'Add venue'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

// --------------------------------------------------------------------- lists

const LIST_LABELS: Record<string, { name: string; hint: string }> = {
  workstream: { name: 'Workstreams', hint: 'The top level of every forecast line' },
  category: { name: 'Categories', hint: 'Within a workstream' },
  subcategory: { name: 'Subcategories', hint: 'Within a category' },
  unit: { name: 'Units', hint: 'Units of measure for quantities' },
  labor_phase: { name: 'Labor phases', hint: 'Phases labor rows are planned in' },
};

function ListsTab() {
  const { programId } = useProgram();
  const ref = useReference(programId);
  if (ref.error) return <ErrorBox error={ref.error} />;
  if (!ref.data) return <Skeletons count={2} />;
  return (
    <div className="lists-grid">
      {REFERENCE_LISTS.map((l) => (
        <ListCard key={l} list={l} items={ref.data.filter((r) => r.list === l)} />
      ))}
    </div>
  );
}

function ListCard({ list, items }: { list: string; items: ReferenceItem[] }) {
  const { programId } = useProgram();
  const qc = useQueryClient();
  const [value, setValue] = useState('');
  useUnsavedChanges(value.trim(), { baseline: '' });
  const id = useId();
  const refresh = () => qc.invalidateQueries({ queryKey: ['reference', programId] });
  const add = useMutation({
    mutationFn: () => api(`/programs/${programId}/reference`, { method: 'POST', body: { list, value: value.trim(), sortOrder: (items.at(-1)?.sortOrder ?? -1) + 1 } }),
    onSuccess: async () => {
      setValue('');
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (r: ReferenceItem) => api(`/programs/${programId}/reference/${r.id}`, { method: 'DELETE', body: { reason: 'Removed on the setup screen', version: r.version } }),
    onSuccess: refresh,
  });
  const dupe = items.some((i) => i.value.toLowerCase() === value.trim().toLowerCase());
  const meta = LIST_LABELS[list] ?? { name: list, hint: '' };
  return (
    <section className="card" aria-label={meta.name}>
      <div className="card-head">
        <h2>{meta.name}</h2>
        <span className="hint">{meta.hint}</span>
      </div>
      <ul className="chip-list">
        {items.map((r) => (
          <li key={r.id} className="chip">
            {r.value}
            <button type="button" className="chip-x" onClick={() => remove.mutate(r)} aria-label={`Remove ${r.value}`} disabled={remove.isPending}>
              ×
            </button>
          </li>
        ))}
        {!items.length && <li className="hint">None yet</li>}
      </ul>
      <form
        className="action-bar"
        style={{ marginTop: 12 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim() && !dupe) add.mutate();
        }}
      >
        <label htmlFor={id} className="visually-hidden">
          New {meta.name.toLowerCase()} entry
        </label>
        <input id={id} className="field" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Add an entry" maxLength={100} style={{ flex: 1, minWidth: 0 }} />
        <button type="submit" className="btn small" disabled={!value.trim() || dupe || add.isPending}>
          Add
        </button>
      </form>
      {dupe && <p className="hint">Already in the list.</p>}
      {(add.error || remove.error) && <ErrorBox error={add.error ?? remove.error} />}
    </section>
  );
}

// ---------------------------------------------------------------------- team

function TeamTab() {
  const { programId } = useProgram();
  const members = useMembers(programId);
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: (m: Member) => api(`/programs/${programId}/members/${m.userId}/${m.role}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['members', programId] }),
  });
  if (members.error) return <ErrorBox error={members.error} />;
  if (!members.data) return <Skeletons count={1} />;
  const people = [...new Map(members.data.map((m) => [m.userId, m])).values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  return (
    <>
      <AddMember members={members.data} />
      <section className="card" aria-label="Team">
        <div className="card-head">
          <h2>Team</h2>
          <span className="hint">
            {people.length} {people.length === 1 ? 'person' : 'people'}
          </span>
        </div>
        <div className="table-wrap">
          <table className="data" style={{ minWidth: 640 }}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Roles</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.userId}>
                  <td>{p.displayName}</td>
                  <td>{p.email}</td>
                  <td>
                    <ul className="chip-list">
                      {members.data
                        .filter((m) => m.userId === p.userId)
                        .map((m) => (
                          <li key={m.role} className="chip blue">
                            {ROLE_LABELS[m.role as Role] ?? m.role}
                            <button type="button" className="chip-x" onClick={() => remove.mutate(m)} aria-label={`Remove ${ROLE_LABELS[m.role as Role]} role from ${p.displayName}`} disabled={remove.isPending}>
                              ×
                            </button>
                          </li>
                        ))}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {remove.error && <ErrorBox error={remove.error} />}
      </section>
    </>
  );
}

function AddMember({ members }: { members: Member[] }) {
  const { programId } = useProgram();
  const qc = useQueryClient();
  const everyone = useQuery({ queryKey: ['users'], queryFn: () => api<Person[]>('/users') });
  const [who, setWho] = useState('');
  const [role, setRole] = useState<Role>('area_manager');
  const [person, setPerson] = useState({ displayName: '', email: '' });
  useUnsavedChanges({ who, person }, { baseline: { who: '', person: { displayName: '', email: '' } } });
  const isNew = who === 'new';
  const add = useMutation({
    mutationFn: async () => {
      // Someone "new" who is already set up (same email) is simply added.
      const known = everyone.data?.find((u) => u.email.toLowerCase() === person.email.trim().toLowerCase());
      const userId = !isNew ? who : known ? known.id : (await api<Person>('/users', { method: 'POST', body: person })).id;
      return api(`/programs/${programId}/members`, { method: 'POST', body: { userId, role } });
    },
    onSuccess: async () => {
      setWho('');
      setPerson({ displayName: '', email: '' });
      await Promise.all(['members', 'users'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  const already = !isNew && members.some((m) => m.userId === who && m.role === role);
  const ready = isNew ? person.displayName.trim() && /\S+@\S+\.\S+/.test(person.email) : !!who && !already;
  return (
    <section className="card" aria-label="Add to the team">
      <div className="card-head">
        <h2>Add to the team</h2>
        <span className="hint">People sign in with their work email</span>
      </div>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) add.mutate();
        }}
      >
        <Field label="Person">
          {(id) => (
            <select id={id} value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">Choose…</option>
              <option value="new">Someone new…</option>
              {everyone.data?.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName} ({u.email})
                </option>
              ))}
            </select>
          )}
        </Field>
        {isNew && (
          <>
            <Field label="Name">{(id) => <input id={id} value={person.displayName} onChange={(e) => setPerson({ ...person, displayName: e.target.value })} />}</Field>
            <Field label="Work email">{(id) => <input id={id} type="email" value={person.email} onChange={(e) => setPerson({ ...person, email: e.target.value })} />}</Field>
          </>
        )}
        <Field label="Role">
          {(id) => (
            <select id={id} value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className="form-check">
          <button type="submit" className="btn primary small" disabled={!ready || add.isPending}>
            {add.isPending ? 'Adding…' : 'Add'}
          </button>
        </div>
      </form>
      {already && <p className="hint">They already have this role.</p>}
      {(add.error || everyone.error) && <ErrorBox error={add.error ?? everyone.error} />}
    </section>
  );
}

// --------------------------------------------------------------------- tiers

type BandKey = 'quantity' | 'clientRate' | 'supplierRate' | 'lumpSum';
const BAND_LISTS: { key: BandKey; name: string; hint: string }[] = [
  { key: 'quantity', name: 'Quantity tiers', hint: 'How firm a quantity is, weakest first' },
  { key: 'clientRate', name: 'Client rate tiers', hint: 'Agreement status of client rates' },
  { key: 'supplierRate', name: 'Supplier rate tiers', hint: 'Status of supplier rates' },
  { key: 'lumpSum', name: 'Lump-sum tiers', hint: 'Firmness of lump-sum amounts' },
];

function TiersTab() {
  const { program } = useProgram();
  // Kept here: a save bumps the version, which starts a fresh form.
  const [saved, setSaved] = useState(false);
  if (!program) return <Skeletons count={2} />;
  return <TiersForm key={program.version} program={program} saved={saved} setSaved={setSaved} />;
}

function TiersForm({ program, saved, setSaved }: { program: Program; saved: boolean; setSaved: (v: boolean) => void }) {
  const qc = useQueryClient();
  const b = program.bands;
  const [rows, setRows] = useState<Record<BandKey, BandRow[]>>({ quantity: toRows(b.quantity), clientRate: toRows(b.clientRate), supplierRate: toRows(b.supplierRate), lumpSum: toRows(b.lumpSum) });
  const [planTiers, setPlanTiers] = useState({ submitted: program.venuePlanTiers?.submitted ?? '', signedOff: program.venuePlanTiers?.signedOff ?? '' });
  const [phasing, setPhasing] = useState({ start: program.phasingStart, months: String(program.phasingMonths), currency: program.currency, execs: !!program.executivesSeeCosts });
  const { dirty } = useUnsavedChanges({ rows, planTiers, phasing });
  const checked = Object.fromEntries(BAND_LISTS.map((l) => [l.key, rowsToBands(rows[l.key])])) as Record<BandKey, ReturnType<typeof rowsToBands>>;
  const firstError = BAND_LISTS.map((l) => ('error' in checked[l.key] ? `${l.name}: ${(checked[l.key] as { error: string }).error}` : null)).find(Boolean);
  const months = Number(phasing.months);
  const phasingError = !/^\d{4}-\d{2}$/.test(phasing.start) ? 'Choose the month phasing starts' : !(months >= 1 && months <= 120) ? 'Months must be 1 to 120' : !/^[A-Za-z]{3}$/.test(phasing.currency) ? 'Currency is a 3-letter code' : null;
  const qtyTiers = rows.quantity.map((r) => r.tier.trim()).filter(Boolean);

  const save = useMutation({
    mutationFn: () =>
      api<Program>(`/programs/${program.id}`, {
        method: 'PATCH',
        body: {
          version: program.version,
          bands: Object.fromEntries(BAND_LISTS.map((l) => [l.key, (checked[l.key] as { bands: Band[] }).bands])),
          venuePlanTiers: { ...(planTiers.submitted ? { submitted: planTiers.submitted } : {}), ...(planTiers.signedOff ? { signedOff: planTiers.signedOff } : {}) },
          phasingStart: phasing.start,
          phasingMonths: months,
          currency: phasing.currency.toUpperCase(),
          executivesSeeCosts: phasing.execs,
        },
      }),
    onSuccess: async () => {
      setSaved(true);
      await Promise.all([...new Set(['programs', ...FORECAST_KEYS, 'contingency', 'risks'])].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });

  const edit = (key: BandKey, next: BandRow[]) => {
    setSaved(false);
    setRows({ ...rows, [key]: next });
  };

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!firstError && !phasingError) save.mutate();
      }}
    >
      <p className="hint">
        Each tier's low and high percentages set the downside and upside bands. Rows keep the tier name they were entered with, so renaming or removing a tier that rows already use leaves those rows with no band until they are moved to another tier.
      </p>
      <div className="lists-grid tiers-grid">
        {BAND_LISTS.map((l) => (
          <BandEditor key={l.key} name={l.name} hint={l.hint} rows={rows[l.key]} onChange={(r) => edit(l.key, r)} />
        ))}
      </div>

      <section className="card" aria-label="Venue plans">
        <div className="card-head">
          <h2>Venue plans</h2>
          <span className="hint">The quantity tier rows move to as a venue plan firms up</span>
        </div>
        <div className="form-grid">
          {(['submitted', 'signedOff'] as const).map((k) => (
            <Field key={k} label={k === 'submitted' ? 'When submitted' : 'When signed off'} hint={planTiers[k] ? undefined : `Default: the ${k === 'submitted' ? '2nd' : '3rd'} quantity tier`}>
              {(id) => (
                <select
                  id={id}
                  value={planTiers[k]}
                  onChange={(e) => {
                    setSaved(false);
                    setPlanTiers({ ...planTiers, [k]: e.target.value });
                  }}
                >
                  <option value="">Default</option>
                  {qtyTiers.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              )}
            </Field>
          ))}
        </div>
      </section>

      <section className="card" aria-label="Phasing and currency">
        <div className="card-head">
          <h2>Phasing and currency</h2>
        </div>
        <div className="form-grid">
          <Field label="Phasing starts">
            {(id) => (
              <input
                id={id}
                type="month"
                value={phasing.start}
                onChange={(e) => {
                  setSaved(false);
                  setPhasing({ ...phasing, start: e.target.value });
                }}
              />
            )}
          </Field>
          <Field label="Months to phase over">
            {(id) => (
              <input
                id={id}
                type="number"
                min={1}
                max={120}
                value={phasing.months}
                onChange={(e) => {
                  setSaved(false);
                  setPhasing({ ...phasing, months: e.target.value });
                }}
              />
            )}
          </Field>
          <Field label="Currency">
            {(id) => (
              <input
                id={id}
                value={phasing.currency}
                maxLength={3}
                style={{ textTransform: 'uppercase' }}
                onChange={(e) => {
                  setSaved(false);
                  setPhasing({ ...phasing, currency: e.target.value });
                }}
              />
            )}
          </Field>
          <label className="form-check">
            <input
              type="checkbox"
              checked={phasing.execs}
              onChange={(e) => {
                setSaved(false);
                setPhasing({ ...phasing, execs: e.target.checked });
              }}
            />
            Executive viewers see costs
          </label>
        </div>
      </section>

      <div className="action-bar">
        <button type="submit" className="btn primary" disabled={!!firstError || !!phasingError || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save tiers and phasing'}
        </button>
        <UnsavedNote dirty={dirty && !save.isPending} />
        {(firstError || phasingError) && <span className="hint risk-text">{firstError ?? phasingError}</span>}
        {saved && !save.isPending && (
          <span className="hint" role="status">
            Saved.
          </span>
        )}
      </div>
      {save.error && <ErrorBox error={save.error} />}
    </form>
  );
}

function BandEditor({ name, hint, rows, onChange }: { name: string; hint: string; rows: BandRow[]; onChange: (r: BandRow[]) => void }) {
  const set = (i: number, patch: Partial<BandRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...rows];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    onChange(next);
  };
  return (
    <section className="card" aria-label={name}>
      <div className="card-head">
        <h2>{name}</h2>
        <span className="hint">{hint}</span>
      </div>
      {rows.length ? (
        <table className="data compact band-table">
          <thead>
            <tr>
              <th>Tier</th>
              <th className="num">Low %</th>
              <th className="num">High %</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>
                  <input className="field" value={r.tier} onChange={(e) => set(i, { tier: e.target.value })} aria-label={`${name} ${i + 1} name`} maxLength={60} />
                </td>
                <td className="num">
                  <input className="field num" inputMode="decimal" value={r.low} onChange={(e) => set(i, { low: e.target.value })} aria-label={`${r.tier || `Tier ${i + 1}`} low %`} />
                </td>
                <td className="num">
                  <input className="field num" inputMode="decimal" value={r.high} onChange={(e) => set(i, { high: e.target.value })} aria-label={`${r.tier || `Tier ${i + 1}`} high %`} />
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button type="button" className="icon-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${r.tier} up`}>
                    ↑
                  </button>
                  <button type="button" className="icon-btn" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`Move ${r.tier} down`}>
                    ↓
                  </button>
                  <button type="button" className="icon-btn" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.tier}`}>
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="hint">No tiers yet.</p>
      )}
      <button type="button" className="btn small" style={{ marginTop: 8 }} onClick={() => onChange([...rows, { tier: '', low: '0', high: '0' }])}>
        Add tier
      </button>
    </section>
  );
}
