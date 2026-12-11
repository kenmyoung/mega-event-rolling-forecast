// Assumptions: every versioned assumption, open proposals with their effect,
// and propose / adopt / discard for the roles allowed (ASM-01 to ASM-04).
// Adopters also maintain a key without a new version: its confidence, owner
// and description, and retiring it when nothing uses it any more.
// Ticking proposals recalculates their combined effect before anything is
// adopted; adopting records one change, and nothing is overwritten.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactElement, cloneElement } from 'react';
import { api, type AssumptionEvent, type AssumptionHistory, type AssumptionImpact, type AssumptionRow, type AssumptionVersion, type ImpactFigures, type Member } from '../api';
import { confidenceChoices, eventText, usageText } from '../assumption-maintenance';
import { fromInput, inputSuffix, showChange, showValue, toInput } from '../assumption-values';
import { useProgram } from '../components/Shell';
import { useMe } from '../queries';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Skeletons } from '../components/ui';
import { date, money } from '../format';

type Tab = 'proposed' | 'all' | 'retired';

export function AssumptionsPage() {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['assumptions', programId, 'with-retired'], queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions?include=retired`) });
  const everything = list.data ?? [];
  const rows = useMemo(() => everything.filter((r) => r.active || r.proposed), [everything]);
  const retiredRows = everything.filter((r) => r.retired);
  const proposedKeys = useMemo(() => rows.filter((r) => r.proposed).map((r) => r.key), [rows]);
  const [ticked, setTicked] = useState<Set<string> | null>(null);
  const include = ticked ?? new Set(proposedKeys);
  const [tab, setTab] = useState<Tab | null>(null);
  const shownTab: Tab = tab ?? (proposedKeys.length ? 'proposed' : 'all');
  const [picked, setPicked] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const detail = useDiscardGuard();

  const keysParam = [...include].filter((k) => proposedKeys.includes(k)).sort().join(',');
  const impact = useQuery({
    queryKey: ['assumption-impact', programId, keysParam],
    queryFn: () => api<AssumptionImpact>(`/programs/${programId}/assumptions/impact?keys=${encodeURIComponent(keysParam)}`),
    placeholderData: (prev) => prev,
    enabled: list.isSuccess,
  });

  const pick = (t: Tab) => (t === 'proposed' ? rows.filter((r) => r.proposed) : t === 'retired' ? retiredRows : rows);
  const shown = pick(shownTab);
  const selected = shown.find((r) => r.key === picked) ?? shown[0] ?? rows[0];
  // Switching the assumption on show closes its open forms, so ask first.
  const showing = (nextPicked: string | null, nextTab: Tab) => {
    const nextShown = pick(nextTab);
    const next = nextShown.find((r) => r.key === nextPicked) ?? nextShown[0] ?? rows[0];
    const apply = () => (setPicked(nextPicked), setTab(nextTab));
    if (next?.key === selected?.key) apply();
    else void detail.guard(apply);
  };
  useEffect(() => {
    if (ticked) setTicked(new Set([...ticked].filter((k) => proposedKeys.includes(k))));
    // Keep ticks only for proposals that still exist.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposedKeys.join(',')]);

  const refresh = async () => {
    await Promise.all(['assumptions', 'assumption-events', 'assumption-impact', 'assumption-history', 'cockpit', 'lines', 'line'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  };
  const adopt = useMutation({
    mutationFn: (keys: string[]) => api<{ adopted: number }>(`/programs/${programId}/assumptions/adopt`, { method: 'POST', body: { keys, note: '' } }),
    onSuccess: async (r) => {
      setDone(`${r.adopted} change${r.adopted === 1 ? '' : 's'} adopted into the forecast, recorded as one change with the previous values kept in the history.`);
      setTicked(null);
      await refresh();
    },
  });
  const discard = useMutation({
    mutationFn: ({ keys, note }: { keys: string[]; note: string }) => api<{ discarded: number }>(`/programs/${programId}/assumptions/discard`, { method: 'POST', body: { keys, note } }),
    onSuccess: async (r) => {
      setDone(`${r.discarded} proposal${r.discarded === 1 ? '' : 's'} withdrawn. ${r.discarded === 1 ? 'It stays' : 'They stay'} in the history, marked discarded.`);
      await refresh();
    },
  });

  if (list.error) return <ErrorBox error={list.error} />;
  if (!list.data) return <Skeletons />;

  const toggle = (key: string) => {
    const next = new Set(include);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setTicked(next);
  };
  const tickedKeys = proposedKeys.filter((k) => include.has(k));
  const canAdopt = can('assumptions.adopt');
  const canPropose = can('assumptions.propose');

  return (
    <>
      <header className="page-head">
        <div>
          <span className="eyebrow">Every number traces to a versioned assumption. Nothing is overwritten.</span>
          <h1>Assumptions</h1>
        </div>
        {((canAdopt && tickedKeys.length > 0) || (canPropose && !adding)) && (
          <div className="actions">
            {canPropose && !adding && (
              <button type="button" className="btn" onClick={() => setAdding(true)}>
                New assumption
              </button>
            )}
            {canAdopt && tickedKeys.length > 0 && (
              <button type="button" className="btn primary" disabled={adopt.isPending} onClick={() => adopt.mutate(tickedKeys)}>
                Adopt {tickedKeys.length} ticked change{tickedKeys.length === 1 ? '' : 's'}
              </button>
            )}
          </div>
        )}
      </header>

      {proposedKeys.length > 0 && <ImpactBar impact={impact.data} count={tickedKeys.length} currency={cur} programId={programId} />}
      {done && (
        <div className="notice good" role="status">
          <strong>Done.</strong>
          <span>{done}</span>
          <button type="button" onClick={() => setDone(null)}>
            Dismiss
          </button>
        </div>
      )}
      {adopt.error || discard.error ? <ErrorBox error={adopt.error ?? discard.error} /> : null}
      {adding && (
        <NewAssumption
          programId={programId}
          currency={cur}
          existing={rows.map((r) => r.key)}
          retired={retiredRows.map((r) => r.key)}
          units={rows.map((r) => (r.active ?? r.proposed)?.unit ?? '')}
          canAdopt={canAdopt}
          onCancel={() => setAdding(false)}
          onCreated={async (key, status) => {
            setAdding(false);
            setDone(
              status === 'Active'
                ? `${key} added and active. It changes the forecast once a line, catalog item or team position uses it.`
                : `${key} proposed. It waits for adoption by someone who may adopt assumptions.`,
            );
            setTab(status === 'Active' ? 'all' : 'proposed');
            setPicked(key);
            setTicked(null);
            await refresh();
          }}
        />
      )}

      <section className="grid-3" style={{ gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' }}>
        <div className="stack" style={{ gridColumn: 'span 2', gap: 8 }}>
          <div role="tablist" aria-label="Filter" className="tabs">
            <button role="tab" aria-selected={shownTab === 'proposed'} onClick={() => showing(picked, 'proposed')}>
              Proposed ({proposedKeys.length})
            </button>
            <button role="tab" aria-selected={shownTab === 'all'} onClick={() => showing(picked, 'all')}>
              All ({rows.length})
            </button>
            {(retiredRows.length > 0 || shownTab === 'retired') && (
              <button role="tab" aria-selected={shownTab === 'retired'} onClick={() => showing(picked, 'retired')}>
                Retired ({retiredRows.length})
              </button>
            )}
          </div>
          {shown.length === 0 && (
            <div className="card empty">
              {rows.length === 0
                ? canPropose
                  ? 'This program has no assumptions yet. Use “New assumption” to add the first one.'
                  : 'This program has no assumptions yet.'
                : shownTab === 'retired'
                  ? 'Nothing is retired.'
                  : 'No open proposals. Pick “All” to see every assumption, or propose a change from one.'}
            </div>
          )}
          {shown.map((r) => {
            const v = (r.proposed ?? r.active ?? r.retired)!;
            const on = selected?.key === r.key;
            return (
              <div key={r.key} className={`item${on ? ' on' : ''}${r.proposed ? ' proposed' : ''}`}>
                {r.proposed && (
                  <input type="checkbox" checked={include.has(r.key)} onChange={() => toggle(r.key)} aria-label={`Include ${r.key} in the preview`} />
                )}
                <button type="button" onClick={() => showing(r.key, shownTab)} aria-pressed={on}>
                  <span className="item-top">
                    <strong>{v.description || r.key}</strong>
                    <span className={`chip ${r.proposed ? 'risk' : r.retired ? '' : 'good'}`}>{r.proposed ? 'Proposed' : r.retired ? 'Retired' : 'Active'}</span>
                  </span>
                  <span className="num" style={{ fontSize: 13, color: 'var(--ink-3)' }}>
                    {r.proposed && r.active ? `${showValue(r.active.value, v.unit)} → ${showValue(r.proposed.value, v.unit)}` : showValue(v.value, v.unit)}
                  </span>
                  <span className="small">
                    {r.key}
                    {v.owner ? ` · ${v.owner}` : ''}
                    {v.confidence ? ` · ${v.confidence} confidence` : ''}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
        {selected && (
          <UnsavedScope scope={detail.scope}>
          <Detail
            key={selected.key}
            row={selected}
            impact={impact.data}
            currency={cur}
            programId={programId}
            canPropose={can('assumptions.propose')}
            canAdopt={canAdopt}
            onAdopt={() => adopt.mutate([selected.key])}
            onDiscard={(note) => discard.mutate({ keys: [selected.key], note })}
            busy={adopt.isPending || discard.isPending}
            onProposed={async () => {
              setDone(`Proposal recorded for ${selected.key}. It changes nothing until it is adopted.`);
              setTab('proposed');
              setTicked(null);
              await refresh();
            }}
            onMaintained={async (message, nextTab) => {
              setDone(message);
              if (nextTab) setTab(nextTab);
              setPicked(selected.key);
              await refresh();
            }}
          />
          </UnsavedScope>
        )}
      </section>
    </>
  );
}

function ImpactBar({ impact, count, currency, programId }: { impact?: AssumptionImpact; count: number; currency: string; programId: string }) {
  const d = impact?.delta;
  const m = (v: number | undefined) => (v === undefined ? '…' : money(v, currency, { sign: true }));
  return (
    <section aria-label="Preview impact" className="card impact">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 180 }}>
        <span className="hint">
          If you adopt the {count} ticked change{count === 1 ? '' : 's'}
        </span>
        <span className="small">Recalculated across every line</span>
      </div>
      <Figure label="Revenue EAC" value={m(d?.revenueEac)} />
      <Figure label="Gross profit" value={m(d?.grossProfit)} />
      <Figure label="Downside GP" value={m(d?.downsideGrossProfit)} />
      <Link className="btn preview-link" to="/p/$programId/cockpit" params={{ programId }} search={{ preview: true }}>
        See the full forecast in preview
      </Link>
    </section>
  );
}

const Figure = ({ label, value }: { label: string; value: string }) => (
  <div style={{ display: 'flex', flexDirection: 'column' }}>
    <span className="small">{label}</span>
    <span className="num" style={{ fontSize: 20, fontWeight: 700 }}>
      {value}
    </span>
  </div>
);

function Detail({
  row,
  impact,
  currency,
  programId,
  canPropose,
  canAdopt,
  onAdopt,
  onDiscard,
  onProposed,
  onMaintained,
  busy,
}: {
  row: AssumptionRow;
  impact?: AssumptionImpact;
  currency: string;
  programId: string;
  canPropose: boolean;
  canAdopt: boolean;
  onAdopt: () => void;
  onDiscard: (note: string) => void;
  onProposed: () => Promise<void>;
  onMaintained: (message: string, tab?: Tab) => Promise<void>;
  busy: boolean;
}) {
  const v = (row.proposed ?? row.active ?? row.retired)!;
  const unit = v.unit;
  const keyPath = `/programs/${programId}/assumptions/${encodeURIComponent(row.key)}`;
  const history = useQuery({ queryKey: ['assumption-history', programId, row.key], queryFn: () => api<AssumptionHistory[]>(`${keyPath}/history`) });
  const events = useQuery({ queryKey: ['assumption-events', programId, row.key], queryFn: () => api<AssumptionEvent[]>(`${keyPath}/events`) });
  const effect: ImpactFigures | undefined = impact?.perKey[row.key];
  const used = impact?.usedBy[row.key];
  const usedText = row.retired ? 'Nothing. Retired assumptions are left out of the forecast.' : used ? usageText(used) || 'Nothing in the forecast uses it yet.' : '…';
  const m = (x: number | undefined) => (x === undefined ? '–' : money(x, currency, { sign: true }));
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  useUnsavedChanges(rejecting && !!reason.trim(), { baseline: false });

  return (
    <article className="card" style={{ gridColumn: 'span 3', padding: '20px 22px', gap: 16 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span className="small">
          {row.key} · {v.driverType || 'Assumption'}
          {v.confidence ? ` · confidence ${v.confidence}` : ''}
        </span>
        <h2 style={{ fontSize: 20 }}>{v.description || row.key}</h2>
      </div>
      <div className="compare">
        {row.retired ? (
          <div>
            <span className="small">Retired · v{row.retired.versionNo}</span>
            <span className="big num">{showValue(row.retired.value, unit)}</span>
            <span className="small">
              Since {date(row.retired.updatedAt)}
              {row.retired.updatedByName ? ` · by ${row.retired.updatedByName}` : ''}
            </span>
          </div>
        ) : (
          <div>
            <span className="small">Active{row.active ? ` · v${row.active.versionNo}` : ''}</span>
            <span className="big num">{row.active ? showValue(row.active.value, unit) : '–'}</span>
            <span className="small">{row.active ? `Since ${date(row.active.updatedAt)}` : 'No active version'}</span>
          </div>
        )}
        {row.retired ? (
          <Reactivate keyPath={keyPath} canAdopt={canAdopt} onDone={() => onMaintained(`${row.key} is active again with its last value. Lines and positions can use it.`, 'all')} />
        ) : row.proposed ? (
          <div className="proposed">
            <span className="small" style={{ color: 'var(--amber-ink)' }}>
              Proposed · v{row.proposed.versionNo}
            </span>
            <span className="big num">{showValue(row.proposed.value, unit)}</span>
            <span className="small">
              {[row.active ? showChange(row.active.value, row.proposed.value, unit) : '', row.proposed.updatedByName ? `by ${row.proposed.updatedByName}` : '', date(row.proposed.updatedAt)]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        ) : (
          <ProposeBox key={row.active?.versionNo} row={row} programId={programId} canPropose={canPropose} onProposed={onProposed} />
        )}
      </div>
      {row.proposed && (
        <div className="grid-3" style={{ gap: 12 }}>
          <Tile label="Revenue impact" value={m(effect?.revenueEac)} />
          <Tile label="GP impact" value={m(effect?.grossProfit)} />
          <Tile label="Downside GP impact" value={m(effect?.downsideGrossProfit)} />
        </div>
      )}
      <div style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--ink-2)' }}>
        <strong style={{ fontWeight: 600 }}>Used by</strong> {usedText}
      </div>
      <DetailsBox key={`${v.id}-${v.updatedAt}`} version={v} programId={programId} keyPath={keyPath} canEdit={canAdopt && !row.retired} onSaved={() => onMaintained(`Details of ${row.key} saved. Its value and version are unchanged.`)} />
      {row.proposed && canAdopt && (
        <div className="decide">
          {!rejecting ? (
            <>
              <button type="button" className="btn dark" disabled={busy} onClick={onAdopt}>
                Adopt {showValue(row.proposed.value, unit)}
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => setRejecting(true)}>
                Reject
              </button>
              <span className="small">{row.active ? `Adopting supersedes v${row.active.versionNo}; the old value stays in the history.` : 'Adopting makes this new assumption active.'}</span>
            </>
          ) : (
            <>
              <label className="visually-hidden" htmlFor="reject-reason">
                Reason
              </label>
              <input id="reject-reason" className="field" placeholder="Why is this rejected?" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
              <button type="button" className="btn dark" disabled={busy || !reason.trim()} onClick={() => onDiscard(reason.trim())}>
                Reject proposal
              </button>
              <button type="button" className="btn" onClick={() => setRejecting(false)}>
                Cancel
              </button>
            </>
          )}
        </div>
      )}
      {row.proposed && !canAdopt && <p className="small">Waiting for adoption by the Program Director, Finance lead or Steering Committee.</p>}
      {row.active && canAdopt && (
        <Retire
          keyPath={keyPath}
          blockedBy={row.proposed ? 'it has an open proposal. Adopt or reject the proposal first.' : used && usageText(used) ? `it is still used by ${usageText(used)}. Point them at another assumption first.` : null}
          onDone={() => onMaintained(`${row.key} retired. The forecast no longer uses it, and you can reactivate it from the Retired list.`, 'retired')}
        />
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
        <h3 style={{ margin: '0 0 4px', fontSize: 13, fontWeight: 600 }}>Version history</h3>
        {timeline(history.data ?? [], events.data ?? []).map((t) =>
          t.kind === 'version' ? (
            <div key={t.h.id} className="history">
              <span style={{ fontWeight: 600 }}>v{t.h.versionNo}</span>
              <span style={{ color: 'var(--ink-3)' }}>
                {showValue(t.h.value, t.h.unit)} · {t.h.discarded ? `Discarded${t.h.discardReason ? `: ${t.h.discardReason}` : ''}` : t.h.status}
              </span>
              <span className="small">{date(t.h.createdAt)}</span>
            </div>
          ) : (
            <div key={`e${t.e.id}`} className="history">
              <span style={{ color: 'var(--ink-3)' }}>{t.e.versionNo ? `v${t.e.versionNo}` : ''}</span>
              <span style={{ color: 'var(--ink-3)' }}>
                {eventText(t.e)}
                {t.e.note ? `: ${t.e.note}` : ''}
                {t.e.by ? ` · by ${t.e.by}` : ''}
              </span>
              <span className="small">{date(t.e.at)}</span>
            </div>
          ),
        )}
      </div>
    </article>
  );
}

const Tile = ({ label, value }: { label: string; value: string }) => (
  <div style={{ background: 'var(--bg)', borderRadius: 8, padding: '10px 12px' }}>
    <span className="small" style={{ display: 'block' }}>
      {label}
    </span>
    <strong className="num" style={{ fontSize: 16 }}>
      {value}
    </strong>
  </div>
);

/** Versions and the changes made without a new version, newest first. */
function timeline(history: AssumptionHistory[], events: AssumptionEvent[]) {
  const items = [
    ...history.map((h) => ({ kind: 'version' as const, at: h.createdAt, h })),
    ...events.map((e) => ({ kind: 'event' as const, at: e.at, e })),
  ];
  return items.sort((a, b) => b.at.localeCompare(a.at));
}

/** The people who can own an assumption: program members and whoever is signed in, plus the current owner. */
function usePeople(programId: string, current = '') {
  const me = useMe();
  const members = useQuery({ queryKey: ['members', programId], queryFn: () => api<Member[]>(`/programs/${programId}/members`) });
  const names = [...(members.data ?? []).map((m) => m.displayName), ...(me.data ? [me.data.displayName] : []), ...(current ? [current] : [])];
  return { me: me.data, people: [...new Set(names)].sort((a, b) => a.localeCompare(b)) };
}

/** Confidence, owner and description, read-only or edited in place by someone who may adopt. */
function DetailsBox({ version, programId, keyPath, canEdit, onSaved }: { version: AssumptionVersion; programId: string; keyPath: string; canEdit: boolean; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ confidence: version.confidence, owner: version.owner, description: version.description, note: '' });
  const { people } = usePeople(programId, version.owner);
  const save = useMutation({
    mutationFn: () => api(keyPath, { method: 'PATCH', body: { confidence: f.confidence, owner: f.owner, description: f.description, note: f.note } }),
    onSuccess: async () => {
      setEditing(false);
      await onSaved();
    },
  });
  const changed = f.confidence !== version.confidence || f.owner !== version.owner || f.description !== version.description;
  useUnsavedChanges(editing && (changed || !!f.note.trim()), { baseline: false });
  if (!editing) {
    return (
      <div className="details-box">
        <div className="kv">
          <span className="small">Confidence</span>
          <strong>{version.confidence || 'Not set'}</strong>
        </div>
        <div className="kv">
          <span className="small">Owner</span>
          <strong>{version.owner || 'Not set'}</strong>
        </div>
        {canEdit && (
          <button type="button" className="btn small" onClick={() => setEditing(true)}>
            Edit details
          </button>
        )}
      </div>
    );
  }
  return (
    <form
      className="details-box editing"
      aria-label="Edit details"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) save.mutate();
      }}
    >
      <div className="form-grid" style={{ flex: '1 1 100%' }}>
        <Field label="Confidence">
          <select value={f.confidence} onChange={(e) => setF({ ...f, confidence: e.target.value })} autoFocus>
            <option value="">Not set</option>
            {confidenceChoices(version.confidence).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Owner">
          <select value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}>
            <option value="">Not set</option>
            {people.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Description" wide>
          <input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={500} />
        </Field>
        <Field label="Why? (optional, shown in the history)" wide>
          <input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={1000} />
        </Field>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="submit" className="btn primary small" disabled={!changed || save.isPending}>
          Save details
        </button>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            setF({ confidence: version.confidence, owner: version.owner, description: version.description, note: '' });
            setEditing(false);
          }}
        >
          Cancel
        </button>
        <span className="small">These labels change no figure, so they apply at once without a proposal.</span>
      </div>
      {save.error ? <ErrorBox error={save.error} /> : null}
    </form>
  );
}

/** Retire an active assumption, with a reason. Shown disabled, with why, while something still uses it. */
function Retire({ keyPath, blockedBy, onDone }: { keyPath: string; blockedBy: string | null; onDone: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const retire = useMutation({ mutationFn: () => api(`${keyPath}/retire`, { method: 'POST', body: { note: reason.trim() } }), onSuccess: onDone });
  useUnsavedChanges(open && !!reason.trim() && !retire.isSuccess, { baseline: false });
  return (
    <div className="decide">
      {!open ? (
        <>
          <button type="button" className="btn" disabled={!!blockedBy} onClick={() => setOpen(true)}>
            Retire assumption
          </button>
          <span className="small">{blockedBy ? `Can't retire yet: ${blockedBy}` : 'Retiring takes it out of the forecast. It stays in the history and can be reactivated.'}</span>
        </>
      ) : (
        <>
          <label className="visually-hidden" htmlFor="retire-reason">
            Reason
          </label>
          <input id="retire-reason" className="field" placeholder="Why is it no longer needed?" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          <button type="button" className="btn danger" disabled={!reason.trim() || retire.isPending} onClick={() => retire.mutate()}>
            Retire
          </button>
          <button type="button" className="btn" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </>
      )}
      {retire.error ? <ErrorBox error={retire.error} /> : null}
    </div>
  );
}

/** Bring a retired assumption back with its last value. */
function Reactivate({ keyPath, canAdopt, onDone }: { keyPath: string; canAdopt: boolean; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const go = useMutation({ mutationFn: () => api(`${keyPath}/reactivate`, { method: 'POST', body: { note: reason.trim() } }), onSuccess: onDone });
  useUnsavedChanges(canAdopt && !!reason.trim() && !go.isSuccess, { baseline: false });
  if (!canAdopt) {
    return (
      <div className="proposed muted-box">
        <span className="small">Retired. The Program Director, Finance lead or Steering Committee can reactivate it.</span>
      </div>
    );
  }
  return (
    <form
      className="proposed muted-box"
      style={{ justifyContent: 'flex-start' }}
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim()) go.mutate();
      }}
    >
      <label className="small" htmlFor="reactivate-reason">
        Reactivate with its last value
      </label>
      <input id="reactivate-reason" className="field" placeholder="Why is it needed again?" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button type="submit" className="btn small" style={{ alignSelf: 'flex-start' }} disabled={!reason.trim() || go.isPending}>
        Reactivate
      </button>
      {go.error ? <ErrorBox error={go.error} /> : null}
    </form>
  );
}

function ProposeBox({ row, programId, canPropose, onProposed }: { row: AssumptionRow; programId: string; canPropose: boolean; onProposed: () => Promise<void> }) {
  const unit = row.active?.unit ?? '';
  const [text, setText] = useState(row.active ? toInput(row.active.value, unit) : '');
  const [note, setNote] = useState('');
  const value = fromInput(text, unit);
  const { dirty } = useUnsavedChanges({ text, note }, { enabled: canPropose && !!row.active });
  const propose = useMutation({
    mutationFn: () => api(`/programs/${programId}/assumptions/proposals`, { method: 'POST', body: { note, items: [{ key: row.key, value }] } }),
    onSuccess: onProposed,
  });
  if (!canPropose || !row.active) {
    return (
      <div className="proposed muted-box">
        <span className="small">No open proposal</span>
      </div>
    );
  }
  const unchanged = value !== null && Math.abs(value - row.active.value) < 1e-12;
  return (
    <form
      className="proposed"
      onSubmit={(e) => {
        e.preventDefault();
        if (value !== null && !unchanged) propose.mutate();
      }}
    >
      <label className="small" htmlFor="propose-value" style={{ color: 'var(--amber-ink)' }}>
        Propose a new value
      </label>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input id="propose-value" className="field big-field num" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} aria-invalid={value === null} />
        <span className="small">{inputSuffix(unit)}</span>
      </span>
      <input className="field" placeholder="Why? (shown in the history)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Reason for the proposal" />
      <button type="submit" className="btn small" style={{ alignSelf: 'flex-start' }} disabled={value === null || unchanged || propose.isPending}>
        Propose
      </button>
      <UnsavedNote dirty={dirty} />
      {propose.error ? <ErrorBox error={propose.error} /> : null}
    </form>
  );
}

function Field({ label, hint, wide, children }: { label: string; hint?: string; wide?: boolean; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return (
    <div className={`form-field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

/** Add a brand-new assumption key. Adopters create it Active; proposers create a proposal. */
function NewAssumption({
  programId,
  currency,
  existing,
  retired,
  units,
  canAdopt,
  onCancel,
  onCreated,
}: {
  programId: string;
  currency: string;
  existing: string[];
  retired: string[];
  units: string[];
  canAdopt: boolean;
  onCancel: () => void;
  onCreated: (key: string, status: string) => Promise<void>;
}) {
  const { me, people } = usePeople(programId);
  const [f, setF] = useState({ key: '', description: '', unit: '%', value: '', confidence: '', owner: null as string | null });
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const { dirty } = useUnsavedChanges(f);
  const key = f.key.trim();
  const isRetired = retired.includes(key);
  const taken = existing.includes(key) || isRetired;
  const value = fromInput(f.value, f.unit);
  // Owner defaults to whoever is entering the assumption.
  const owner = f.owner ?? me?.displayName ?? '';
  const unitOptions = unitChoices(currency, units);
  const create = useMutation({
    mutationFn: () =>
      api<{ status: string }>(`/programs/${programId}/assumptions`, {
        method: 'POST',
        body: { key, value, description: f.description, unit: f.unit, confidence: f.confidence, owner },
      }),
    onSuccess: (r) => onCreated(key, r.status),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (key && !taken && value !== null) create.mutate();
  };
  return (
    <form className="card" onSubmit={submit} aria-label="New assumption" style={{ gap: 14 }}>
      <div className="card-head">
        <h2>New assumption</h2>
      </div>
      <div className="form-grid">
        <Field label="Key" hint={isRetired ? 'Retired. Reactivate it from the Retired list instead.' : taken ? 'Already exists. Propose a new value from it instead.' : 'Short and unique, used to refer to it'}>
          <input value={f.key} onChange={(e) => set({ key: e.target.value })} required maxLength={64} autoFocus aria-invalid={taken} />
        </Field>
        <Field label="Description" wide>
          <input value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={500} />
        </Field>
        <Field label="Unit">
          <select value={f.unit} onChange={(e) => set({ unit: e.target.value })}>
            {unitOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`Value${inputSuffix(f.unit) ? ` (${inputSuffix(f.unit)})` : ''}`} hint={f.unit === '%' ? 'Type 25 for 25%' : undefined}>
          <input className="num" inputMode="decimal" value={f.value} onChange={(e) => set({ value: e.target.value })} required aria-invalid={f.value !== '' && value === null} />
        </Field>
        <Field label="Confidence">
          <select value={f.confidence} onChange={(e) => set({ confidence: e.target.value })}>
            <option value="">Not set</option>
            {confidenceChoices('').map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Owner">
          <select value={owner} onChange={(e) => set({ owner: e.target.value })}>
            {!owner && <option value="">Choose a person</option>}
            {people.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="submit" className="btn primary" disabled={!key || taken || value === null || create.isPending}>
          {canAdopt ? 'Add assumption' : 'Propose assumption'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
        <span className="small">{canAdopt ? 'It is active as soon as you add it.' : 'It waits for adoption before the forecast uses it.'}</span>
      </div>
      {create.error ? <ErrorBox error={create.error} /> : null}
    </form>
  );
}

/** Percentage, the program's currency and a plain number, plus any other unit the program's assumptions already use. */
function unitChoices(currency: string, used: string[]): { value: string; label: string }[] {
  const base = [
    { value: '%', label: '% (percentage)' },
    { value: currency, label: `${currency} (money)` },
    { value: '', label: 'Number (no unit)' },
  ];
  const extra = [...new Set(used.map((u) => u.trim()))].filter((u) => !base.some((b) => b.value === u)).sort((a, b) => a.localeCompare(b));
  return [...base, ...extra.map((u) => ({ value: u, label: u }))];
}
