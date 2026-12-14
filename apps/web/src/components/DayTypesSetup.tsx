// Program setup › Day types: the days that price labor differently (weekends,
// holidays), the holiday list, and the uplifts used where a rate card gives
// no price for a day type or for the overnight shift.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type AssumptionRow, type DayRates, type DayRatesView, type DayTypeSetting } from '../api';
import { codeFrom, coverage, dayRatesError, mergeHolidays, parseHolidays, shadowed, WEEKDAYS } from '../day-types-view';
import { date } from '../format';
import { FORECAST_KEYS, useDayRates } from '../queries';
import { useProgram } from './Shell';
import { UnsavedNote, useUnsavedChanges } from './Unsaved';
import { ErrorBox, Skeletons } from './ui';

export function DayTypesTab() {
  const { programId } = useProgram();
  const q = useDayRates(programId);
  const [saved, setSaved] = useState(false);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Skeletons count={2} />;
  return <DayTypesForm key={q.data.version} view={q.data} saved={saved} setSaved={setSaved} />;
}

function UpliftPicker({ value, onChange, keys, label, disabled }: { value: string | undefined; onChange: (v: string) => void; keys: { key: string; value: number | null }[]; label: string; disabled: boolean }) {
  return (
    <select className="field" aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">None (base price)</option>
      {keys.map((k) => (
        <option key={k.key} value={k.key}>
          {k.key}
          {k.value === null ? '' : ` (${k.value >= 0 ? '+' : ''}${+(k.value * 100).toFixed(2)}%)`}
        </option>
      ))}
    </select>
  );
}

function DayTypesForm({ view, saved, setSaved }: { view: DayRatesView; saved: boolean; setSaved: (v: boolean) => void }) {
  const { programId } = useProgram();
  const qc = useQueryClient();
  const [s, setS] = useState<DayRates>(view.dayRates);
  const [paste, setPaste] = useState('');
  const [pasteErrors, setPasteErrors] = useState<string[]>([]);
  const { dirty } = useUnsavedChanges(s);
  const editable = view.canEdit;
  const assumptions = useQuery({ queryKey: ['assumptions', programId], queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions`) });
  const keys = (assumptions.data ?? []).map((a) => ({ key: a.key, value: a.active?.value ?? a.proposed?.value ?? null })).sort((a, b) => a.key.localeCompare(b.key));
  const error = dayRatesError(s);
  const hidden = shadowed(s);

  const edit = (next: DayRates) => {
    setSaved(false);
    setS(next);
  };
  const setType = (i: number, patch: Partial<DayTypeSetting>) => edit({ ...s, dayTypes: s.dayTypes.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
  const move = (i: number, d: -1 | 1) => {
    const next = [...s.dayTypes];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    edit({ ...s, dayTypes: next });
  };
  const addType = () => {
    const name = `Day type ${s.dayTypes.length + 1}`;
    edit({ ...s, dayTypes: [...s.dayTypes, { code: codeFrom(name, s.dayTypes.map((t) => t.code)), name, weekdays: [], holidays: false }] });
  };

  const save = useMutation({
    mutationFn: () => api<DayRatesView>(`/programs/${programId}/day-rates`, { method: 'PUT', body: { dayRates: s, version: view.version } }),
    onSuccess: async () => {
      setSaved(true);
      await Promise.all([...new Set(['day-rates', 'programs', 'catalog', ...FORECAST_KEYS])].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!error) save.mutate();
      }}
    >
      <p className="hint">
        Labor can be priced differently on some days and on night shifts. A day takes the first day type below that covers it, so put holidays first when a holiday on a weekend should price as a holiday. Days no type covers use each rate's base price. Where a
        rate card has no price for a day type, the uplift assumption chosen here applies; with none, the base price does. Setting up day types retires the old per-row labor uplift.
      </p>

      <section className="card" aria-label="Day types">
        <div className="card-head">
          <h2>Day types</h2>
          <span className="hint">In order of precedence</span>
        </div>
        {s.dayTypes.length ? (
          <div className="table-wrap">
            <table className="data compact day-types-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Code</th>
                  {WEEKDAYS.map((d) => (
                    <th key={d} className="center">
                      {d}
                    </th>
                  ))}
                  <th className="center">Holidays</th>
                  <th>Client uplift</th>
                  <th>Supplier uplift</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {s.dayTypes.map((t, i) => (
                  <tr key={i}>
                    <td>
                      <input
                        className="field"
                        value={t.name}
                        maxLength={60}
                        aria-label={`Day type ${i + 1} name`}
                        disabled={!editable}
                        onChange={(e) => {
                          const wasDerived = t.code === codeFrom(t.name, s.dayTypes.filter((_, j) => j !== i).map((x) => x.code));
                          const name = e.target.value;
                          setType(i, { name, ...(wasDerived ? { code: codeFrom(name, s.dayTypes.filter((_, j) => j !== i).map((x) => x.code)) } : {}) });
                        }}
                      />
                    </td>
                    <td>
                      <input
                        className="field mono"
                        value={t.code}
                        maxLength={20}
                        aria-label={`${t.name} code`}
                        title="Used on rates and in import mappings"
                        disabled={!editable}
                        onChange={(e) => setType(i, { code: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })}
                      />
                    </td>
                    {WEEKDAYS.map((d, wd) => (
                      <td key={d} className="center">
                        <input
                          type="checkbox"
                          aria-label={`${t.name} covers ${d}`}
                          checked={t.weekdays.includes(wd)}
                          disabled={!editable}
                          onChange={(e) => setType(i, { weekdays: e.target.checked ? [...t.weekdays, wd].sort() : t.weekdays.filter((x) => x !== wd) })}
                        />
                      </td>
                    ))}
                    <td className="center">
                      <input type="checkbox" aria-label={`${t.name} covers holidays`} checked={t.holidays} disabled={!editable} onChange={(e) => setType(i, { holidays: e.target.checked })} />
                    </td>
                    <td>
                      <UpliftPicker label={`${t.name} client uplift`} value={t.clientUpliftId} keys={keys} disabled={!editable} onChange={(v) => setType(i, { clientUpliftId: v || undefined })} />
                    </td>
                    <td>
                      <UpliftPicker label={`${t.name} supplier uplift`} value={t.supplierUpliftId} keys={keys} disabled={!editable} onChange={(v) => setType(i, { supplierUpliftId: v || undefined })} />
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {editable && (
                        <>
                          <button type="button" className="icon-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${t.name} up`}>
                            ↑
                          </button>
                          <button type="button" className="icon-btn" onClick={() => move(i, 1)} disabled={i === s.dayTypes.length - 1} aria-label={`Move ${t.name} down`}>
                            ↓
                          </button>
                          <button type="button" className="icon-btn" onClick={() => edit({ ...s, dayTypes: s.dayTypes.filter((_, j) => j !== i) })} aria-label={`Remove ${t.name}`}>
                            ×
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="hint">No day types: every day prices at each rate's base price.</p>
        )}
        {s.dayTypes.length > 0 && (
          <p className="hint" style={{ marginTop: 8 }}>
            {s.dayTypes.map((t) => `${t.name}: ${coverage(t)}`).join(' · ')} · Other days: base price
          </p>
        )}
        {hidden.length > 0 && (
          <p className="hint day-warn" role="status">
            {hidden.join(', ')} never apply{hidden.length === 1 ? 'ies' : ''}: an earlier day type already covers all of {hidden.length === 1 ? 'its' : 'their'} days.
          </p>
        )}
        {editable && (
          <div style={{ marginTop: 8 }}>
            <button type="button" className="btn small" onClick={addType}>
              Add day type
            </button>
          </div>
        )}
      </section>

      <section className="card" aria-label="Overnight shift">
        <div className="card-head">
          <h2>Overnight shift</h2>
          <span className="hint">Labor rows marked Overnight take the higher of the day's price and the overnight price</span>
        </div>
        <div className="form-grid">
          <label className="form-field">
            <span>Client uplift where a card has no overnight price</span>
            <UpliftPicker label="Overnight client uplift" value={s.overnight.clientUpliftId} keys={keys} disabled={!editable} onChange={(v) => edit({ ...s, overnight: { ...s.overnight, clientUpliftId: v || undefined } })} />
          </label>
          <label className="form-field">
            <span>Supplier uplift where a quote has no overnight price</span>
            <UpliftPicker label="Overnight supplier uplift" value={s.overnight.supplierUpliftId} keys={keys} disabled={!editable} onChange={(v) => edit({ ...s, overnight: { ...s.overnight, supplierUpliftId: v || undefined } })} />
          </label>
        </div>
      </section>

      <section className="card" aria-label="Holidays">
        <div className="card-head">
          <h2>Holidays</h2>
          <span className="hint">{s.holidays.length ? `${s.holidays.length} date${s.holidays.length === 1 ? '' : 's'}` : 'One list for the program'}</span>
        </div>
        {s.holidays.length > 0 && (
          <table className="data compact" style={{ maxWidth: 560 }}>
            <thead>
              <tr>
                <th>Date</th>
                <th>Name</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {s.holidays.map((h, i) => (
                <tr key={h.date}>
                  <td className="nowrap">{date(h.date)}</td>
                  <td>
                    <input className="field" value={h.name} maxLength={100} aria-label={`Name for ${h.date}`} disabled={!editable} onChange={(e) => edit({ ...s, holidays: s.holidays.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                  </td>
                  <td>
                    {editable && (
                      <button type="button" className="icon-btn" aria-label={`Remove ${h.date}`} onClick={() => edit({ ...s, holidays: s.holidays.filter((_, j) => j !== i) })}>
                        ×
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {editable && (
          <div className="stack" style={{ marginTop: 8, maxWidth: 560 }}>
            <label className="form-field">
              <span>Add dates: one per line, date first (YYYY-MM-DD), then the name. Pasting two columns from a spreadsheet works.</span>
              <textarea className="field" rows={3} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'2030-01-01  New Year’s Day'} />
            </label>
            <div>
              <button
                type="button"
                className="btn small"
                disabled={!paste.trim()}
                onClick={() => {
                  const r = parseHolidays(paste);
                  setPasteErrors(r.errors);
                  if (r.holidays.length) edit({ ...s, holidays: mergeHolidays(s.holidays, r.holidays) });
                  if (!r.errors.length) setPaste('');
                }}
              >
                Add dates
              </button>
            </div>
            {pasteErrors.length > 0 && (
              <ul className="hint risk-text" role="alert">
                {pasteErrors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {editable && (
        <div className="action-bar">
          <button type="submit" className="btn primary" disabled={!!error || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save day types'}
          </button>
          <UnsavedNote dirty={dirty && !save.isPending} />
          {error && <span className="hint risk-text">{error}</span>}
          {saved && !save.isPending && (
            <span className="hint" role="status">
              Saved. Labor rates now price by day type.
            </span>
          )}
        </div>
      )}
      {save.error && <ErrorBox error={save.error} />}
    </form>
  );
}
