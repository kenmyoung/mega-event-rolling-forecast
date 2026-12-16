// Forms for changing forecast lines and their quantity rows: the line form
// (new and edit), the add-row form, and a delete confirmation that asks why.
// Choices come from the program's own data: venues, reference lists, the
// catalog and assumptions. Nothing here is specific to one program.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cloneElement, useId, useState, type FormEvent, type ReactElement } from 'react';
import { api, type AssumptionRow, type LineDetail, type VenueWindow } from '../api';
import { NOT_PLACED, windowChoices } from '../row-windows';
import { AssumptionSelect } from './AssumptionSelect';
import { money } from '../format';
import { pickerValues } from '../lists-view';
import { pickable } from '../rate-cards-view';
import { FORECAST_KEYS, useCatalog, useDayRates, useMixes, useReference, useVenues } from '../queries';
import { shiftChoices, shiftNote, standardShift } from '../day-types-view';
import { ErrorBox } from './ui';
import { UnsavedNote, useLeaveWithoutAsking, useUnsavedChanges } from './Unsaved';

const invalidateForecast = (qc: ReturnType<typeof useQueryClient>) => Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));

function Field({ label, children, hint, wide }: { label: string; children: ReactElement<{ id?: string }>; hint?: string; wide?: boolean }) {
  const id = useId();
  return (
    <div className={`form-field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

/** A select when the program has a list for this field, otherwise free text. */
function ListInput({ id, value, onChange, options, required, placeholder }: { id?: string; value: string; onChange: (v: string) => void; options: string[]; required?: boolean; placeholder?: string }) {
  if (!options.length) return <input id={id} value={value} onChange={(e) => onChange(e.target.value)} required={required} placeholder={placeholder} />;
  const all = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} required={required}>
      {!required && <option value="">None</option>}
      {required && !value && (
        <option value="" disabled>
          Choose…
        </option>
      )}
      {all.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  );
}

// ------------------------------------------------------------------ line form

export interface LineFormValues {
  code: string;
  venueId: string;
  workstream: string;
  category: string;
  owner: string;
  startMonth: string;
  endMonth: string;
  model: string;
  revenueAssumptionKey: string;
  marginAssumptionKey: string;
  note: string;
}

const EMPTY: LineFormValues = { code: '', venueId: '', workstream: '', category: '', owner: '', startMonth: '', endMonth: '', model: 'Rate card', revenueAssumptionKey: '', marginAssumptionKey: '', note: '' };

export function LineForm({ programId, line, seesCosts, defaults, onDone, onCancel }: { programId: string; line?: LineDetail; seesCosts: boolean; defaults?: Partial<LineFormValues>; onDone: (id: string) => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const venues = useVenues(programId);
  const reference = useReference(programId);
  const assumptions = useQuery({ enabled: seesCosts, queryKey: ['assumptions', programId], queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions`) });
  const [v, setV] = useState<LineFormValues>(() =>
    line
      ? {
          code: line.code, venueId: line.venueId, workstream: line.workstream, category: line.category, owner: line.owner,
          startMonth: line.startMonth ?? '', endMonth: line.endMonth ?? '', model: line.model, note: line.note,
          revenueAssumptionKey: line.revenueAssumptionKey ?? '', marginAssumptionKey: line.marginAssumptionKey ?? '',
        }
      : { ...EMPTY, ...defaults },
  );
  const set = (patch: Partial<LineFormValues>) => setV((x) => ({ ...x, ...patch }));
  const { dirty } = useUnsavedChanges(v);
  const leave = useLeaveWithoutAsking();
  const picks = assumptions.data ?? [];

  const save = useMutation({
    mutationFn: () => {
      const body = {
        // An expense line with no venue goes on the program-wide (shared) venue.
        venueId: v.venueId || (v.model === 'Expense' && !line ? null : v.venueId), workstream: v.workstream, category: v.category, owner: v.owner,
        startMonth: v.startMonth || null, endMonth: v.endMonth || null, model: v.model, note: v.note,
        ...(seesCosts ? { revenueAssumptionKey: v.revenueAssumptionKey, marginAssumptionKey: v.marginAssumptionKey } : {}),
      };
      return line
        ? api<{ id: string }>(`/programs/${programId}/lines/${line.id}`, { method: 'PATCH', body: { ...body, version: line.version } })
        : api<{ id: string }>(`/programs/${programId}/lines`, { method: 'POST', body: { ...body, code: v.code } });
    },
    onSuccess: async (res) => {
      await invalidateForecast(qc);
      await leave(() => onDone(res.id));
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <form className="card" onSubmit={submit} aria-label={line ? 'Edit line' : 'New line'}>
      <div className="card-head">
        <h2>{line ? `Edit line ${line.code}` : 'New forecast line'}</h2>
      </div>
      <div className="form-grid">
        {!line && (
          <Field label="Line code" hint="Unique in this program">
            <input value={v.code} onChange={(e) => set({ code: e.target.value })} required maxLength={64} autoFocus />
          </Field>
        )}
        <Field label="Commercial model" hint={v.model === 'Expense' ? 'Cost only, such as travel or software: cost rows, no revenue' : undefined}>
          <select value={v.model} onChange={(e) => set({ model: e.target.value })}>
            <option>Rate card</option>
            <option>Fixed</option>
            {seesCosts && <option value="Expense">Expense (cost only)</option>}
          </select>
        </Field>
        <Field label="Venue" hint={v.model === 'Expense' && !line ? 'Leave as Program-wide for costs no single venue carries' : undefined}>
          <select value={v.venueId} onChange={(e) => set({ venueId: e.target.value })} required={v.model !== 'Expense' || !!line}>
            {v.model === 'Expense' && !line ? (
              <option value="">{(venues.data ?? []).find((x) => x.isShared)?.name ?? 'Program-wide'}</option>
            ) : (
              <option value="" disabled>
                Choose…
              </option>
            )}
            {/* A retired venue takes no new lines; it stays on the line that has it. */}
            {(venues.data ?? [])
              .filter((x) => !x.retired || x.id === line?.venueId)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                  {x.retired ? ' (retired)' : ''}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Workstream">
          <ListInput value={v.workstream} onChange={(x) => set({ workstream: x })} options={pickerValues(reference.data, 'workstream', line?.workstream)} required />
        </Field>
        <Field label="Category">
          <ListInput value={v.category} onChange={(x) => set({ category: x })} options={pickerValues(reference.data, 'revenue_category', line?.category)} required />
        </Field>
        <Field label="Owner">
          <input value={v.owner} onChange={(e) => set({ owner: e.target.value })} maxLength={100} />
        </Field>
        <Field label="Start month">
          <input type="month" value={v.startMonth} onChange={(e) => set({ startMonth: e.target.value })} />
        </Field>
        <Field label="End month">
          <input type="month" value={v.endMonth} min={v.startMonth || undefined} onChange={(e) => set({ endMonth: e.target.value })} />
        </Field>
        {seesCosts && v.model !== 'Expense' && (
          <>
            <Field label="Revenue assumption" hint="Used while the line has no quantities. Offers assumptions whose purpose is Revenue estimate">
              <AssumptionSelect rows={picks} use="lineRevenue" value={v.revenueAssumptionKey} onChange={(x) => set({ revenueAssumptionKey: x })} />
            </Field>
            <Field label="Margin assumption" hint="Offers assumptions whose purpose is Margin">
              <AssumptionSelect rows={picks} use="lineMargin" value={v.marginAssumptionKey} onChange={(x) => set({ marginAssumptionKey: x })} />
            </Field>
          </>
        )}
        <Field label="Note" wide>
          <input value={v.note} onChange={(e) => set({ note: e.target.value })} maxLength={1000} />
        </Field>
      </div>
      {save.error ? <ErrorBox error={save.error} /> : null}
      <div className="actions">
        <button type="submit" className="btn primary" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : line ? 'Save changes' : 'Create line'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

// -------------------------------------------------------------------- add row

type Discipline = 'labor' | 'equipment' | 'print';
const DISCIPLINES: { key: Discipline; label: string }[] = [
  { key: 'labor', label: 'Labor' },
  { key: 'equipment', label: 'Equipment' },
  { key: 'print', label: 'Print' },
];

/** Catalog items whose discipline name matches the row type come first. */
function rank(itemDiscipline: string, d: Discipline) {
  const name = itemDiscipline.toLowerCase();
  return name.startsWith(d.slice(0, 4)) ? 0 : 1;
}

export function AddRowForm({ programId, lineId, windows, tiers, currency, onDone }: { programId: string; lineId: string; windows: readonly VenueWindow[] | undefined; tiers: string[]; currency: string; onDone: () => void }) {
  const qc = useQueryClient();
  const catalog = useCatalog(programId);
  const mixes = useMixes(programId);
  const reference = useReference(programId);
  const phases = pickerValues(reference.data, 'phase');
  const [d, setD] = useState<Discipline>('labor');
  const [code, setCode] = useState('');
  const [a, setA] = useState('1');
  const [b, setB] = useState('1');
  const [tier, setTier] = useState(tiers[0] ?? '');
  const [phase, setPhase] = useState('');
  // A labor row goes on one of the venue's windows that has a phase, and takes that window's phase.
  const places = windowChoices(windows);
  const [windowId, setWindowId] = useState('');
  const place = places.find((w) => w.id === windowId);
  const [billable, setBillable] = useState(true);
  const dayRates = useDayRates(programId).data?.dayRates;
  const shifts = shiftChoices(dayRates);
  const [pickedShift, setShift] = useState('');
  // Until one is picked, a new labor row is on the standard shift.
  const shift = pickedShift || standardShift(dayRates)?.id || '';
  const { dirty } = useUnsavedChanges({ d, code, a, b, tier, phase, windowId, billable, shift: pickedShift });
  const leave = useLeaveWithoutAsking();

  const items = pickable(catalog.data).filter((i) => i.side !== 'Cost').sort((x, y) => rank(x.discipline, d) - rank(y.discipline, d) || x.code.localeCompare(y.code));
  const picked = items.find((i) => i.code === code);

  const save = useMutation({
    mutationFn: () => {
      const n = (s: string) => Number(s);
      const body =
        d === 'print'
          ? { discipline: d, code, quantity: n(a), tier }
          : d === 'labor'
            ? { discipline: d, code, crew: n(a), days: n(b), tier, phase: place ? place.phase : phase, windowId: place?.id ?? null, billable, ...(shift ? { shiftId: shift } : {}) }
            : { discipline: d, code, units: n(a), days: n(b), tier };
      return api(`/programs/${programId}/lines/${lineId}/rows`, { method: 'POST', body });
    },
    onSuccess: async () => {
      await invalidateForecast(qc);
      await leave(onDone);
    },
  });

  return (
    <form
      className="add-row"
      aria-label="Add a quantity row"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="form-grid">
        <Field label="Type">
          <select value={d} onChange={(e) => setD(e.target.value as Discipline)}>
            {DISCIPLINES.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Item" wide hint={picked ? `${money(picked.clientRate, currency, { compact: false })} per ${picked.unit || 'unit'} at client rates` : undefined}>
          <select value={code} onChange={(e) => setCode(e.target.value)} required>
            <option value="" disabled>
              Choose from the catalog…
            </option>
            {d === 'print' && pickable(mixes.data).length > 0 && (
              <optgroup label="Mix profiles">
                {pickable(mixes.data).map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.code} · {m.description}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Catalog">
              {items.map((i) => (
                <option key={i.code} value={i.code}>
                  {i.code} · {i.description}
                  {i.discipline ? ` (${i.discipline})` : ''}
                </option>
              ))}
            </optgroup>
          </select>
        </Field>
        <Field label={d === 'labor' ? 'Crew' : d === 'equipment' ? 'Units' : 'Quantity'}>
          <input inputMode="decimal" value={a} onChange={(e) => setA(e.target.value)} required pattern="[0-9]*\.?[0-9]*" />
        </Field>
        {d !== 'print' && (
          <Field label="Days">
            <input inputMode="decimal" value={b} onChange={(e) => setB(e.target.value)} required pattern="[0-9]*\.?[0-9]*" />
          </Field>
        )}
        {d === 'labor' && (
          <Field
            label="Window"
            hint={
              place
                ? `The row starts on this window’s first day. Its phase is ${place.phase}.`
                : places.length
                  ? `With no window the row keeps a phase only and its ${NOT_PLACED.toLowerCase()}.`
                  : 'This venue has no window with a phase yet. The row keeps a phase only until it is placed on one.'
            }
          >
            <select value={windowId} onChange={(e) => setWindowId(e.target.value)} disabled={!places.length}>
              <option value="">No window yet</option>
              {places.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.text}
                </option>
              ))}
            </select>
          </Field>
        )}
        {d === 'labor' && !place && (
          <Field label="Phase">
            <ListInput value={phase} onChange={setPhase} options={phases} />
          </Field>
        )}
        {d === 'labor' && (
          <Field label="Shift" hint={shiftNote(dayRates, shift) ? `Priced at the ${shiftNote(dayRates, shift)} shift rate, or the day’s rate when higher` : undefined}>
            <select value={shift} onChange={(e) => setShift(e.target.value)}>
              {shifts.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Quantity tier">
          <select value={tier} onChange={(e) => setTier(e.target.value)}>
            {tiers.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </Field>
        {d === 'labor' && (
          <label className="form-check">
            <input type="checkbox" checked={billable} onChange={(e) => setBillable(e.target.checked)} /> Billable to the client
          </label>
        )}
      </div>
      {save.error ? <ErrorBox error={save.error} /> : null}
      <div className="actions">
        <button type="submit" className="btn primary small" disabled={save.isPending || !code}>
          {save.isPending ? 'Adding…' : 'Add row'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

// --------------------------------------------------------------------- delete

/** Asks for a reason, then soft-deletes (nothing commercial is ever hard-deleted). */
export function DeleteWithReason({ what, path, version, onDone, onCancel }: { what: string; path: string; version: number; onDone: () => void | Promise<unknown>; onCancel: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  useUnsavedChanges(reason.trim());
  const leave = useLeaveWithoutAsking();
  const del = useMutation({
    mutationFn: () => api(path, { method: 'DELETE', body: { reason, version } }),
    // Leave the page first: a deleted line's own query would otherwise refetch into a 404.
    onSuccess: async () => {
      await leave(onDone);
      await invalidateForecast(qc);
    },
  });
  return (
    <form
      className="confirm-delete"
      onSubmit={(e) => {
        e.preventDefault();
        del.mutate();
      }}
    >
      <label className="form-field wide">
        <span>Why remove {what}? It stays in the audit trail.</span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} required autoFocus placeholder="For example: entered twice" />
      </label>
      {del.error ? <ErrorBox error={del.error} /> : null}
      <div className="actions">
        <button type="submit" className="btn small danger" disabled={del.isPending || reason.trim().length < 3}>
          {del.isPending ? 'Removing…' : `Remove ${what}`}
        </button>
        <button type="button" className="btn small" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
