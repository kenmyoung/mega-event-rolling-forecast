// Program setup › Day types: the days that price labor differently (weekends,
// holidays), the holiday list, the shifts a labor row can be worked on, and
// the uplifts used where a rate card gives no price for a day type or shift.

import { dayRatesProblem, DAY_TYPE_MAX } from '@rolling-forecast/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AssumptionSelect } from './AssumptionSelect';
import { api, type AssumptionRow, type DayRates, type DayRatesView, type DayTypeSetting, type ShiftSetting } from '../api';
import { coverage, coveredBy, mergeHolidays, nextName, parseHolidays, WEEKDAYS } from '../day-types-view';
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

/** An uplift is an assumption whose purpose is Labor uplift. */
function UpliftPicker({ value, onChange, rows, label, disabled }: { value: string | undefined; onChange: (v: string) => void; rows: AssumptionRow[]; label: string; disabled: boolean }) {
  return <AssumptionSelect className="field" label={label} rows={rows} use="uplift" value={value ?? ''} onChange={onChange} none="None (base price)" disabled={disabled} />;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What a saved change would do to labor rows already in the forecast. */
interface Repriced {
  rows: number;
  signedOff: number;
}

function DayTypesForm({ view, saved, setSaved }: { view: DayRatesView; saved: boolean; setSaved: (v: boolean) => void }) {
  const { programId } = useProgram();
  const qc = useQueryClient();
  const [s, setS] = useState<DayRates>(view.dayRates);
  const [paste, setPaste] = useState('');
  const [pasteErrors, setPasteErrors] = useState<string[]>([]);
  const [effect, setEffect] = useState<Repriced | null>(null);
  const { dirty } = useUnsavedChanges(s);
  const editable = view.canEdit;
  const assumptions = useQuery({ queryKey: ['assumptions', programId], queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions`) });
  const keys = assumptions.data ?? [];
  const error = dayRatesProblem(s);
  const live = s.dayTypes.filter((t) => !t.retired);

  const edit = (next: DayRates) => {
    setSaved(false);
    setEffect(null);
    setS(next);
  };
  const setType = (i: number, patch: Partial<DayTypeSetting>) => edit({ ...s, dayTypes: s.dayTypes.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
  const setShift = (i: number, patch: Partial<ShiftSetting>) => edit({ ...s, shifts: s.shifts.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const addType = () => edit({ ...s, dayTypes: [...s.dayTypes, { name: nextName('Day type', s.dayTypes.map((t) => t.name)), weekdays: [], holidays: false, retired: false }] });
  const addShift = () => edit({ ...s, shifts: [...s.shifts, { name: nextName('Shift', s.shifts.map((x) => x.name)), retired: false }] });

  const save = useMutation({
    mutationFn: () => api<DayRatesView>(`/programs/${programId}/day-rates`, { method: 'PUT', body: { dayRates: s, version: view.version } }),
    onSuccess: async () => {
      setSaved(true);
      await Promise.all([...new Set(['day-rates', 'programs', 'catalog', 'assumptions', ...FORECAST_KEYS])].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  // Before saving, see whether the change reprices labor rows already in the forecast, and say so.
  const check = useMutation({
    mutationFn: () => api<Repriced>(`/programs/${programId}/day-rates/preview`, { method: 'POST', body: { dayRates: s } }),
    onSuccess: (r) => {
      if (r.rows === 0) save.mutate();
      else setEffect(r);
    },
  });
  const busy = save.isPending || check.isPending;

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!error && !busy) check.mutate();
      }}
    >
      <p className="hint">
        Labor can be priced differently on some days and on some shifts. A day of the week belongs to one day type, and one day type covers the holiday list. A holiday always prices as a holiday, whatever day of the week it falls on. Days no day type covers use
        each rate's base price. Where a rate card has no price for a day type or shift, the uplift chosen here applies; with none, the base price does. Setting up day types retires the old per-row labor uplift.
      </p>

      <section className="card" aria-label="Day types">
        <div className="card-head">
          <h2>Day types</h2>
          <span className="hint">Up to {DAY_TYPE_MAX}</span>
        </div>
        {s.dayTypes.length ? (
          <div className="table-wrap">
            <table className="data compact day-types-table">
              <thead>
                <tr>
                  <th>Name</th>
                  {WEEKDAYS.map((d) => (
                    <th key={d} className="center">
                      {d}
                    </th>
                  ))}
                  <th className="center">Holidays</th>
                  <th>Client uplift</th>
                  <th>Supplier uplift</th>
                  <th>Prices</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {s.dayTypes.map((t, i) => {
                  const fixed = !editable || t.retired;
                  const holidayTaken = coveredBy(s, i, 'holidays');
                  return (
                    <tr key={t.id ?? `new-${i}`} className={t.retired ? 'retired' : undefined}>
                      <td>
                        <div className="day-name">
                          <input className="field" value={t.name} maxLength={60} aria-label={`Day type ${i + 1} name`} disabled={!editable} onChange={(e) => setType(i, { name: e.target.value })} />
                          {t.retired && <span className="chip">Retired</span>}
                        </div>
                      </td>
                      {WEEKDAYS.map((d, wd) => {
                        const taken = coveredBy(s, i, wd);
                        return (
                          <td key={d} className="center">
                            <input
                              type="checkbox"
                              aria-label={`${t.name} covers ${d}`}
                              title={taken && !t.retired ? `${taken} covers ${d}` : undefined}
                              checked={t.weekdays.includes(wd)}
                              disabled={fixed || (!!taken && !t.weekdays.includes(wd))}
                              onChange={(e) => setType(i, { weekdays: e.target.checked ? [...t.weekdays, wd].sort() : t.weekdays.filter((x) => x !== wd) })}
                            />
                          </td>
                        );
                      })}
                      <td className="center">
                        <input
                          type="checkbox"
                          aria-label={`${t.name} covers holidays`}
                          title={holidayTaken && !t.retired ? `${holidayTaken} covers holidays` : undefined}
                          checked={t.holidays}
                          disabled={fixed || (!!holidayTaken && !t.holidays)}
                          onChange={(e) => setType(i, { holidays: e.target.checked })}
                        />
                      </td>
                      <td>
                        <UpliftPicker label={`${t.name} client uplift`} value={t.clientUpliftId} rows={keys} disabled={fixed} onChange={(v) => setType(i, { clientUpliftId: v || undefined })} />
                      </td>
                      <td>
                        <UpliftPicker label={`${t.name} supplier uplift`} value={t.supplierUpliftId} rows={keys} disabled={fixed} onChange={(v) => setType(i, { supplierUpliftId: v || undefined })} />
                      </td>
                      <td className="hint nowrap">{t.prices ? plural(t.prices, 'rate', 'rates') : 'None'}</td>
                      <td className="nowrap">
                        {editable &&
                          (t.retired ? (
                            <button type="button" className="btn small" onClick={() => setType(i, { retired: false })} aria-label={`Restore ${t.name}`}>
                              Restore
                            </button>
                          ) : t.prices ? (
                            <button type="button" className="btn small" onClick={() => setType(i, { retired: true })} aria-label={`Retire ${t.name}`} title="Rates hold prices for it, so it is retired, not removed. Its days go back to the base price and its prices are kept.">
                              Retire
                            </button>
                          ) : (
                            <button type="button" className="icon-btn" onClick={() => edit({ ...s, dayTypes: s.dayTypes.filter((_, j) => j !== i) })} aria-label={`Remove ${t.name}`}>
                              ×
                            </button>
                          ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="hint">No day types: every day prices at each rate's base price.</p>
        )}
        {live.length > 0 && (
          <p className="hint" style={{ marginTop: 8 }}>
            {live.map((t) => `${t.name}: ${coverage(t)}`).join(' · ')} · Other days: base price
          </p>
        )}
        {live.some((t) => t.holidays) === false && s.holidays.length > 0 && (
          <p className="hint day-warn" role="status">
            The holiday list has dates, but no day type covers holidays, so they price like any other day.
          </p>
        )}
        {editable && (
          <div style={{ marginTop: 8 }}>
            <button type="button" className="btn small" onClick={addType} disabled={live.length >= DAY_TYPE_MAX}>
              Add day type
            </button>
          </div>
        )}
      </section>

      <section className="card" aria-label="Shifts">
        <div className="card-head">
          <h2>Shifts</h2>
          <span className="hint">A labor row on a shift other than the standard one takes the higher of the day's price and the shift's price</span>
        </div>
        <div className="table-wrap">
          <table className="data compact shift-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Client uplift</th>
                <th>Supplier uplift</th>
                <th>In use</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {s.shifts.map((x, i) => {
                const fixed = !editable || x.retired;
                const used = [x.rows ? plural(x.rows, 'labor row', 'labor rows') : '', x.prices ? plural(x.prices, 'rate', 'rates') : ''].filter(Boolean).join(', ');
                return (
                  <tr key={x.id ?? `new-${i}`} className={x.retired ? 'retired' : undefined}>
                    <td>
                      <div className="day-name">
                        <input className="field" value={x.name} maxLength={60} aria-label={`Shift ${i + 1} name`} disabled={!editable} onChange={(e) => setShift(i, { name: e.target.value })} />
                        {x.standard && <span className="chip">Standard</span>}
                        {x.retired && <span className="chip">Retired</span>}
                      </div>
                    </td>
                    {x.standard ? (
                      <td colSpan={2} className="hint">
                        Priced at each day's own price. New labor rows start on it.
                      </td>
                    ) : (
                      <>
                        <td>
                          <UpliftPicker label={`${x.name} client uplift`} value={x.clientUpliftId} rows={keys} disabled={fixed} onChange={(v) => setShift(i, { clientUpliftId: v || undefined })} />
                        </td>
                        <td>
                          <UpliftPicker label={`${x.name} supplier uplift`} value={x.supplierUpliftId} rows={keys} disabled={fixed} onChange={(v) => setShift(i, { supplierUpliftId: v || undefined })} />
                        </td>
                      </>
                    )}
                    <td className="hint nowrap">{used || (x.standard ? '' : 'Not used')}</td>
                    <td className="nowrap">
                      {editable &&
                        !x.standard &&
                        (x.retired ? (
                          <button type="button" className="btn small" onClick={() => setShift(i, { retired: false })} aria-label={`Restore ${x.name}`}>
                            Restore
                          </button>
                        ) : used ? (
                          <button type="button" className="btn small" onClick={() => setShift(i, { retired: true })} aria-label={`Retire ${x.name}`} title="It is in use, so it is retired, not removed. Rows already on it keep it.">
                            Retire
                          </button>
                        ) : (
                          <button type="button" className="icon-btn" onClick={() => edit({ ...s, shifts: s.shifts.filter((_, j) => j !== i) })} aria-label={`Remove ${x.name}`}>
                            ×
                          </button>
                        ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {editable && (
          <div style={{ marginTop: 8 }}>
            <button type="button" className="btn small" onClick={addShift}>
              Add shift
            </button>
          </div>
        )}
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

      {effect && (
        <div className="card day-warn" role="alert">
          <p>
            Saving this reprices {plural(effect.rows, 'labor row', 'labor rows')} already in the forecast.
            {effect.signedOff > 0 ? ` ${effect.signedOff === 1 ? 'One of them is' : `${effect.signedOff} of them are`} approved by the client, so the change waits until the venue plan is reopened or the line is revised.` : ''}
          </p>
          <div className="day-name" style={{ marginTop: 8 }}>
            {effect.signedOff === 0 && (
              <button type="button" className="btn primary" disabled={busy} onClick={() => save.mutate()}>
                Save and reprice
              </button>
            )}
            <button type="button" className="btn" onClick={() => setEffect(null)}>
              {effect.signedOff === 0 ? 'Cancel' : 'Close'}
            </button>
          </div>
        </div>
      )}
      {editable && (
        <div className="action-bar">
          <button type="submit" className="btn primary" disabled={!!error || busy || !!effect}>
            {busy ? 'Saving…' : 'Save day types'}
          </button>
          <UnsavedNote dirty={dirty && !busy} />
          {error && <span className="hint risk-text">{error}</span>}
          {saved && !busy && (
            <span className="hint" role="status">
              Saved.
            </span>
          )}
        </div>
      )}
      {(save.error || check.error) && <ErrorBox error={(save.error ?? check.error)!} />}
    </form>
  );
}
