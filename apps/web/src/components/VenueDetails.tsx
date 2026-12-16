// A venue's own details and windows, shown on its Venue plan page. The venue's
// Venue Owner (and anyone who manages venues) keeps them here; everyone else
// who can see the venue reads them.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { sortWindowsByStart, windowOverlaps } from '@rolling-forecast/domain';
import { useId, useState, type ReactNode } from 'react';
import { api, type VenuePlan } from '../api';
import { date } from '../format';
import { useMembers, useReference } from '../queries';
import { blankWindow, daysIn, moveRow, overlapNotes, toWindowBody, toWindowRows, windowErrors, windowHold, type WindowRow } from '../venue-windows';
import { ListSelect, listChoices } from './ItemEditor';
import { PersonPicker } from './PersonPicker';
import { UnsavedNote, useUnsavedChanges } from './Unsaved';
import { ErrorBox } from './ui';

function Field({ label, wide, children }: { label: string; wide?: boolean; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={`form-field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

const nobody = <span className="muted">Nobody yet</span>;

function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all(['venue-plan', 'venues'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

// ---------------------------------------------------------------- details

export function VenueDetailsCard({ plan, programId }: { plan: VenuePlan; programId: string }) {
  const [editing, setEditing] = useState(false);
  const v = plan.venue;
  const address = [v.addressLine1, v.addressLine2, [v.city, v.region, v.postalCode].filter(Boolean).join(', '), v.country].filter(Boolean);
  return (
    <section className="card" aria-label="Venue details">
      <div className="card-head">
        <h2>Venue details</h2>
        {plan.canEditDetails && !editing && (
          <button type="button" className="btn small" onClick={() => setEditing(true)}>
            Edit details
          </button>
        )}
      </div>
      {editing ? (
        <DetailsForm plan={plan} programId={programId} onDone={() => setEditing(false)} />
      ) : (
        <dl className="venue-facts">
          <div>
            <dt>Venue Owner</dt>
            <dd>{v.ownerName ?? nobody}</dd>
          </div>
          <div>
            <dt>Install Manager</dt>
            <dd>{v.installManagerName ?? nobody}</dd>
          </div>
          <div>
            <dt>Venue contact</dt>
            <dd>
              {v.contactName || v.contactPhone || v.contactEmail ? (
                <>
                  {v.contactName && <div>{v.contactName}</div>}
                  {v.contactPhone && (
                    <div>
                      <a href={`tel:${v.contactPhone.replace(/[^\d+]/g, '')}`}>{v.contactPhone}</a>
                    </div>
                  )}
                  {v.contactEmail && (
                    <div>
                      <a href={`mailto:${v.contactEmail}`}>{v.contactEmail}</a>
                    </div>
                  )}
                </>
              ) : (
                <span className="muted">Not set</span>
              )}
            </dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd>{address.length ? address.map((l) => <div key={l}>{l}</div>) : <span className="muted">Not set</span>}</dd>
          </div>
          {v.cluster && (
            <div>
              <dt>Cluster</dt>
              <dd>{v.cluster}</dd>
            </div>
          )}
        </dl>
      )}
    </section>
  );
}

function DetailsForm({ plan, programId, onDone }: { plan: VenuePlan; programId: string; onDone: () => void }) {
  const v = plan.venue;
  const members = useMembers(programId);
  const lists = useReference(programId);
  const refresh = useRefresh();
  const [f, setF] = useState({
    addressLine1: v.addressLine1, addressLine2: v.addressLine2, city: v.city, region: v.region, postalCode: v.postalCode, country: v.country,
    contactName: v.contactName, contactPhone: v.contactPhone, contactEmail: v.contactEmail, installManagerId: v.installManagerId ?? '', clusterId: v.clusterId ?? '',
  });
  const { dirty } = useUnsavedChanges(f);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = useMutation({
    mutationFn: () => api(`/programs/${programId}/venues/${v.id}/details`, { method: 'PUT', body: { ...f, installManagerId: f.installManagerId || null, clusterId: f.clusterId || null, version: v.version } }),
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const clusterId = useId();
  const input = (k: keyof typeof f, max: number, type = 'text') => (id: string) => <input id={id} type={type} value={f[k]} onChange={set(k)} maxLength={max} />;
  return (
    <form
      aria-label="Edit venue details"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h3 className="mini-head">People</h3>
      <div className="form-grid">
        <Field label="Install Manager">
          {(id) => <PersonPicker id={id} value={f.installManagerId} onChange={(installManagerId) => setF({ ...f, installManagerId })} members={members.data ?? []} />}
        </Field>
        <div className="form-field">
          <label htmlFor={clusterId}>Cluster</label>
          <ListSelect id={clusterId} items={lists.data} list="cluster" value={f.clusterId} onChange={(id) => setF({ ...f, clusterId: id })} />
          {lists.data && !listChoices(lists.data, 'cluster', f.clusterId).length && <span className="hint">The Clusters list is empty. Clusters are added on Program setup, under Lists.</span>}
        </div>
      </div>
      <h3 className="mini-head" style={{ marginTop: 16 }}>
        Venue contact
      </h3>
      <div className="form-grid">
        <Field label="Name">{input('contactName', 200)}</Field>
        <Field label="Phone">{input('contactPhone', 40, 'tel')}</Field>
        <Field label="Email">{input('contactEmail', 200, 'email')}</Field>
      </div>
      <h3 className="mini-head" style={{ marginTop: 16 }}>
        Address
      </h3>
      <div className="form-grid">
        <Field label="Street address" wide>{input('addressLine1', 200)}</Field>
        <Field label="Address line 2" wide>{input('addressLine2', 200)}</Field>
        <Field label="City">{input('city', 100)}</Field>
        <Field label="Region / state">{input('region', 100)}</Field>
        <Field label="Postal code">{input('postalCode', 20)}</Field>
        <Field label="Country">{input('country', 100)}</Field>
      </div>
      {save.error ? <ErrorBox error={save.error} /> : null}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save details'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- windows

export function WindowsCard({ plan, programId }: { plan: VenuePlan; programId: string }) {
  const [editing, setEditing] = useState(false);
  const list = plan.venue.windows;
  const overlaps = windowOverlaps(list);
  return (
    <section className="card" aria-label="Windows">
      <div className="card-head">
        <h2>Windows</h2>
        {!editing && <span className="hint">A window with a phase is one labor rows can be placed on. One without is information only. They may overlap.</span>}
        {plan.canEditDetails && !editing && list.length > 0 && (
          <button type="button" className="btn small" onClick={() => setEditing(true)}>
            Edit windows
          </button>
        )}
      </div>
      {plan.windowsChangedSinceSignOff && !editing && <p className="callout warn small">Windows changed since the client signed off this plan.</p>}
      {editing ? (
        <WindowsEditor plan={plan} programId={programId} onDone={() => setEditing(false)} />
      ) : list.length === 0 ? (
        <div className="empty">
          No windows yet.
          {plan.canEditDetails && (
            <>
              {' '}
              <button type="button" className="btn small" onClick={() => setEditing(true)}>
                Add window
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th style={{ width: 40 }}>#</th>
                <th>Window</th>
                <th>Phase</th>
                <th>Start</th>
                <th>End</th>
                <th className="num">Days</th>
                <th className="num">Labor rows</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((w, i) => (
                <tr key={w.id} className={w.phaseId ? undefined : 'window-info'}>
                  <td className="muted">{i + 1}</td>
                  <td>{w.phaseId ? <strong>{w.label}</strong> : w.label}</td>
                  <td>{w.phaseId ? w.phase : <span className="muted">Information only</span>}</td>
                  <td>{date(w.start)}</td>
                  <td>{date(w.end)}</td>
                  <td className="num">{daysIn(w.start, w.end)}</td>
                  <td className="num">{w.rows ? w.rows : ''}</td>
                  <td className="hint">{overlaps.has(w.id) ? `Overlaps ${overlaps.get(w.id)!.join(', ')}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function WindowsEditor({ plan, programId, onDone }: { plan: VenuePlan; programId: string; onDone: () => void }) {
  const refresh = useRefresh();
  const lists = useReference(programId);
  const formId = useId();
  const saved = plan.venue.windows;
  const [rows, setRows] = useState<WindowRow[]>(() => {
    const start = toWindowRows(saved);
    return start.length ? start : [blankWindow()];
  });
  // What saving would reprice, shown before anything is saved.
  const [effect, setEffect] = useState<{ rows: number; signedOff: number } | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(rows.length === 1 && !rows[0]!.label ? rows[0]!.key : null);
  const { dirty } = useUnsavedChanges(rows.map(({ key, ...r }) => (void key, r)), { baseline: toWindowRows(saved).map(({ key, ...r }) => (void key, r)) });
  const errors = windowErrors(rows);
  const notes = overlapNotes(rows);
  // Keep keyboard focus on the row that moved, so pressing the same button again keeps moving it.
  const move = (i: number, delta: number) => {
    const key = rows[i]!.key;
    setRows(moveRow(rows, i, delta));
    requestAnimationFrame(() => {
      const want = document.querySelector<HTMLButtonElement>(`[data-move="${key}:${delta}"]`);
      (want && !want.disabled ? want : document.querySelector<HTMLButtonElement>(`[data-move="${key}:${-delta}"]`))?.focus();
    });
  };
  const change = (next: WindowRow[]) => (setRows(next), setEffect(null));
  const update = (i: number, patch: Partial<WindowRow>) => change(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const base = `/programs/${programId}/venues/${plan.venue.id}/windows`;
  const save = useMutation({
    mutationFn: () => api(base, { method: 'PUT', body: { windows: rows.map(toWindowBody), version: plan.venue.version } }),
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  // Before saving, see whether the change moves labor rows between day types, and say so.
  const check = useMutation({
    mutationFn: () => api<{ rows: number; signedOff: number }>(`${base}/preview`, { method: 'POST', body: { windows: rows.map(toWindowBody) } }),
    onSuccess: (r) => {
      if (r.rows === 0) save.mutate();
      else setEffect(r);
    },
  });
  const busy = save.isPending || check.isPending;
  const add = () => {
    const row = blankWindow();
    change([...rows, row]);
    setFocusKey(row.key);
  };
  return (
    <form
      aria-label="Edit windows"
      onSubmit={(e) => {
        e.preventDefault();
        if (!errors.size && !busy) check.mutate();
      }}
    >
      <p className="hint" style={{ marginTop: 0 }}>
        Give each window its own name. Pick a phase for a window that labor rows are placed on; a venue can have several windows of the same phase. Leave the phase as None for a window that is information only.
      </p>
      <div className="table-wrap">
        <table className="data windows-edit">
          <thead>
            <tr>
              <th style={{ width: 92 }}>
                <span className="visually-hidden">Order</span>
              </th>
              <th>Window</th>
              <th>Phase</th>
              <th>Start</th>
              <th>End</th>
              <th className="num">Days</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const name = r.label.trim() || `window ${i + 1}`;
              const error = errors.get(r.key);
              const hold = windowHold(r, saved);
              const was = saved.find((w) => w.id === r.id);
              return (
                <tr
                  key={r.key}
                  className={dragging === i ? 'dragging' : undefined}
                  onDragOver={(e) => {
                    if (dragging === null || dragging === i) return;
                    e.preventDefault();
                    change(moveRow(rows, dragging, i - dragging));
                    setDragging(i);
                  }}
                >
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <span className="drag-handle" draggable onDragStart={() => setDragging(i)} onDragEnd={() => setDragging(null)} title="Drag to reorder" aria-hidden="true">
                      ⠿
                    </span>
                    <button type="button" className="icon-btn" aria-label={`Move ${name} up`} title="Move up" data-move={`${r.key}:-1`} disabled={i === 0} onClick={() => move(i, -1)}>
                      ↑
                    </button>
                    <button type="button" className="icon-btn" aria-label={`Move ${name} down`} title="Move down" data-move={`${r.key}:1`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                      ↓
                    </button>
                  </td>
                  <td>
                    <input
                      aria-label={`Name of window ${i + 1}`}
                      value={r.label}
                      maxLength={60}
                      autoFocus={focusKey === r.key}
                      onChange={(e) => update(i, { label: e.target.value })}
                      aria-invalid={error && !r.label.trim() ? true : undefined}
                    />
                    {error ? (
                      <div className="hint risk-text" role="alert">
                        {error}
                      </div>
                    ) : notes.has(r.key) ? (
                      <div className="hint">{notes.get(r.key)}</div>
                    ) : null}
                  </td>
                  <td>
                    {/* A row takes its phase from its window, so the phase holds while rows are on it. A window that had none can still be given one. */}
                    <ListSelect
                      id={`${formId}-phase-${r.key}`}
                      items={lists.data}
                      list="phase"
                      value={r.phaseId}
                      onChange={(phaseId) => update(i, { phaseId })}
                      disabled={!!hold && !!was?.phaseId}
                      ariaLabel={`Phase of ${name}`}
                    />
                    {hold && <div className="hint">{hold}{was?.phaseId ? ', so its phase stays.' : '.'}</div>}
                  </td>
                  <td>
                    <input type="date" aria-label={`Start of ${name}`} value={r.start} onChange={(e) => update(i, { start: e.target.value, end: r.end || e.target.value })} />
                  </td>
                  <td>
                    <input type="date" aria-label={`End of ${name}`} value={r.end} min={r.start || undefined} onChange={(e) => update(i, { end: e.target.value })} aria-invalid={r.start && r.end && r.end < r.start ? true : undefined} />
                  </td>
                  <td className="num">{daysIn(r.start, r.end) ?? ''}</td>
                  <td>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove ${name}`}
                      title={hold ? `${hold}. Move ${r.placed === 1 ? 'it' : 'them'} to another window first.` : 'Remove'}
                      disabled={!!hold}
                      onClick={() => change(rows.filter((_, j) => j !== i))}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="actions" style={{ marginTop: 8 }}>
        <button type="button" className="btn small" onClick={add}>
          Add window
        </button>
        <button type="button" className="btn small" disabled={rows.length < 2} onClick={() => change(sortWindowsByStart(rows.filter((r) => r.start && r.end)).concat(rows.filter((r) => !r.start || !r.end)))}>
          Sort by start date
        </button>
      </div>
      {effect && (
        <div className="callout warn" role="alert" style={{ marginTop: 12 }}>
          <p style={{ margin: 0 }}>
            Saving this reprices {effect.rows === 1 ? '1 labor row' : `${effect.rows} labor rows`} at this venue: {effect.rows === 1 ? 'its' : 'their'} days start on {effect.rows === 1 ? 'its' : 'their'} window’s first day, and
            the new start puts them on different day types.
            {effect.signedOff > 0
              ? ` ${effect.signedOff === 1 ? 'One of them is' : `${effect.signedOff} of them are`} approved by the client, so the change waits until the plan is reopened or the line is revised.`
              : ''}
          </p>
          <div className="actions" style={{ marginTop: 8 }}>
            {effect.signedOff === 0 && (
              <button type="button" className="btn primary small" disabled={busy} onClick={() => save.mutate()}>
                Save and reprice
              </button>
            )}
            <button type="button" className="btn small" onClick={() => setEffect(null)}>
              {effect.signedOff === 0 ? 'Go back' : 'Close'}
            </button>
          </div>
        </div>
      )}
      {check.error ? <ErrorBox error={check.error} /> : save.error ? <ErrorBox error={save.error} /> : null}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={busy || errors.size > 0 || !!effect}>
          {busy ? 'Saving…' : 'Save windows'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}
