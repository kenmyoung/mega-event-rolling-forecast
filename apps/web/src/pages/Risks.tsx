// Risk and contingency: the contingency position, the risk register priced
// by PERT, and contingency drawdowns with approval above the threshold.
// The app gives a risk its code and a drawdown its number. A risk's owner is
// a person on the program's team.

import { lineTitle, parsePastedRisks, RISK_PASTE_COLUMNS, RISK_PASTE_MAX } from '@rolling-forecast/domain';
import { lineCategory } from '../lines-view';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState, type ReactNode } from 'react';
import { api, type Contingency, type Drawdown, type RiskRow } from '../api';
import { useProgram } from '../components/Shell';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, number, pct } from '../format';
import { RISK_KEYS, useContingency, useDrawdowns, useLines, useMe, useMembers, useRisks } from '../queries';

const STATUS_CHIP: Record<string, string> = { Open: 'risk', Occurred: 'blue', Closed: '', Pending: 'risk', Approved: 'good', Rejected: '' };

function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all(RISK_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

export function RisksPage() {
  const { programId, program, can } = useProgram();
  const cont = useContingency(programId);
  const risks = useRisks(programId);
  const draws = useDrawdowns(programId);
  const cur = program?.currency ?? 'USD';

  if (cont.error) return <ErrorBox error={cont.error} />;
  if (!cont.data || !risks.data || !draws.data) return <Skeletons />;

  return (
    <>
      <header className="page-head">
        <div>
          <nav aria-label="Breadcrumb" className="breadcrumb">
            <Link to="/p/$programId/cockpit" params={{ programId }}>
              Cockpit
            </Link>
            <span aria-hidden="true">/</span>
            <span>Risk and contingency</span>
          </nav>
          <h1>Risk and contingency</h1>
        </div>
      </header>
      <ContingencyPanel c={cont.data} cur={cur} />
      <Register risks={risks.data} programId={programId} cur={cur} canManage={can('risks.manage')} />
      <Drawdowns draws={draws.data} risks={risks.data} programId={programId} cur={cur} canDraw={can('contingency.draw')} threshold={cont.data.approvalThreshold} />
    </>
  );
}

// -------------------------------------------------------------- contingency

function ContingencyPanel({ c, cur }: { c: Contingency; cur: string }) {
  const m = (v: number) => money(v, cur);
  const short = c.surplus < 0;
  // Bar over the budget: drawn, then what open risks need, then what is left.
  const scale = Math.max(c.budget, c.drawn + c.requiredForOpenRisks, 1);
  const w = (v: number) => `${(Math.max(0, v) / scale) * 100}%`;
  return (
    <section className="card" aria-label="Contingency">
      <div className="card-head">
        <h2>Contingency</h2>
        <span className="hint">
          {c.approvalThreshold > 0 ? `Drawdowns above ${m(c.approvalThreshold)} need approval` : 'Every drawdown needs approval'}
          {c.pendingCount ? ` · ${c.pendingCount} waiting (${m(c.pendingAmount)})` : ''}
        </span>
      </div>
      <div className="grid-4" style={{ gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' }}>
        <Kpi label="Budget" value={m(c.budget)} small />
        <Kpi label="Drawn" value={m(c.drawn)} note="Approved drawdowns" small />
        <Kpi label="Remaining" value={m(c.remaining)} small />
        <Kpi label="Required for open risks" value={m(c.requiredForOpenRisks)} note={`${c.openRisks} open ${c.openRisks === 1 ? 'risk' : 'risks'}, probability × PERT`} small />
        <Kpi label={short ? 'Shortfall' : 'Surplus'} value={m(Math.abs(c.surplus))} note={short ? 'Open risks need more than remains' : 'Remaining after open risks'} small />
      </div>
      <div className="cbar" role="img" aria-label={`Of ${m(c.budget)}: ${m(c.drawn)} drawn, ${m(c.requiredForOpenRisks)} required for open risks, ${short ? `${m(-c.surplus)} short` : `${m(c.surplus)} spare`}`}>
        <span style={{ width: w(c.drawn), background: 'var(--blue-900)' }} title={`Drawn ${m(c.drawn)}`} />
        <span style={{ width: w(c.requiredForOpenRisks), background: short ? 'var(--risk)' : 'var(--blue-400)' }} title={`Required for open risks ${m(c.requiredForOpenRisks)}`} />
        {!short && <span style={{ width: w(c.surplus), background: 'var(--blue-50)' }} title={`Surplus ${m(c.surplus)}`} />}
        {short && <i className="cbar-budget" style={{ left: w(c.budget) }} title={`Budget ${m(c.budget)}`} />}
      </div>
      <div className="legend">
        <span>
          <span className="swatch" style={{ background: 'var(--blue-900)' }} aria-hidden="true" /> Drawn
        </span>
        <span>
          <span className="swatch" style={{ background: short ? 'var(--risk)' : 'var(--blue-400)' }} aria-hidden="true" /> Required for open risks
        </span>
        {!short && (
          <span>
            <span className="swatch" style={{ background: 'var(--blue-50)', border: '1px solid var(--blue-200)' }} aria-hidden="true" /> Surplus
          </span>
        )}
      </div>
      <p className="small">
        Open-risk exposure {m(c.exposure.upside)} to {m(c.exposure.downside)} (expected {m(c.exposure.expected)}). Risk-adjusted gross profit {m(c.riskAdjustedGp)} ({pct(c.riskAdjustedGpPct)}), after
        open risks and the {m(c.managementReserve)} management reserve.
      </p>
    </section>
  );
}

// ------------------------------------------------------------------ register

interface RiskForm {
  title: string;
  status: RiskRow['status'];
  probability: string;
  min: string;
  mostLikely: string;
  max: string;
  /** A person on the program's team; '' = nobody. */
  ownerId: string;
  lineId: string;
  trigger: string;
  response: string;
}

const toForm = (r?: RiskRow): RiskForm =>
  r
    ? { title: r.title, status: r.status, probability: String(Math.round(r.probability * 1000) / 10), min: String(r.min), mostLikely: String(r.mostLikely), max: String(r.max), ownerId: r.ownerId ?? '', lineId: r.lineId ?? '', trigger: r.trigger, response: r.response }
    : { title: '', status: 'Open', probability: '', min: '', mostLikely: '', max: '', ownerId: '', lineId: '', trigger: '', response: '' };

function Register({ risks, programId, cur, canManage }: { risks: RiskRow[]; programId: string; cur: string; canManage: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [show, setShow] = useState<'open' | 'all'>('open');
  const [said, setSaid] = useState('');
  const edit = useDiscardGuard();
  const shown = show === 'open' ? risks.filter((r) => r.status !== 'Closed') : risks;
  const m = (v: number) => money(v, cur);
  return (
    <UnsavedScope scope={edit.scope}>
    <section className="card flush" aria-label="Risk register">
      <div className="card-head" style={{ padding: '18px 20px 0' }}>
        <h2>Risk register</h2>
        <div className="actions">
          <div role="tablist" aria-label="Show" className="tabs" style={{ minWidth: 260 }}>
            <button type="button" role="tab" aria-selected={show === 'open'} onClick={() => void edit.guard(() => setShow('open'))}>
              Open and occurred
            </button>
            <button type="button" role="tab" aria-selected={show === 'all'} onClick={() => void edit.guard(() => setShow('all'))}>
              All
            </button>
          </div>
          {canManage && editing !== 'paste' && (
            <button type="button" className="btn small" onClick={() => void edit.guard(() => (setSaid(''), setEditing('paste')))}>
              Paste several
            </button>
          )}
          {canManage && editing !== 'new' && (
            <button type="button" className="btn primary small" onClick={() => void edit.guard(() => (setSaid(''), setEditing('new')))}>
              Add risk
            </button>
          )}
        </div>
      </div>
      {said && (
        <p className="hint" role="status" style={{ padding: '0 20px' }}>
          {said}
        </p>
      )}
      {editing === 'new' && (
        <div style={{ padding: '0 20px' }}>
          <RiskEditor programId={programId} onDone={() => setEditing(null)} />
        </div>
      )}
      {editing === 'paste' && (
        <div style={{ padding: '0 20px 16px' }}>
          <PasteRisks
            programId={programId}
            onCancel={() => setEditing(null)}
            onDone={(text) => {
              setSaid(text);
              setEditing(null);
            }}
          />
        </div>
      )}
      {shown.length === 0 ? (
        <div className="empty">{risks.length ? 'No open risks.' : 'The register is empty.'}</div>
      ) : (
        <div className="table-wrap">
          <table className="data" style={{ minWidth: 980 }}>
            <thead>
              <tr>
                <th scope="col">Risk</th>
                <th scope="col">Status</th>
                <th scope="col" className="r">
                  Probability
                </th>
                <th scope="col" className="r">
                  Impact min · likely · max
                </th>
                <th scope="col" className="r">
                  PERT
                </th>
                <th scope="col" className="r">
                  Expected
                </th>
                <th scope="col" className="r">
                  Drawn
                </th>
                {canManage && (
                  <th scope="col">
                    <span className="visually-hidden">Edit</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) =>
                editing === r.id ? (
                  <tr key={r.id}>
                    <td colSpan={8}>
                      <RiskEditor programId={programId} risk={r} onDone={() => setEditing(null)} />
                    </td>
                  </tr>
                ) : (
                  <tr key={r.id}>
                    <td>
                      <strong style={{ fontWeight: 600 }}>{r.title}</strong>
                      <span className="sub">
                        {[r.code !== r.title && r.code, r.lineCode && `Line ${r.lineCode}`, r.owner && (r.ownerLeft ? `${r.owner} (has left the team)` : r.owner)].filter(Boolean).join(' · ')}
                        {r.response ? ` · Response: ${r.response}` : ''}
                      </span>
                    </td>
                    <td>
                      <span className={`chip ${STATUS_CHIP[r.status] ?? ''}`}>{r.status}</span>
                    </td>
                    <td className="r num">{pct(r.probability, 0)}</td>
                    <td className="r num">
                      {m(r.min)} · {m(r.mostLikely)} · {m(r.max)}
                    </td>
                    <td className="r num">{m(r.pert)}</td>
                    <td className="r num" style={{ fontWeight: 600, color: r.status === 'Open' ? undefined : 'var(--faint)' }} title={r.status === 'Open' ? undefined : 'Only open risks count towards exposure'}>
                      {m(r.expected)}
                    </td>
                    <td className="r num">
                      {m(r.drawn)}
                      {r.pending > 0 && <span className="sub">{m(r.pending)} waiting</span>}
                    </td>
                    {canManage && (
                      <td>
                        <button type="button" className="btn small" onClick={() => void edit.guard(() => setEditing(r.id))} aria-label={`Edit ${r.title}`}>
                          Edit
                        </button>
                      </td>
                    )}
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

function F({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`form-field${wide ? ' wide' : ''}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

function RiskEditor({ programId, risk, onDone }: { programId: string; risk?: RiskRow; onDone: () => void }) {
  const { preview } = useProgram();
  const lines = useLines(programId, preview);
  const members = useMembers(programId);
  const me = useMe();
  const refresh = useRefresh();
  const [f, setF] = useState<RiskForm>(() => toForm(risk));
  // One row per person, whatever roles they hold.
  const people = [...new Map((members.data ?? []).map((x) => [x.userId, x.displayName])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  // A new risk starts with whoever adds it as its owner, when they are on the team.
  const [ownerPicked, setOwnerPicked] = useState(false);
  const ownerId = risk || ownerPicked ? f.ownerId : people.some(([id]) => id === me.data?.id) ? (me.data?.id ?? '') : '';
  const set = (p: Partial<RiskForm>) => setF((x) => ({ ...x, ...p }));
  const { dirty } = useUnsavedChanges(f);
  const n = (s: string) => Number(s.replace(/[, ]/g, ''));
  const pertPreview = [f.min, f.mostLikely, f.max].every((v) => v.trim() !== '') ? (n(f.min) + 4 * n(f.mostLikely) + n(f.max)) / 6 : null;
  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: f.title, status: f.status, probability: n(f.probability) / 100, min: n(f.min), mostLikely: n(f.mostLikely), max: n(f.max),
        ownerId: ownerId || null, lineId: f.lineId || null, trigger: f.trigger, response: f.response,
      };
      return risk
        ? api(`/programs/${programId}/risks/${risk.id}`, { method: 'PATCH', body: { ...body, version: risk.version } })
        : api(`/programs/${programId}/risks`, { method: 'POST', body });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  return (
    <form
      className="add-row"
      aria-label={risk ? `Edit ${risk.code}` : 'New risk'}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="form-grid">
        <F label="Title" wide>
          <input value={f.title} onChange={(e) => set({ title: e.target.value })} required maxLength={200} autoFocus={!risk} />
        </F>
        <F label="Status">
          <select value={f.status} onChange={(e) => set({ status: e.target.value as RiskRow['status'] })}>
            <option>Open</option>
            <option>Occurred</option>
            <option>Closed</option>
          </select>
        </F>
        <F label="Probability %">
          <input inputMode="decimal" value={f.probability} onChange={(e) => set({ probability: e.target.value })} required />
        </F>
        <F label="Minimum impact">
          <input inputMode="decimal" value={f.min} onChange={(e) => set({ min: e.target.value })} required />
        </F>
        <F label="Most likely impact">
          <input inputMode="decimal" value={f.mostLikely} onChange={(e) => set({ mostLikely: e.target.value })} required />
        </F>
        <F label="Maximum impact">
          <input inputMode="decimal" value={f.max} onChange={(e) => set({ max: e.target.value })} required />
        </F>
        <F label="Line (optional)">
          <select value={f.lineId} onChange={(e) => set({ lineId: e.target.value })}>
            <option value="">None</option>
            {(lines.data ?? []).map((l) => (
              <option key={l.id} value={l.id}>
                {lineTitle(l)} · {[l.venue, l.workstream, lineCategory(l)].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
        </F>
        <F label="Owner">
          <select
            value={ownerId}
            onChange={(e) => {
              setOwnerPicked(true);
              set({ ownerId: e.target.value });
            }}
          >
            <option value="">Nobody yet</option>
            {risk?.ownerLeft && risk.ownerId && <option value={risk.ownerId}>{risk.owner} (has left the team)</option>}
            {people.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </F>
        <F label="Trigger" wide>
          <input value={f.trigger} onChange={(e) => set({ trigger: e.target.value })} maxLength={1000} />
        </F>
        <F label="Response" wide>
          <input value={f.response} onChange={(e) => set({ response: e.target.value })} maxLength={1000} />
        </F>
      </div>
      <p className="hint">
        {risk ? `${risk.code} is this risk’s code. The app gave it, and it does not change.` : 'The risk gets its code when it is added.'}
        {risk?.ownerLeft && ownerId === risk.ownerId ? ` ${risk.owner} has left the team. Pick someone else when the risk has a new owner.` : ''}
      </p>
      {pertPreview !== null && f.probability.trim() !== '' && (
        <p className="small">
          PERT {number(pertPreview)} · expected {number((n(f.probability) / 100) * pertPreview)}
          {f.status !== 'Open' ? ' (not counted while not Open)' : ''}
        </p>
      )}
      {save.error ? <ErrorBox error={save.error} /> : null}
      <div className="actions">
        <button type="submit" className="btn primary small" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : risk ? 'Save risk' : 'Add risk'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

/** Several risks pasted from a spreadsheet, each checked and shown before anything is added. */
function PasteRisks({ programId, onDone, onCancel }: { programId: string; onDone: (said: string) => void; onCancel: () => void }) {
  const { preview, program } = useProgram();
  const cur = program?.currency ?? 'USD';
  const id = useId();
  const lines = useLines(programId, preview);
  const members = useMembers(programId);
  const refresh = useRefresh();
  const [text, setText] = useState('');
  const { dirty } = useUnsavedChanges(text.trim());
  const people = [...new Map((members.data ?? []).map((x) => [x.userId, x.displayName])).values()];
  const rows = parsePastedRisks(text, { lines: (lines.data ?? []).map((l) => l.code), people });
  const bad = rows.filter((r) => r.problem).length;
  const tooMany = rows.length > RISK_PASTE_MAX;
  const ready = rows.length > 0 && !bad && !tooMany && !!lines.data && !!members.data;
  const create = useMutation({
    mutationFn: () =>
      api<{ added: { id: string; code: string }[] }>(`/programs/${programId}/risks/paste`, {
        method: 'POST',
        body: { risks: rows.map((r) => ({ title: r.title, probability: r.probability, min: r.min, mostLikely: r.mostLikely, max: r.max, lineCode: r.lineCode, owner: r.owner })) },
      }),
    onSuccess: async (res) => {
      await refresh();
      const codes = res.added.map((a) => a.code);
      onDone(codes.length === 1 ? `Added ${codes[0]}.` : `Added ${number(codes.length)} risks, ${codes[0]} to ${codes[codes.length - 1]}.`);
    },
  });
  return (
    <form
      className="add-row"
      aria-label="Paste several risks"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) create.mutate();
      }}
    >
      <div className="form-field wide">
        <label htmlFor={id}>One risk per row: {RISK_PASTE_COLUMNS.join(', ').toLowerCase()}</label>
        <textarea id={id} className="field list-paste" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={RISK_PASTE_COLUMNS.join(', ')} autoFocus />
        <span className="hint">
          Paste from a spreadsheet, or separate with commas (then write amounts without thousands separators). The probability is a percentage from 0 to 100. The line code and the owner can be left off: the owner is a
          name on the program’s team, and an empty one is you. Each risk gets its code when it is added and starts Open.
        </span>
      </div>
      {rows.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table className="data compact">
            <thead>
              <tr>
                <th scope="col">Row</th>
                <th scope="col">Title</th>
                <th scope="col" className="r">
                  Probability
                </th>
                <th scope="col" className="r">
                  Impact min · likely · max
                </th>
                <th scope="col">Line</th>
                <th scope="col">Owner</th>
                <th scope="col">Check</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.line}>
                  <td>{r.line}</td>
                  <td>{r.title}</td>
                  <td className="r num">{pct(r.probability, 0)}</td>
                  <td className="r num">
                    {money(r.min, cur)} · {money(r.mostLikely, cur)} · {money(r.max, cur)}
                  </td>
                  <td className="mono">{r.lineCode}</td>
                  <td>{r.owner || <span className="muted">You</span>}</td>
                  <td>{r.problem ? <span className="chip risk">{r.problem}</span> : <span className="chip good">OK</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {tooMany && <p className="hint risk-text">A paste adds at most {number(RISK_PASTE_MAX)} risks.</p>}
      {create.error ? <ErrorBox error={create.error} /> : null}
      <div className="actions" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={!ready || create.isPending}>
          {create.isPending ? 'Adding…' : rows.length > 1 ? `Add ${number(rows.length)} risks` : 'Add risk'}
        </button>
        <button type="button" className="btn small" onClick={onCancel}>
          Cancel
        </button>
        {bad > 0 && <span className="hint">Fix {bad === 1 ? 'the row' : `the ${number(bad)} rows`} marked above. Nothing is added until every row is right.</span>}
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- drawdowns

function Drawdowns({ draws, risks, programId, cur, canDraw, threshold }: { draws: Drawdown[]; risks: RiskRow[]; programId: string; cur: string; canDraw: boolean; threshold: number }) {
  const [adding, setAdding] = useState(false);
  const pending = draws.filter((d) => d.status === 'Pending');
  const rest = draws.filter((d) => d.status !== 'Pending');
  return (
    <section className="card flush" aria-label="Contingency drawdowns">
      <div className="card-head" style={{ padding: '18px 20px 0' }}>
        <h2>Contingency drawdowns</h2>
        {canDraw && !adding && (
          <button type="button" className="btn primary small" onClick={() => setAdding(true)} disabled={!risks.some((r) => r.status !== 'Closed')}>
            Log drawdown
          </button>
        )}
      </div>
      {adding && (
        <div style={{ padding: '0 20px' }}>
          <DrawdownForm programId={programId} risks={risks} threshold={threshold} cur={cur} onDone={() => setAdding(false)} />
        </div>
      )}
      {draws.length === 0 ? (
        <div className="empty">No contingency drawn yet.</div>
      ) : (
        <div className="table-wrap">
          <table className="data" style={{ minWidth: 860 }}>
            <thead>
              <tr>
                <th scope="col">No.</th>
                <th scope="col">Date</th>
                <th scope="col">Risk</th>
                <th scope="col">Line</th>
                <th scope="col" className="r">
                  Amount
                </th>
                <th scope="col">Status</th>
                <th scope="col">Requested · decided</th>
              </tr>
            </thead>
            <tbody>
              {[...pending, ...rest].map((d) => (
                <DrawRow key={d.id} d={d} programId={programId} cur={cur} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function DrawRow({ d, programId, cur }: { d: Drawdown; programId: string; cur: string }) {
  const refresh = useRefresh();
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: (step: 'approve' | 'reject') => api(`/programs/${programId}/drawdowns/${d.id}/${step}`, { method: 'POST', body: { version: d.version, note } }),
    onSuccess: () => refresh(),
  });
  useUnsavedChanges(note.trim(), { baseline: '', enabled: d.canDecide && !decide.isSuccess });
  return (
    <>
      <tr>
        <td className="mono nowrap">{d.number}</td>
        <td>{date(d.date)}</td>
        <td>
          {d.riskTitle || d.riskCode}
          <span className="sub">{[d.riskCode !== d.riskTitle && d.riskCode, d.note].filter(Boolean).join(' · ')}</span>
        </td>
        <td>{d.lineCode}</td>
        <td className="r num" style={{ fontWeight: 600 }}>
          {money(d.amount, cur)}
        </td>
        <td>
          <span className={`chip ${STATUS_CHIP[d.status] ?? ''}`}>{d.status === 'Pending' ? 'Waiting for approval' : d.status}</span>
        </td>
        <td>
          {d.requestedByName}
          {d.decidedByName && (
            <span className="sub">
              {d.status === 'Approved' && d.decidedByName === d.requestedByName ? 'Within threshold' : `${d.status} by ${d.decidedByName}`}
              {d.decisionNote && d.decisionNote !== 'Within the approval threshold' ? `: ${d.decisionNote}` : ''}
            </span>
          )}
        </td>
      </tr>
      {d.canDecide && (
        <tr className="decide-row">
          <td colSpan={7}>
            <div className="actions">
              <label className="visually-hidden" htmlFor={`note-${d.id}`}>
                Note
              </label>
              <input id={`note-${d.id}`} className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" maxLength={1000} />
              <button type="button" className="btn primary small" disabled={decide.isPending} onClick={() => decide.mutate('approve')}>
                Approve {money(d.amount, cur)}
              </button>
              <button type="button" className="btn small" disabled={decide.isPending} onClick={() => decide.mutate('reject')}>
                Reject
              </button>
            </div>
            {decide.error ? <ErrorBox error={decide.error} /> : null}
          </td>
        </tr>
      )}
    </>
  );
}

function DrawdownForm({ programId, risks, threshold, cur, onDone }: { programId: string; risks: RiskRow[]; threshold: number; cur: string; onDone: () => void }) {
  const { preview } = useProgram();
  const lines = useLines(programId, preview);
  const refresh = useRefresh();
  const usable = risks.filter((r) => r.status !== 'Closed');
  const [riskId, setRiskId] = useState(usable[0]?.id ?? '');
  const risk = usable.find((r) => r.id === riskId);
  const [lineId, setLineId] = useState(risk?.lineId ?? '');
  const [amount, setAmount] = useState('');
  const [when, setWhen] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const { dirty } = useUnsavedChanges({ riskId, lineId, amount, when, note });
  const value = Number(amount.replace(/[, ]/g, ''));
  const save = useMutation({
    mutationFn: () => api<Drawdown>(`/programs/${programId}/drawdowns`, { method: 'POST', body: { riskId, lineId, amount: value, date: when, note } }),
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  return (
    <form
      className="add-row"
      aria-label="Log a drawdown"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="form-grid">
        <F label="Risk" wide>
          <select
            value={riskId}
            onChange={(e) => {
              setRiskId(e.target.value);
              const r = usable.find((x) => x.id === e.target.value);
              if (r?.lineId) setLineId(r.lineId);
            }}
            required
          >
            {usable.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code} · {r.title}
              </option>
            ))}
          </select>
        </F>
        <F label="Line" wide>
          <select value={lineId} onChange={(e) => setLineId(e.target.value)} required>
            <option value="" disabled>
              Choose…
            </option>
            {(lines.data ?? []).map((l) => (
              <option key={l.id} value={l.id}>
                {lineTitle(l)} · {[l.venue, l.workstream, lineCategory(l)].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
        </F>
        <F label="Amount">
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </F>
        <F label="Date">
          <input type="date" value={when} onChange={(e) => setWhen(e.target.value)} required />
        </F>
        <F label="Note" wide>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        </F>
      </div>
      {value > 0 && (
        <p className="small">{value > threshold ? `Above the ${money(threshold, cur)} threshold, so it will wait for approval by someone else.` : 'Within the approval threshold, so it is approved when you log it.'}</p>
      )}
      {save.error ? <ErrorBox error={save.error} /> : null}
      <div className="actions">
        <button type="submit" className="btn primary small" disabled={save.isPending || !(value > 0) || !lineId}>
          {save.isPending ? 'Saving…' : 'Log drawdown'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}
