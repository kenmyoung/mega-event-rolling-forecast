// Program setup: venues and their phase dates, the program's lists, the team,
// roles and rights, and the tier percentages that drive confidence bands. Each
// tab shows only to people with the right to change it. The tab lives in the
// URL (?tab=…).

import { COST_TIER_LISTS, PLAN_TIERS, REFERENCE_LISTS, windowsSpan, type TierList } from '@rolling-forecast/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId, useState, type ReactNode } from 'react';
import { api, type Band, type Member, type Person, type Program, type ReferenceItem, type Venue } from '../api';
import { DeleteWithReason } from '../components/LineEditing';
import { useProgram } from '../components/Shell';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Skeletons } from '../components/ui';
import { date } from '../format';
import { FORECAST_KEYS, useMembers, useReference, useRoles, useVenues } from '../queries';
import { setupRoute, type SetupTab } from '../router';
import { rowsToBands, toRows, type BandRow } from '../setup-rules';
import { PersonPicker } from '../components/PersonPicker';
import { DayTypesTab } from '../components/DayTypesSetup';
import { RolesTab } from './RolesRights';

const TABS: { key: SetupTab; label: string; cap: string }[] = [
  { key: 'venues', label: 'Venues', cap: 'venues.manage' },
  { key: 'lists', label: 'Lists', cap: 'reference.manage' },
  { key: 'team', label: 'Team', cap: 'members.manage' },
  { key: 'roles', label: 'Roles & Rights', cap: 'roles.manage' },
  { key: 'tiers', label: 'Tiers and phasing', cap: 'program.manage' },
  { key: 'days', label: 'Day types', cap: 'catalog.manage' },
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
          <p className="sub">Venues, lists, the team, roles and rights, tiers and day types. Every change is recorded in the audit log.</p>
        </div>
      </header>
      {!current ? (
        <div className="error" role="alert">
          Your roles do not include program setup.
        </div>
      ) : (
        <>
          <div className="tabs" role="tablist" aria-label="Setup" style={{ maxWidth: 820 }}>
            {tabs.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={t.key === current.key} onClick={() => navigate({ to: '.', search: (s: Record<string, unknown>) => ({ ...s, tab: t.key }) })}>
                {t.label}
              </button>
            ))}
          </div>
          {current.key === 'venues' && <VenuesTab />}
          {current.key === 'lists' && <ListsTab />}
          {current.key === 'team' && <TeamTab />}
          {current.key === 'roles' && <RolesTab />}
          {current.key === 'tiers' && <TiersTab />}
          {current.key === 'days' && <DayTypesTab />}
        </>
      )}
    </>
  );
}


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
  const name = (id: string | null) => members.data?.find((m) => m.userId === id)?.displayName;
  const person = (id: string | null) => name(id) ?? <span className="muted">Nobody yet</span>;
  const span = (v: Venue) => {
    const s = windowsSpan(v.windows);
    return s ? `${date(s.start)} – ${date(s.end)}` : <span className="muted">No windows yet</span>;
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
      <p className="hint" style={{ marginTop: 0 }}>
        Create each venue and name its Venue Owner. The owner keeps the address, contact, Install Manager and windows on the venue’s page in Venue plans.
      </p>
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
                <th>Venue Owner</th>
                <th>Install Manager</th>
                <th>Windows</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {venues.data.map((v) =>
                editing === v.id ? (
                  <tr key={v.id}>
                    <td colSpan={6}>
                      <VenueForm venue={v} members={members.data ?? []} onDone={() => setEditing(null)} />
                    </td>
                  </tr>
                ) : removing?.id === v.id ? (
                  <tr key={v.id}>
                    <td colSpan={6}>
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
                      {v.isShared ? (
                        v.name
                      ) : (
                        <Link to="/p/$programId/venues/$venueId" params={{ programId, venueId: v.id }}>
                          {v.name}
                        </Link>
                      )}
                      {v.isShared && <span className="chip"> Shared</span>}
                      {v.city && <div className="hint">{v.city}</div>}
                    </td>
                    <td>{v.isShared ? '' : person(v.ownerId)}</td>
                    <td>{v.isShared ? '' : person(v.installManagerId)}</td>
                    <td>{v.isShared ? '' : span(v)}</td>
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
    isShared: venue?.isShared ?? false,
    ownerId: venue?.ownerId ?? '',
  });
  const { dirty } = useUnsavedChanges({ f });
  const save = useMutation({
    mutationFn: () => {
      const body = { code: f.code.trim(), name: f.name.trim(), isShared: f.isShared, ownerId: f.isShared ? null : f.ownerId || null };
      return venue
        ? api(`/programs/${programId}/venues/${venue.id}`, { method: 'PATCH', body: { ...body, version: venue.version } })
        : api(`/programs/${programId}/venues`, { method: 'POST', body });
    },
    onSuccess: async () => {
      await Promise.all(['venues', 'venue-plan'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      onDone();
    },
  });
  return (
    <form
      className="inline-form"
      aria-label={venue ? `Edit ${venue.name}` : 'New venue'}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="form-grid">
        <Field label="Code">{(id) => <input id={id} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required maxLength={32} />}</Field>
        <Field label="Name" wide>
          {(id) => <input id={id} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={200} />}
        </Field>
        {!f.isShared && (
          <Field label="Venue Owner" hint="Anyone on the team. They keep this venue’s details and windows.">
            {(id) => <PersonPicker id={id} value={f.ownerId} onChange={(ownerId) => setF({ ...f, ownerId })} members={members} />}
          </Field>
        )}
        <label className="form-check">
          <input type="checkbox" checked={f.isShared} onChange={(e) => setF({ ...f, isShared: e.target.checked })} /> Shared venue (holds program-wide lines)
        </label>
      </div>
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={save.isPending || !f.code.trim() || !f.name.trim()}>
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
    mutationFn: (m: Member) => api(`/programs/${programId}/members/${m.userId}/${m.roleId}`, { method: 'DELETE' }),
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
                          <li key={m.roleId} className="chip blue">
                            {m.role}
                            <button type="button" className="chip-x" onClick={() => remove.mutate(m)} aria-label={`Remove ${m.role} role from ${p.displayName}`} disabled={remove.isPending}>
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
  const roles = useRoles(programId);
  const [picked, setRole] = useState('');
  // Nothing is assumed about which role fits: the person adding picks one.
  const role = roles.data?.roles.some((r) => r.id === picked) ? picked : '';
  const [person, setPerson] = useState({ displayName: '', email: '' });
  useUnsavedChanges({ who, person }, { baseline: { who: '', person: { displayName: '', email: '' } } });
  const isNew = who === 'new';
  const add = useMutation({
    mutationFn: async () => {
      // Someone "new" who is already set up (same email) is simply added.
      const known = everyone.data?.find((u) => u.email.toLowerCase() === person.email.trim().toLowerCase());
      const userId = !isNew ? who : known ? known.id : (await api<Person>('/users', { method: 'POST', body: person })).id;
      return api(`/programs/${programId}/members`, { method: 'POST', body: { userId, roleId: role } });
    },
    onSuccess: async () => {
      setWho('');
      setPerson({ displayName: '', email: '' });
      await Promise.all(['members', 'users', 'roles'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  const already = !isNew && !!role && members.some((m) => m.userId === who && m.roleId === role);
  const ready = !!role && (isNew ? person.displayName.trim() && /\S+@\S+\.\S+/.test(person.email) : !!who && !already);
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
            <select id={id} value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">Choose…</option>
              {roles.data?.roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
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
      {(add.error || everyone.error || roles.error) && <ErrorBox error={add.error ?? everyone.error ?? roles.error} />}
    </section>
  );
}

// --------------------------------------------------------------------- tiers

type BandKey = TierList;
const BAND_LISTS: { key: BandKey; name: string; hint: string }[] = [
  { key: 'quantity', name: 'Quantity tiers', hint: 'How firm a quantity is' },
  { key: 'clientRate', name: 'Client rate tiers', hint: 'How firm a client rate is' },
  { key: 'supplierRate', name: 'Supplier rate tiers', hint: 'How firm a supplier cost is' },
  { key: 'costCommitment', name: 'Cost commitment tiers', hint: 'How firm a cost outside the rate cards is' },
  { key: 'revenueCommitment', name: 'Revenue commitment tiers', hint: 'Lump-sum revenue, until every line uses the quantity tiers' },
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
  // Cost-side lists are sent only to people who see costs, so only the lists received are shown and saved.
  const lists = BAND_LISTS.filter((l) => b[l.key] && (b.supplierRate || !COST_TIER_LISTS.includes(l.key)));
  const [rows, setRows] = useState<Partial<Record<BandKey, BandRow[]>>>(() => Object.fromEntries(lists.map((l) => [l.key, toRows(b[l.key])])));
  const [phasing, setPhasing] = useState({ start: program.phasingStart, months: String(program.phasingMonths), currency: program.currency });
  const { dirty } = useUnsavedChanges({ rows, phasing });
  const checked = Object.fromEntries(lists.map((l) => [l.key, rowsToBands(rows[l.key] ?? [])])) as Record<BandKey, ReturnType<typeof rowsToBands>>;
  const firstError = lists.map((l) => ('error' in checked[l.key] ? `${l.name}: ${(checked[l.key] as { error: string }).error}` : null)).find(Boolean);
  const months = Number(phasing.months);
  const phasingError = !/^\d{4}-\d{2}$/.test(phasing.start) ? 'Choose the month phasing starts' : !(months >= 1 && months <= 120) ? 'Months must be 1 to 120' : !/^[A-Za-z]{3}$/.test(phasing.currency) ? 'Currency is a 3-letter code' : null;

  const save = useMutation({
    mutationFn: () =>
      api<Program>(`/programs/${program.id}`, {
        method: 'PATCH',
        body: {
          version: program.version,
          bands: Object.fromEntries(lists.map((l) => [l.key, (checked[l.key] as { bands: Band[] }).bands])),
          phasingStart: phasing.start,
          phasingMonths: months,
          currency: phasing.currency.toUpperCase(),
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
        Tiers say how firm a figure is, least firm first. Their names and order are the same in every program and cannot be changed, so nothing that uses a tier can be left without one. Set the low and high percentages each tier puts around a figure.
      </p>
      <div className="lists-grid tiers-grid">
        {lists.map((l) => (
          <BandEditor key={l.key} name={l.name} hint={l.hint} rows={rows[l.key] ?? []} onChange={(r) => edit(l.key, r)} />
        ))}
      </div>

      <section className="card" aria-label="Venue plans">
        <div className="card-head">
          <h2>Venue plans</h2>
          <span className="hint">How a venue plan firms up its quantities</span>
        </div>
        <p className="hint">
          Submitting a venue plan to the client moves its rows up to {PLAN_TIERS.submitted}. Recording the client's sign-off moves them up to {PLAN_TIERS.signedOff}. These moves are the same in every program.
        </p>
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
  return (
    <section className="card" aria-label={name}>
      <div className="card-head">
        <h2>{name}</h2>
        <span className="hint">{hint}</span>
      </div>
      <table className="data compact band-table">
        <thead>
          <tr>
            <th>Tier</th>
            <th className="num">Low %</th>
            <th className="num">High %</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.tier}>
              <th scope="row" style={{ fontWeight: 500, color: 'var(--ink)' }}>
                {r.tier}
              </th>
              <td className="num">
                <input className="field num" inputMode="decimal" value={r.low} onChange={(e) => set(i, { low: e.target.value })} aria-label={`${r.tier} low %`} />
              </td>
              <td className="num">
                <input className="field num" inputMode="decimal" value={r.high} onChange={(e) => set(i, { high: e.target.value })} aria-label={`${r.tier} high %`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
