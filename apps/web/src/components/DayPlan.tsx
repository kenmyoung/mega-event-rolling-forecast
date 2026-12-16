// The venue plan by day: the venue's windows on top, every labor and rental
// row with its quantity on each day, then crew and rented units on site. Edit days
// turns the cells into inputs with fill tools. After client sign-off the days
// can still move, but each row's total stays what the client approved.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dailyPeak, dailyTotal, type Daily } from '@rolling-forecast/domain';
import { useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { api, type PlanRow, type VenuePlan } from '../api';
import { windowText } from '../row-windows';
import { byWeek, calendar, copyScaled, fillWindow, isWeekend, onSite, pasteFrom, ramp, setDays, shiftDays, weekOf, type Pattern } from '../day-plan';
import { date, number } from '../format';
import { FORECAST_KEYS, useDayRates } from '../queries';
import { dayTypeResolver, shiftNote } from '../day-types-view';
import { UnsavedNote } from './Unsaved';

const COL = 30;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

type Planned = PlanRow & { shape: 'labor' | 'rental' };

const nameOf = (r: PlanRow) => r.description || r.code;
const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1).replace(/\.0$/, ''));
const unitWord = (r: PlanRow) => (r.shape === 'labor' ? 'crew-days' : 'unit-days');

export function DayPlanCard({ plan, programId }: { plan: VenuePlan; programId: string }) {
  const qc = useQueryClient();
  const rows = useMemo(() => plan.rows.filter((r): r is Planned => r.shape === 'labor' || r.shape === 'rental'), [plan.rows]);
  const [drafts, setDrafts] = useState<Record<string, Daily>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(false);
  const [view, setView] = useState<'day' | 'week'>('day');
  const [active, setActive] = useState<string | null>(null);
  const [sel, setSel] = useState<{ row: string; from: number; to: number } | null>(null);
  const dragging = useRef(false);
  const signedOff = plan.venue.planStatus === 'signed_off';
  // Rows of a line the client has approved: with the plan's sign-off, or on a line approved on its own.
  const approvedLines = useMemo(() => new Set(plan.lines.filter((l) => l.locked).map((l) => l.id)), [plan.lines]);
  const approved = (r: PlanRow) => signedOff || approvedLines.has(r.lineId);
  const dayRates = useDayRates(programId).data?.dayRates;
  // With day types, moving a day can change a row's charge, so the server checks the charge; without, crew-days are the charge.
  const dayTyped = (dayRates?.dayTypes ?? []).some((t) => !t.retired);
  const holidays = useMemo(() => new Map((dayRates?.holidays ?? []).map((h) => [h.date, h.name])), [dayRates]);
  const typeOf = useMemo(() => dayTypeResolver(dayRates), [dayRates]);
  const typeName = useMemo(() => new Map((dayRates?.dayTypes ?? []).map((t) => [t.id ?? '', t.name])), [dayRates]);
  /** Shading for a day, and its name and day type for the tooltip. */
  const dayClass = (d: string) => `${isWeekend(d) ? ' we' : ''}${holidays.has(d) ? ' hol' : ''}`;
  const dayTitle = (d: string) => {
    const t = typeName.get(typeOf(d));
    return [date(d), holidays.get(d), t && t !== holidays.get(d) ? `${t} rates` : t ? 'holiday rates' : ''].filter(Boolean).join(' · ');
  };

  const saved = (r: PlanRow): Daily => r.byDay ?? {};
  const current = (r: PlanRow): Daily => drafts[r.id] ?? saved(r);
  const days = useMemo(() => calendar(plan.windows, rows.map((r) => drafts[r.id] ?? r.byDay)), [plan.windows, rows, drafts]);
  // A labor row names the window it is placed on.
  const windowName = (id: string | null | undefined) => {
    const w = plan.windows.find((x) => x.key === id);
    return w ? windowText(w) : null;
  };
  const index = useMemo(() => new Map(days.map((d, i) => [d, i])), [days]);
  const labor = rows.filter((r) => r.shape === 'labor');
  const equipment = rows.filter((r) => r.shape === 'rental');

  const save = useMutation({
    mutationFn: ({ row, daily }: { row: PlanRow; daily: Daily }) =>
      api(`/programs/${programId}/venues/${plan.venue.id}/plan/rows/${row.id}/days`, { method: 'PUT', body: { daily, version: row.version } }),
    onSuccess: async (_d, { row }) => {
      setErrors(({ [row.id]: _, ...rest }) => rest);
      await Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
      setDrafts(({ [row.id]: _, ...rest }) => rest);
    },
    onError: (e, { row }) => setErrors((x) => ({ ...x, [row.id]: e instanceof Error ? e.message : String(e) })),
  });

  /** Totals drift is only checked here for labor; rental charges are checked by the server, which knows minimum hires. */
  const heldBySignOff = (r: PlanRow, d: Daily) => approved(r) && !dayTyped && r.shape === 'labor' && Math.abs(dailyTotal(d) - dailyTotal(saved(r))) > 1e-6;

  const flush = (r: PlanRow, d = drafts[r.id]) => {
    if (!d || heldBySignOff(r, d)) return;
    save.mutate({ row: r, daily: d });
  };
  const change = (r: PlanRow, d: Daily) => setDrafts((x) => ({ ...x, [r.id]: d }));
  const apply = (r: PlanRow, d: Daily) => {
    change(r, d);
    flush(r, d);
  };

  if (!plan.windows.length && !rows.some((r) => r.byDay)) {
    return (
      <section className="card" aria-label="Plan by day">
        <h2>Plan by day</h2>
        <div className="empty">This venue has no windows yet. Add its windows above to plan labor and rentals by day.</div>
      </section>
    );
  }

  const dirtyIds = Object.keys(drafts);
  const selectedDays = (r: PlanRow) => (sel && sel.row === r.id ? days.slice(Math.min(sel.from, sel.to), Math.max(sel.from, sel.to) + 1) : []);
  const activeRow = rows.find((r) => r.id === active) ?? null;

  // ----- grid geometry
  const weeks = [...new Set(days.map(weekOf))];
  const cols = view === 'day' ? days.length : weeks.length;
  const template = `var(--dp-label) 76px repeat(${cols}, ${COL}px)`;
  const minWidth = `calc(var(--dp-label) + 76px + ${cols * COL}px)`;
  const span = (start: string, end: string) => {
    if (view === 'week') {
      const a = weeks.indexOf(weekOf(start));
      const b = weeks.indexOf(weekOf(end));
      return { from: Math.max(0, a), len: Math.max(1, b - a + 1) };
    }
    const a = index.get(start) ?? 0;
    const b = index.get(end) ?? days.length - 1;
    return { from: a, len: b - a + 1 };
  };

  const crew = onSite(labor.map(current), days);
  const kit = onSite(equipment.map(current), days);
  const peakCrew = Math.max(0, ...crew);
  const peakKit = Math.max(0, ...kit);

  const header = (
    <>
      <span className="dp-label dp-head" />
      <span className="dp-total dp-head hint">Total</span>
      {view === 'day'
        ? days.map((d, i) => {
            const first = i === 0 || d.endsWith('-01');
            return (
              <span key={d} className={`dp-day${dayClass(d)}`} title={dayTitle(d)}>
                <span className="dp-month">{first ? MONTHS.at(Number(d.slice(5, 7)) - 1) : ''}</span>
                <span className="dp-wd">{WEEKDAY.at(new Date(`${d}T00:00:00Z`).getUTCDay())}</span>
                <strong>{Number(d.slice(8))}</strong>
              </span>
            );
          })
        : weeks.map((w) => (
            <span key={w} className="dp-day" title={`Week of ${date(w)}`}>
              <span className="dp-month">{w.endsWith('-01') || Number(w.slice(8)) <= 7 ? MONTHS.at(Number(w.slice(5, 7)) - 1) : ''}</span>
              <span className="dp-wd">wk</span>
              <strong>{Number(w.slice(8))}</strong>
            </span>
          ))}
    </>
  );

  const placed = (from: number, len: number, node: ReactNode) => (
    <>
      {from > 0 && <span style={{ gridColumn: `span ${from}` }} />}
      {node}
      {cols - from - len > 0 && <span style={{ gridColumn: `span ${cols - from - len}` }} />}
    </>
  );

  const section = (label: string) => (
    <span className="dp-section" style={{ gridColumn: `1 / span ${cols + 2}` }}>
      {label}
    </span>
  );

  const rowLine = (r: Planned) => {
    const d = current(r);
    const total = dailyTotal(d);
    const peak = dailyPeak(d).qty || 1;
    const drift = approved(r) && !dayTyped ? total - dailyTotal(saved(r)) : 0;
    const noDays = !r.byDay && !drafts[r.id];
    const weekly = view === 'week' ? byWeek(d) : null;
    const weekPeak = weekly ? Math.max(1, ...Object.values(weekly)) : 1;
    const label = (
      <span className="dp-label" title={`${r.lineCode} · ${r.code}`}>
        <span className="dp-name">{nameOf(r)}</span>
        <span className="hint">
          {r.shape === 'labor' ? (windowName(r.windowId) ?? (r.phase || 'no phase')) : r.code}
          {r.spreadAssumed && !drafts[r.id] ? ' · spread assumed' : ''}
          {noDays ? ' · days not set' : ''}
          {r.shape === 'labor' && r.billable === false ? ' · not billable' : ''}
          {r.shape === 'labor' && shiftNote(dayRates, r.shiftId) ? ` · ${shiftNote(dayRates, r.shiftId)} shift` : ''}
        </span>
      </span>
    );
    const totalCell = (
      <span className={`dp-total${Math.abs(drift) > 1e-6 ? ' drift' : ''}`} title={`${fmt(total)} ${unitWord(r)}`}>
        {noDays ? <span className="hint">{fmt((r.crew ?? r.units ?? 0) * (r.days ?? 0))}</span> : <strong>{fmt(total)}</strong>}
        {Math.abs(drift) > 1e-6 && <span className="dp-drift">{drift > 0 ? '+' : ''}{fmt(drift)}</span>}
      </span>
    );
    const cls = r.shape === 'labor' ? 'lab' : 'eqp';
    if (view === 'week') {
      return (
        <div key={r.id} className="dp-row" style={{ display: 'contents' }}>
          {label}
          {totalCell}
          {weeks.map((w) => {
            const v = weekly![w] ?? 0;
            return (
              <span key={w} className="dp-cell">
                {v > 0 && (
                  <span className={`dp-tile ${cls}`} style={{ opacity: 0.35 + 0.65 * (v / weekPeak) }} title={`Week of ${date(w)}: ${fmt(v)} ${unitWord(r)}`}>
                    {fmt(v)}
                  </span>
                )}
              </span>
            );
          })}
        </div>
      );
    }
    if (!editing) {
      return (
        <div key={r.id} className="dp-row" style={{ display: 'contents' }}>
          {label}
          {totalCell}
          {days.map((day) => {
            const v = d[day] ?? 0;
            return (
              <span key={day} className={`dp-cell${dayClass(day)}`}>
                {v > 0 && (
                  <span className={`dp-tile ${cls}${r.spreadAssumed && !drafts[r.id] ? ' assumed' : ''}`} style={{ opacity: 0.35 + 0.65 * (v / peak) }} title={`${date(day)}: ${fmt(v)}`}>
                    {fmt(v)}
                  </span>
                )}
              </span>
            );
          })}
        </div>
      );
    }
    const chosen = new Set(selectedDays(r));
    return (
      <div
        key={r.id}
        className="dp-row"
        data-row={r.id}
        style={{ display: 'contents' }}
        onBlur={(e) => {
          const to = (e.relatedTarget as HTMLElement | null)?.closest?.('[data-row]')?.getAttribute('data-row');
          const tools = (e.relatedTarget as HTMLElement | null)?.closest?.('.dp-tools');
          if (to !== r.id && !tools) flush(r);
        }}
      >
        {label}
        {totalCell}
        {days.map((day, i) => {
          const v = d[day];
          const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
            const move = (rowId: string, col: number) => document.querySelector<HTMLInputElement>(`[data-cell="${rowId}:${col}"]`)?.focus();
            const at = rows.indexOf(r);
            if (e.key === 'ArrowRight' && (e.currentTarget.selectionStart ?? 0) >= e.currentTarget.value.length) (e.preventDefault(), move(r.id, i + 1));
            else if (e.key === 'ArrowLeft' && (e.currentTarget.selectionStart ?? 0) === 0) (e.preventDefault(), move(r.id, i - 1));
            else if (e.key === 'ArrowDown' && rows[at + 1]) (e.preventDefault(), move(rows[at + 1]!.id, i));
            else if (e.key === 'ArrowUp' && at > 0) (e.preventDefault(), move(rows[at - 1]!.id, i));
            else if (e.key === 'Enter') (e.preventDefault(), flush(r));
          };
          const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
            const text = e.clipboardData.getData('text');
            if (!/[\t\n,]/.test(text.trim())) return;
            e.preventDefault();
            change(r, pasteFrom(current(r), day, text).daily);
          };
          return (
            <span key={day} className={`dp-cell${dayClass(day)}${chosen.has(day) ? ' sel' : ''}`}>
              <input
                className={`dp-input ${cls}`}
                inputMode="decimal"
                data-cell={`${r.id}:${i}`}
                aria-label={`${nameOf(r)}, ${date(day)}`}
                value={v ? fmt(v) : ''}
                onFocus={(e) => {
                  setActive(r.id);
                  e.currentTarget.select();
                }}
                onMouseDown={(e) => {
                  dragging.current = true;
                  setActive(r.id);
                  setSel(e.shiftKey && sel?.row === r.id ? { ...sel, to: i } : { row: r.id, from: i, to: i });
                }}
                onMouseEnter={() => {
                  if (dragging.current && sel?.row === r.id) setSel({ ...sel, to: i });
                }}
                onMouseUp={(e) => {
                  dragging.current = false;
                  // Keep the whole value selected so typing replaces it.
                  e.preventDefault();
                  e.currentTarget.select();
                }}
                onKeyDown={onKey}
                onPaste={onPaste}
                onChange={(e) => {
                  const n = e.target.value === '' ? 0 : Number(e.target.value);
                  if (!Number.isFinite(n) || n < 0) return;
                  const targets = chosen.has(day) && chosen.size > 1 ? [...chosen] : [day];
                  change(r, setDays(current(r), targets, n));
                }}
              />
            </span>
          );
        })}
      </div>
    );
  };

  const bars = (values: number[], peakValue: number, cls: string, label: string, note: string) => {
    const shown = view === 'day' ? values : weeks.map((w) => Math.max(0, ...days.map((d, i) => (weekOf(d) === w ? values[i]! : 0))));
    return (
      <>
        <span className="dp-label">
          <span className="dp-name">{label}</span>
          <span className="hint">{note}</span>
        </span>
        <span className="dp-total">
          <strong>{fmt(peakValue)}</strong>
          <span className="hint">peak</span>
        </span>
        {shown.map((v, i) => (
          <span key={i} className="dp-bar-cell" title={`${view === 'day' ? date(days[i]!) : `Week of ${date(weeks[i]!)}`}: ${fmt(v)}`}>
            {v > 0 && (
              <>
                <span className="dp-bar-num">{fmt(v)}</span>
                <span className={`dp-bar ${cls}${v === peakValue ? ' peak' : ''}`} style={{ height: `${(v / Math.max(1, peakValue)) * 100}%` }} />
              </>
            )}
          </span>
        ))}
      </>
    );
  };

  return (
    <section className="card" aria-label="Plan by day">
      <div className="card-head">
        <h2>Plan by day</h2>
        <span className="hint">
          {signedOff
            ? dayTyped
              ? 'Signed off: days can move as long as each row’s charge stays as approved.'
              : 'Signed off: days can move, each row’s total stays as approved.'
            : view === 'week'
              ? 'Each week shows crew-days and unit-days; bars show the busiest day.'
              : `Labor in people per day, rentals in units per day. Weekends shaded${holidays.size ? ', holidays marked' : ''}.`}
        </span>
        <div className="actions">
          <div className="seg" role="group" aria-label="Scale">
            <button type="button" className={view === 'day' ? 'on' : ''} aria-pressed={view === 'day'} onClick={() => setView('day')}>
              Days
            </button>
            <button type="button" className={view === 'week' ? 'on' : ''} aria-pressed={view === 'week'} onClick={() => (setView('week'), setEditing(false))}>
              Weeks
            </button>
          </div>
          {plan.canEditDays && rows.length > 0 && (
            <button
              type="button"
              className={`btn small${editing ? ' primary' : ''}`}
              onClick={() => {
                if (editing) rows.forEach((r) => flush(r));
                setEditing(!editing);
                setView('day');
                setSel(null);
              }}
            >
              {editing ? 'Done' : 'Edit days'}
            </button>
          )}
        </div>
      </div>

      {editing && <Tools plan={plan} rows={rows} row={activeRow} selected={activeRow ? selectedDays(activeRow) : []} current={current} apply={apply} />}

      {rows.length === 0 ? (
        <div className="empty">No labor or rental rows at this venue yet.</div>
      ) : (
        <div className="table-wrap" onMouseUp={() => (dragging.current = false)}>
          <div className="dp" style={{ gridTemplateColumns: template, minWidth }}>
            {header}
            {plan.windows.map((w, i) => {
              const s = span(w.start, w.end);
              return (
                <div key={w.key} style={{ display: 'contents' }}>
                  <span className="dp-label">
                    <span className={`dp-name${w.phaseId ? '' : ' info'}`}>{w.label}</span>
                    <span className="hint">{w.phaseId ? w.phase : 'information only'}</span>
                  </span>
                  <span className="dp-total hint">{w.days} d</span>
                  {placed(s.from, s.len, <span className={w.phaseId ? `dp-window w${i % 4}` : 'dp-window info'} style={{ gridColumn: `span ${s.len}` }} title={`${w.label}${w.phaseId ? ` (${w.phase})` : ', information only'}: ${date(w.start)} to ${date(w.end)}`}>{s.len * COL >= 110 ? `${date(w.start)} – ${date(w.end)}` : ''}</span>)}
                </div>
              );
            })}
            {labor.length > 0 && section(view === 'week' ? 'Labor · crew-days per week' : 'Labor · people per day')}
            {labor.map(rowLine)}
            {equipment.length > 0 && section(view === 'week' ? 'Rental · unit-days per week' : 'Rental · units per day')}
            {equipment.map(rowLine)}
            {section('On site')}
            {labor.length > 0 && bars(crew, peakCrew, 'lab', 'Crew on site', view === 'week' ? 'Busiest day each week' : 'People, all labor rows')}
            {equipment.length > 0 && bars(kit, peakKit, 'eqp', 'Rented units on site', view === 'week' ? 'Busiest day each week' : 'Units, not added to crew')}
          </div>
        </div>
      )}

      {Object.entries(errors).map(([id, msg]) => (
        <p key={id} className="small risk-text" role="alert">
          {nameOf(rows.find((r) => r.id === id) ?? ({ code: '' } as PlanRow))}: {msg}
        </p>
      ))}
      {editing && rows.some((r) => drafts[r.id] && heldBySignOff(r, drafts[r.id]!)) && (
        <p className="small callout warn">Rows marked in amber no longer match their signed-off total. Bring them back to it, or start a new plan version to change totals.</p>
      )}
      {editing && (
        <div className="action-bar" style={{ marginTop: 8 }}>
          <span className="hint">Changes save when you leave a row. Drag or Shift-click to select days, then type to set them all. Paste a run of numbers from Excel into a day.</span>
          {dirtyIds.length > 0 && (
            <button type="button" className="btn small" onClick={() => setDrafts({})}>
              Undo unsaved changes
            </button>
          )}
          <UnsavedNote dirty={dirtyIds.length > 0} />
        </div>
      )}
      {!editing && rows.some((r) => r.spreadAssumed) && (
        <p className="small hint">
          {number(rows.filter((r) => r.spreadAssumed).length)} {rows.filter((r) => r.spreadAssumed).length === 1 ? 'row shows an assumed spread' : 'rows show an assumed spread'} (from the first day of its window) until days are entered.
        </p>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ tools

function Tools({ plan, rows, row, selected, current, apply }: { plan: VenuePlan; rows: PlanRow[]; row: PlanRow | null; selected: string[]; current: (r: PlanRow) => Daily; apply: (r: PlanRow, d: Daily) => void }) {
  const [win, setWin] = useState(plan.windows[0]?.key ?? '');
  const [qty, setQty] = useState('');
  const [pattern, setPattern] = useState<Pattern>('weekdays');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [source, setSource] = useState('');
  const [scale, setScale] = useState('1');
  const [shift, setShift] = useState('');
  if (!row) return <p className="dp-tools hint">Click a day in a row to use the fill tools on that row.</p>;
  const w = plan.windows.find((x) => x.key === win);
  const src = rows.find((r) => r.id === source && r.id !== row.id);
  return (
    <div className="dp-tools" role="group" aria-label={`Fill tools for ${row.description || row.code}`}>
      <strong>{row.description || row.code}</strong>
      <span className="dp-tool">
        Fill
        <select aria-label="Window" value={win} onChange={(e) => setWin(e.target.value)}>
          {plan.windows.map((x) => (
            <option key={x.key} value={x.key}>
              {x.label}
            </option>
          ))}
        </select>
        with
        <input aria-label="Quantity per day" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} style={{ width: 52 }} />
        on
        <select aria-label="Days" value={pattern} onChange={(e) => setPattern(e.target.value as Pattern)}>
          <option value="weekdays">weekdays</option>
          <option value="weekdays-sat">Mon to Sat</option>
          <option value="all">every day</option>
        </select>
        <button type="button" className="btn small" disabled={!w || qty === '' || !(Number(qty) >= 0)} onClick={() => apply(row, fillWindow(current(row), w!, Number(qty), pattern))}>
          Fill
        </button>
      </span>
      <span className="dp-tool">
        Ramp selected days from
        <input aria-label="Ramp from" inputMode="decimal" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 44 }} />
        to
        <input aria-label="Ramp to" inputMode="decimal" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 44 }} />
        <button type="button" className="btn small" disabled={selected.length < 2 || from === '' || to === ''} onClick={() => apply(row, ramp(current(row), selected, Number(from), Number(to)))}>
          Ramp
        </button>
      </span>
      <span className="dp-tool">
        Copy
        <select aria-label="Copy from row" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">another row…</option>
          {rows
            .filter((r) => r.id !== row.id)
            .map((r) => (
              <option key={r.id} value={r.id}>
                {r.description || r.code}
              </option>
            ))}
        </select>
        ×
        <input aria-label="Scale" inputMode="decimal" value={scale} onChange={(e) => setScale(e.target.value)} style={{ width: 44 }} />
        <button type="button" className="btn small" disabled={!src || !(Number(scale) >= 0)} onClick={() => apply(row, copyScaled(current(src!), Number(scale)))}>
          Copy
        </button>
      </span>
      <span className="dp-tool">
        Shift by
        <input aria-label="Days to shift" inputMode="numeric" value={shift} onChange={(e) => setShift(e.target.value)} style={{ width: 44 }} placeholder="±" />
        days
        <button type="button" className="btn small" disabled={!Number.isInteger(Number(shift)) || Number(shift) === 0} onClick={() => apply(row, shiftDays(current(row), Number(shift)))}>
          Shift
        </button>
      </span>
      <button type="button" className="btn small" disabled={!selected.length} onClick={() => apply(row, setDays(current(row), selected, 0))}>
        Clear selected
      </button>
    </div>
  );
}
