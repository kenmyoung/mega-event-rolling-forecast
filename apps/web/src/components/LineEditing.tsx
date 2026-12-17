// Forms for changing forecast lines and their quantity rows: the line form
// (new and edit), pasting several lines, the add-row form, and a delete
// confirmation that asks why. Choices come from the program's own data:
// venues, the program's lists, its team, the catalog and assumptions. Nothing
// here is specific to one program.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cloneElement, useId, useState, type FormEvent, type ReactElement } from 'react';
import { api, type AssumptionRow, type LineDetail, type VenueWindow } from '../api';
import { LINE_DESCRIPTION_MAX, LINE_PASTE_COLUMNS, LINE_PASTE_MAX, parsePastedLines, ROW_SHAPE_LABELS } from '@rolling-forecast/domain';
import { listChoices, pastedText, rowTargets, targetBody, type ListChoice } from '../lines-view';
import { windowChoices } from '../row-windows';
import { AssumptionSelect } from './AssumptionSelect';
import { money } from '../format';
import { FORECAST_KEYS, useCatalog, useDayRates, useMe, useMembers, useMixes, useReference, useVenues } from '../queries';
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

/** A picker of one program list's values, held by id. */
function ListPick({ id, value, onChange, choices, required, none = 'None' }: { id?: string; value: string; onChange: (v: string) => void; choices: ListChoice[]; required?: boolean; none?: string }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} required={required}>
      {required ? (
        <option value="" disabled>
          {choices.length ? 'Choose…' : 'The list is empty'}
        </option>
      ) : (
        <option value="">{none}</option>
      )}
      {choices.map((c) => (
        <option key={c.id} value={c.id}>
          {c.text}
        </option>
      ))}
    </select>
  );
}

// ------------------------------------------------------------------ line form

export interface LineFormValues {
  description: string;
  venueId: string;
  workstreamId: string;
  revenueCategoryId: string;
  expenseCategoryId: string;
  /** A team member's user id, or '' for nobody. */
  ownerId: string;
  startMonth: string;
  endMonth: string;
  model: string;
  revenueAssumptionKey: string;
  marginAssumptionKey: string;
  /** A Fixed line's amount, as typed; '' = none yet. */
  amount: string;
  note: string;
}

const EMPTY: LineFormValues = {
  description: '', venueId: '', workstreamId: '', revenueCategoryId: '', expenseCategoryId: '', ownerId: '', startMonth: '', endMonth: '', model: 'Rate card',
  revenueAssumptionKey: '', marginAssumptionKey: '', amount: '', note: '',
};

export function LineForm({ programId, line, seesCosts, defaults, onDone, onCancel }: { programId: string; line?: LineDetail; seesCosts: boolean; defaults?: Partial<LineFormValues>; onDone: (id: string) => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const venues = useVenues(programId);
  const reference = useReference(programId);
  const members = useMembers(programId);
  const me = useMe();
  const assumptions = useQuery({ enabled: seesCosts, queryKey: ['assumptions', programId], queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions`) });
  const [v, setV] = useState<LineFormValues>(() =>
    line
      ? {
          description: line.description, venueId: line.venueId, workstreamId: line.workstreamId, revenueCategoryId: line.revenueCategoryId ?? '', expenseCategoryId: line.expenseCategoryId ?? '',
          ownerId: line.ownerId ?? '', startMonth: line.startMonth ?? '', endMonth: line.endMonth ?? '', model: line.model, note: line.note,
          revenueAssumptionKey: line.revenueAssumptionKey ?? '', marginAssumptionKey: line.marginAssumptionKey ?? '', amount: line.amount === null ? '' : String(line.amount),
        }
      : { ...EMPTY, ...defaults },
  );
  // A new line starts as owned by the person adding it, when they are on the team, until someone else is picked.
  const [ownerPicked, setOwnerPicked] = useState(false);
  const set = (patch: Partial<LineFormValues>) => setV((x) => ({ ...x, ...patch }));
  const { dirty } = useUnsavedChanges({ ...v, ownerPicked });
  const leave = useLeaveWithoutAsking();
  const picks = assumptions.data ?? [];
  const expense = v.model === 'Expense';
  const fixed = v.model === 'Fixed';
  // The commercial model sets the line's path, so it changes only while the line is still at Allowance.
  const modelSet = !!line && line.model !== 'Expense' && line.tier !== 'Allowance';
  const amount = v.amount.trim() === '' ? null : Number(v.amount);
  const people = [...new Map((members.data ?? []).map((m) => [m.userId, m.displayName])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const ownerId = line || ownerPicked ? v.ownerId : people.some(([id]) => id === me.data?.id) ? (me.data?.id ?? '') : '';
  const setModel = (model: string) => set(model === 'Expense' ? { model, revenueCategoryId: '', revenueAssumptionKey: '' } : { model });

  const save = useMutation({
    mutationFn: () => {
      const body = {
        description: v.description.trim(),
        // An expense line with no venue goes on the program-wide (shared) venue.
        venueId: v.venueId || (expense && !line ? null : v.venueId),
        workstreamId: v.workstreamId, revenueCategoryId: expense ? null : v.revenueCategoryId || null, expenseCategoryId: v.expenseCategoryId || null,
        startMonth: v.startMonth || null, endMonth: v.endMonth || null, model: v.model, note: v.note,
        ...(ownerPicked ? { ownerId: v.ownerId || null } : {}),
        // Only a Fixed line has an amount; it is sent when it changes, since an approved one changes only in a revision.
        ...(fixed && amount !== (line?.amount ?? null) ? { amount } : {}),
        ...(seesCosts ? { revenueAssumptionKey: expense ? '' : v.revenueAssumptionKey, marginAssumptionKey: v.marginAssumptionKey } : {}),
      };
      return line
        ? api<{ id: string }>(`/programs/${programId}/lines/${line.id}`, { method: 'PATCH', body: { ...body, version: line.version } })
        : api<{ id: string }>(`/programs/${programId}/lines`, { method: 'POST', body });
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
        {!line && <span className="hint">The line gets its code when it is created.</span>}
      </div>
      <div className="form-grid">
        <Field label="Description" hint="Optional. A few words shown beside the line’s code" wide>
          <input value={v.description} onChange={(e) => set({ description: e.target.value })} maxLength={LINE_DESCRIPTION_MAX} autoFocus={!line} />
        </Field>
        <Field
          label="Commercial model"
          hint={
            modelSet
              ? `Set, because the line is at ${line.tier}. The model can change only while a line is at Allowance`
              : expense
                ? 'Cost only, such as travel or software: cost rows, no revenue'
                : fixed
                  ? 'An amount submitted to the client for approval. No quantity rows'
                  : 'Quantity rows at client rates'
          }
        >
          <select value={v.model} onChange={(e) => setModel(e.target.value)} disabled={modelSet}>
            <option>Rate card</option>
            <option>Fixed</option>
            {(seesCosts || expense) && <option value="Expense">Expense (cost only)</option>}
          </select>
        </Field>
        <Field label="Venue" hint={expense && !line ? 'Leave as Program-wide for costs no single venue carries' : undefined}>
          <select value={v.venueId} onChange={(e) => set({ venueId: e.target.value })} required={!expense || !!line}>
            {expense && !line ? (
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
          <ListPick value={v.workstreamId} onChange={(x) => set({ workstreamId: x })} choices={listChoices(reference.data, 'workstream', line?.workstreamId)} required />
        </Field>
        {!expense && (
          <Field label="Revenue category">
            <ListPick value={v.revenueCategoryId} onChange={(x) => set({ revenueCategoryId: x })} choices={listChoices(reference.data, 'revenue_category', line?.revenueCategoryId)} required />
          </Field>
        )}
        <Field label="Expense category" hint={expense ? undefined : 'Optional on a line that earns revenue'}>
          <ListPick value={v.expenseCategoryId} onChange={(x) => set({ expenseCategoryId: x })} choices={listChoices(reference.data, 'expense_category', line?.expenseCategoryId)} required={expense} />
        </Field>
        <Field label="Owner" hint={line?.ownerLeft && ownerId === line.ownerId ? `${line.owner} has left the team. Pick someone else when the line has a new owner.` : undefined}>
          <select
            value={ownerId}
            onChange={(e) => {
              setOwnerPicked(true);
              set({ ownerId: e.target.value });
            }}
          >
            <option value="">Nobody yet</option>
            {line?.ownerLeft && line.ownerId && <option value={line.ownerId}>{line.owner} (has left the team)</option>}
            {people.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Start month">
          <input type="month" value={v.startMonth} onChange={(e) => set({ startMonth: e.target.value })} />
        </Field>
        <Field label="End month">
          <input type="month" value={v.endMonth} min={v.startMonth || undefined} onChange={(e) => set({ endMonth: e.target.value })} />
        </Field>
        {seesCosts && !expense && (
          <>
            <Field label="Revenue assumption" hint="The allowance: what the forecast counts until the estimate is marked ready. Offers assumptions whose purpose is Revenue estimate">
              <AssumptionSelect rows={picks} use="lineRevenue" value={v.revenueAssumptionKey} onChange={(x) => set({ revenueAssumptionKey: x })} />
            </Field>
            <Field label="Margin assumption" hint="Offers assumptions whose purpose is Margin">
              <AssumptionSelect rows={picks} use="lineMargin" value={v.marginAssumptionKey} onChange={(x) => set({ marginAssumptionKey: x })} />
            </Field>
          </>
        )}
        {fixed && (
          <Field label="Amount" hint={line?.locked ? line.locked : 'What is submitted to the client and approved. Leave empty until it is known'}>
            <input type="number" min={0} step="any" inputMode="decimal" value={v.amount} onChange={(e) => set({ amount: e.target.value })} disabled={!!line?.locked} />
          </Field>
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

export function AddRowForm({ programId, lineId, windows, currency, onDone }: { programId: string; lineId: string; windows: readonly VenueWindow[] | undefined; currency: string; onDone: () => void }) {
  const qc = useQueryClient();
  const catalog = useCatalog(programId);
  const mixes = useMixes(programId);
  const reference = useReference(programId);
  const phases = listChoices(reference.data, 'phase');
  // The item comes first: its pricing model decides what the row takes.
  const groups = rowTargets(catalog.data, mixes.data);
  const [target, setTarget] = useState('');
  const picked = groups.flatMap((g) => g.targets).find((t) => t.value === target);
  const shape = picked?.shape;
  const [a, setA] = useState('1');
  const [b, setB] = useState('1');
  const [phaseId, setPhaseId] = useState('');
  // A labor row goes on one of the venue's windows that has a phase, and shows that window's phase.
  const places = windowChoices(windows);
  const [windowId, setWindowId] = useState('');
  const place = places.find((w) => w.id === windowId);
  const [billable, setBillable] = useState(true);
  const dayRates = useDayRates(programId).data?.dayRates;
  const shifts = shiftChoices(dayRates);
  const [pickedShift, setShift] = useState('');
  // Until one is picked, a new labor row is on the standard shift.
  const shift = pickedShift || standardShift(dayRates)?.id || '';
  const { dirty } = useUnsavedChanges({ target, a, b, phaseId, windowId, billable, shift: pickedShift });
  const leave = useLeaveWithoutAsking();

  const save = useMutation({
    mutationFn: () => {
      if (!picked) throw new Error('Pick an item first.');
      const n = (s: string) => Number(s);
      // A row has no tier of its own: every row is at its line's tier.
      const base = targetBody(picked);
      const body =
        picked.shape === 'quantity'
          ? { ...base, quantity: n(a) }
          : picked.shape === 'labor'
            ? { ...base, crew: n(a), days: n(b), phaseId: place ? null : phaseId || null, windowId: place?.id ?? null, billable, ...(shift ? { shiftId: shift } : {}) }
            : { ...base, units: n(a), days: n(b) };
      return api(`/programs/${programId}/lines/${lineId}/rows`, { method: 'POST', body });
    },
    onSuccess: async () => {
      await invalidateForecast(qc);
      await leave(onDone);
    },
  });

  const itemHint = picked
    ? `${ROW_SHAPE_LABELS[picked.shape]} · ${money(picked.clientRate, currency, { compact: false })} per ${picked.shape === 'rental' ? 'unit-day' : picked.unit || 'unit'} at client rates`
    : 'The item’s pricing model decides what the row takes: a crew and days, units and days, or a quantity';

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
        <Field label="Item" wide hint={itemHint}>
          <select value={target} onChange={(e) => setTarget(e.target.value)} required autoFocus>
            <option value="" disabled>
              {groups.length ? 'Choose from the catalog…' : 'The catalog has no item with a client price yet'}
            </option>
            {groups.map((g) => (
              <optgroup key={g.shape} label={g.label}>
                {g.targets.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.text}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </Field>
        {shape && (
          <Field label={shape === 'labor' ? 'Crew' : shape === 'rental' ? 'Units' : picked?.unit ? `Quantity (${picked.unit})` : 'Quantity'}>
            <input inputMode="decimal" value={a} onChange={(e) => setA(e.target.value)} required pattern="[0-9]*\.?[0-9]*" />
          </Field>
        )}
        {shape && shape !== 'quantity' && (
          <Field label="Days">
            <input inputMode="decimal" value={b} onChange={(e) => setB(e.target.value)} required pattern="[0-9]*\.?[0-9]*" />
          </Field>
        )}
        {shape === 'labor' && (
          <Field
            label="Window"
            hint={
              place
                ? `The row starts on this window’s first day. Its phase is ${place.phase}.`
                : places.length
                  ? 'With no window the row can take a phase, and its days are not set.'
                  : 'This venue has no window with a phase yet. The row can take a phase until it is placed on one.'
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
        {shape === 'labor' && !place && (
          <Field label="Phase">
            <ListPick value={phaseId} onChange={setPhaseId} choices={phases} none="No phase yet" />
          </Field>
        )}
        {shape === 'labor' && (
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
        {shape === 'labor' && (
          <label className="form-check">
            <input type="checkbox" checked={billable} onChange={(e) => setBillable(e.target.checked)} /> Billable to the client
          </label>
        )}
      </div>
      {save.error ? <ErrorBox error={save.error} /> : null}
      <div className="actions">
        <button type="submit" className="btn primary small" disabled={save.isPending || !picked}>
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

// ---------------------------------------------------------------- paste lines

/**
 * Several lines at once, pasted from a spreadsheet. Every row is checked
 * against the program's venues and lists and shown before anything is added;
 * one row that does not fit holds the whole paste back.
 */
export function PasteLines({ programId, onDone }: { programId: string; onDone: (said: string) => void }) {
  const qc = useQueryClient();
  const id = useId();
  const venues = useVenues(programId);
  const reference = useReference(programId);
  const [text, setText] = useState('');
  const { dirty } = useUnsavedChanges(text.trim());
  const leave = useLeaveWithoutAsking();
  const values = (list: string) => (reference.data ?? []).filter((r) => r.list === list && !r.retired).map((r) => r.value);
  const rows = parsePastedLines(text, {
    venues: (venues.data ?? []).filter((x) => !x.retired).map((x) => x.code),
    workstreams: values('workstream'),
    revenueCategories: values('revenue_category'),
    expenseCategories: values('expense_category'),
  });
  const bad = rows.filter((r) => r.problem).length;
  const tooMany = rows.length > LINE_PASTE_MAX;
  const ready = rows.length > 0 && !bad && !tooMany && !!venues.data && !!reference.data;
  const create = useMutation({
    mutationFn: () =>
      api<{ added: { id: string; code: string }[] }>(`/programs/${programId}/lines/paste`, {
        method: 'POST',
        body: {
          lines: rows.map((r) => ({
            description: r.description, venue: r.venue, workstream: r.workstream, model: r.model, revenueCategory: r.revenueCategory, expenseCategory: r.expenseCategory,
            startMonth: r.startMonth || null, endMonth: r.endMonth || null,
          })),
        },
      }),
    onSuccess: async (res) => {
      await invalidateForecast(qc);
      await leave(() => onDone(pastedText(res.added)));
    },
  });
  return (
    <form
      className="card"
      aria-label="Paste several lines"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) create.mutate();
      }}
    >
      <div className="card-head">
        <h2>Paste several lines</h2>
      </div>
      <div className="form-field wide">
        <label htmlFor={id}>One line per row: {LINE_PASTE_COLUMNS.join(', ').toLowerCase()}</label>
        <textarea id={id} className="field list-paste" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={LINE_PASTE_COLUMNS.join(', ')} autoFocus />
        <span className="hint">
          Paste from a spreadsheet or separate with commas. The venue is its code; the workstream and categories are spelled as on Program setup. Leave the commercial model empty for Rate card. A Rate card or Fixed line needs a revenue
          category; an Expense line needs an expense category and can leave the venue empty for Program-wide. Months are YYYY-MM and can be left off. Each line gets its code when it is added, and you as its owner.
        </span>
      </div>
      {rows.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table className="data compact">
            <thead>
              <tr>
                <th scope="col">Row</th>
                <th scope="col">Description</th>
                <th scope="col">Venue</th>
                <th scope="col">Workstream</th>
                <th scope="col">Model</th>
                <th scope="col">Revenue category</th>
                <th scope="col">Expense category</th>
                <th scope="col">Months</th>
                <th scope="col">Check</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.line}>
                  <td>{r.line}</td>
                  <td>{r.description}</td>
                  <td className="mono">{r.venue}</td>
                  <td>{r.workstream}</td>
                  <td>{r.model}</td>
                  <td>{r.revenueCategory}</td>
                  <td>{r.expenseCategory}</td>
                  <td className="nowrap">{[r.startMonth, r.endMonth].filter(Boolean).join(' to ')}</td>
                  <td className={r.problem ? 'risk-text' : undefined}>{r.problem ?? 'Ready'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {create.error ? <ErrorBox error={create.error} /> : null}
      <div className="actions" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary" disabled={!ready || create.isPending}>
          {create.isPending ? 'Adding…' : ready ? `Add ${rows.length} line${rows.length === 1 ? '' : 's'}` : 'Add lines'}
        </button>
        <button type="button" className="btn" onClick={() => onDone('')}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
        <span className="small" role="status">
          {tooMany ? `At most ${LINE_PASTE_MAX} at a time.` : bad ? `${bad} row${bad === 1 ? ' needs' : 's need'} fixing before anything is added.` : rows.length ? 'All rows are ready.' : ''}
        </span>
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
