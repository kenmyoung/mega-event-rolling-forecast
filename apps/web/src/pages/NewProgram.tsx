// New program (system admins). Every program starts with the standard tiers
// and starter roles in place; it can instead take its roles, tier percentages,
// lists and assumptions from a program already set up. Venues, team, rate
// cards and lines are added afterwards on the program's own screens.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useNavigate } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { api, ApiError, type Program } from '../api';
import { ErrorBox } from '../components/ui';
import { useUnsavedChanges } from '../components/Unsaved';
import { useMe, usePrograms } from '../queries';

const PARTS = [
  { key: 'roles', label: 'Roles & Rights', hint: 'Its roles and the rights each one holds, without its people' },
  { key: 'bands', label: 'Tier percentages', hint: 'The low and high percentages on every tier' },
  { key: 'lists', label: 'Lists', hint: 'The names in each list, in their order. Retired values are left behind' },
  { key: 'assumptions', label: 'Assumptions', hint: 'Every assumption that is not retired, at its adopted value. You become the owner' },
  { key: 'dayTypes', label: 'Day types and holidays', hint: 'Its day types, holidays and shifts, without the retired ones. Their uplifts come across only when assumptions are copied too' },
] as const;

export function NewProgramPage() {
  const me = useMe();
  const programs = usePrograms(me.isSuccess);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ code: '', name: '', client: '', currency: '', asOfDate: today, phasingStart: '', phasingMonths: '' });
  const [from, setFrom] = useState('');
  const [parts, setParts] = useState<string[]>(PARTS.map((p) => p.key));
  const ids = { code: useId(), name: useId(), client: useId(), currency: useId(), asOf: useId(), start: useId(), months: useId(), from: useId() };
  useUnsavedChanges({ f, from, parts });

  const create = useMutation({
    mutationFn: () =>
      api<Program>('/programs', {
        method: 'POST',
        body: {
          code: f.code.trim(),
          name: f.name.trim(),
          client: f.client.trim(),
          currency: f.currency.trim(),
          asOfDate: f.asOfDate,
          phasingStart: f.phasingStart,
          phasingMonths: Number(f.phasingMonths),
          ...(from && parts.length ? { copyFrom: { programId: from, parts } } : {}),
        },
      }),
    onSuccess: async (p) => {
      await qc.invalidateQueries({ queryKey: ['programs'] });
      await navigate({ to: '/p/$programId/setup', params: { programId: p.id }, search: {}, ignoreBlocker: true });
    },
  });

  if (me.error instanceof ApiError && me.error.status === 401) return <Navigate to="/sign-in" />;
  if (me.data && !me.data.isSystemAdmin) {
    return (
      <div className="signin">
        <div className="card">
          <p>Only a system admin can create a program.</p>
          <Link to="/">Back to programs</Link>
        </div>
      </div>
    );
  }

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const valid = /^[A-Za-z0-9_-]{2,32}$/.test(f.code.trim()) && f.name.trim() && /^[A-Za-z]{3}$/.test(f.currency.trim()) && f.asOfDate && /^\d{4}-\d{2}$/.test(f.phasingStart) && Number(f.phasingMonths) >= 1 && Number(f.phasingMonths) <= 120;

  return (
    <div className="signin" style={{ alignItems: 'flex-start' }}>
      <form
        className="card stack"
        style={{ width: 'min(720px, 100%)' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) create.mutate();
        }}
      >
        <div>
          <nav aria-label="Breadcrumb" className="breadcrumb">
            <Link to="/">Programs</Link>
            <span aria-hidden="true">/</span>
            <span>New program</span>
          </nav>
          <h1 style={{ fontSize: 22, margin: '4px 0 0' }}>New program</h1>
          <p className="sub">You'll be put in charge of it, with the role that manages roles and the team. Venues, the team and rate cards come next, on the program's setup screen.</p>
        </div>
        <div className="form-grid">
          <div className="form-field wide">
            <label htmlFor={ids.name}>Name</label>
            <input id={ids.name} value={f.name} onChange={set('name')} required />
          </div>
          <div className="form-field">
            <label htmlFor={ids.code}>Short code</label>
            <input id={ids.code} value={f.code} onChange={set('code')} placeholder="Letters, digits, - or _" aria-describedby={`${ids.code}-h`} required />
            <span className="hint" id={`${ids.code}-h`}>
Can be changed later in Program settings
            </span>
          </div>
          <div className="form-field">
            <label htmlFor={ids.client}>Client</label>
            <input id={ids.client} value={f.client} onChange={set('client')} />
          </div>
          <div className="form-field">
            <label htmlFor={ids.currency}>Currency</label>
            <input id={ids.currency} value={f.currency} onChange={set('currency')} maxLength={3} placeholder="3-letter code" style={{ textTransform: 'uppercase' }} required />
          </div>
          <div className="form-field">
            <label htmlFor={ids.asOf}>As-of date</label>
            <input id={ids.asOf} type="date" value={f.asOfDate} onChange={set('asOfDate')} />
          </div>
          <div className="form-field">
            <label htmlFor={ids.start}>Phasing starts</label>
            <input id={ids.start} type="month" value={f.phasingStart} onChange={set('phasingStart')} required />
          </div>
          <div className="form-field">
            <label htmlFor={ids.months}>Months to phase over</label>
            <input id={ids.months} type="number" min={1} max={120} value={f.phasingMonths} onChange={set('phasingMonths')} required />
          </div>
        </div>

        <fieldset className="copy-from">
          <legend>Start from</legend>
          <div className="form-field" style={{ maxWidth: 360 }}>
            <label htmlFor={ids.from}>Setup to copy</label>
            <select id={ids.from} value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">Nothing: start blank</option>
              {programs.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          {from ? (
            <div className="checks">
              {PARTS.map((p) => (
                <label key={p.key} className="check-row">
                  <input type="checkbox" checked={parts.includes(p.key)} onChange={(e) => setParts(e.target.checked ? [...parts, p.key] : parts.filter((x) => x !== p.key))} />
                  <span>
                    {p.label}
                    <span className="sub">{p.hint}</span>
                  </span>
                </label>
              ))}
              <p className="hint">Venues, team, rate cards, lines and commitments are never copied.</p>
            </div>
          ) : (
            <p className="hint">A new program starts with the standard tiers, the starter roles and the starter units. Its other lists and its assumptions start empty, and it has no day types or holidays. You can change the roles, their rights and the tier percentages on the setup screen.</p>
          )}
        </fieldset>

        <div className="action-bar">
          <button type="submit" className="btn primary" disabled={!valid || create.isPending}>
            {create.isPending ? 'Creating…' : 'Create program'}
          </button>
          <Link to="/" className="btn">
            Cancel
          </Link>
        </div>
        {create.error && <ErrorBox error={create.error} />}
      </form>
    </div>
  );
}
