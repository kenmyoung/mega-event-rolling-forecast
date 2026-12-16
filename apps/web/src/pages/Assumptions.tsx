// Assumptions: every versioned assumption, open proposals with their effect,
// and propose / adopt / discard for the roles allowed (ASM-01 to ASM-04).
// The app gives each assumption its key. Its purpose says which fields can
// pick it and how its value reads. Adopters also maintain an assumption
// without a new version: its description and owner, its purpose while nothing
// uses it, and retiring it when it is no longer needed.
// Ticking proposals recalculates their combined effect before anything is
// adopted; adopting records one change, and nothing is overwritten.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactElement, cloneElement } from 'react';
import {
  ASSUMPTION_PASTE_MAX, ASSUMPTION_PURPOSES, assumptionUseTotal, describeAssumptionUse, parsePastedAssumptions, PURPOSE_HINTS, PURPOSE_VALUE_TYPE, VALUE_TYPES, valueProblem, valueTypeFor,
  type AssumptionPurpose, type ValueType,
} from '@rolling-forecast/domain';
import { api, type AssumptionEvent, type AssumptionHistory, type AssumptionImpact, type AssumptionRow, type ImpactFigures } from '../api';
import { eventText } from '../assumption-maintenance';
import { fromInput, inputSuffix, showChange, showValue, toInput } from '../assumption-values';
import { useProgram } from '../components/Shell';
import { useMe, useMembers, useReference } from '../queries';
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
  const [adding, setAdding] = useState<'one' | 'several' | null>(null);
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
              <>
                <button type="button" className="btn" onClick={() => setAdding('several')}>
                  Paste several
                </button>
                <button type="button" className="btn" onClick={() => setAdding('one')}>
                  New assumption
                </button>
              </>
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
      {adding === 'one' && (
        <NewAssumption
          programId={programId}
          currency={cur}
          canAdopt={canAdopt}
          onCancel={() => setAdding(null)}
          onCreated={async (key, status) => {
            setAdding(null);
            setDone(
              status === 'Active'
                ? `${key} added and active. It changes the forecast once a field that takes its purpose picks it.`
                : `${key} proposed. It waits for adoption by someone who may adopt assumptions.`,
            );
            setTab(status === 'Active' ? 'all' : 'proposed');
            setPicked(key);
            setTicked(null);
            await refresh();
          }}
        />
      )}
      {adding === 'several' && (
        <PasteAssumptions
          programId={programId}
          currency={cur}
          canAdopt={canAdopt}
          onCancel={() => setAdding(null)}
          onCreated={async (keys, status) => {
            setAdding(null);
            const range = keys.length === 1 ? keys[0] : `${keys[0]} to ${keys.at(-1)}`;
            setDone(`${keys.length} assumption${keys.length === 1 ? '' : 's'} added (${range}), ${status === 'Active' ? 'active now' : 'waiting for adoption'}. You own ${keys.length === 1 ? 'it' : 'them'}; change the owner from an assumption's details.`);
            setTab(status === 'Active' ? 'all' : 'proposed');
            setPicked(keys[0] ?? null);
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
                    <strong>{r.description || r.key}</strong>
                    <span className={`chip ${r.proposed ? 'risk' : r.retired ? '' : 'good'}`}>{r.proposed ? 'Proposed' : r.retired ? 'Retired' : 'Active'}</span>
                  </span>
                  <span className="num" style={{ fontSize: 13, color: 'var(--ink-3)' }}>
                    {r.proposed && r.active ? `${showValue(r.active.value, r.unit)} → ${showValue(r.proposed.value, r.unit)}` : showValue(v.value, r.unit)}
                    {r.per ? ` per ${r.per.name}` : ''}
                  </span>
                  <span className="small">
                    {r.key} · {r.purpose}
                    {r.owner ? ` · ${r.owner.name}` : ''}
                  </span>
                  {!r.retired && checks(r).length > 0 && <span className="small risk-text">Needs a look: {checks(r).join('; ')}</span>}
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
  const unit = row.unit;
  const keyPath = `/programs/${programId}/assumptions/${encodeURIComponent(row.key)}`;
  const history = useQuery({ queryKey: ['assumption-history', programId, row.key], queryFn: () => api<AssumptionHistory[]>(`${keyPath}/history`) });
  const events = useQuery({ queryKey: ['assumption-events', programId, row.key], queryFn: () => api<AssumptionEvent[]>(`${keyPath}/events`) });
  const effect: ImpactFigures | undefined = impact?.perKey[row.key];
  const usedBy = describeAssumptionUse(row.uses);
  const usedText = row.retired ? 'Nothing. Retired assumptions are left out of the forecast.' : usedBy || 'Nothing in the forecast uses it yet.';
  const flags = row.retired ? [] : checks(row);
  const m = (x: number | undefined) => (x === undefined ? '–' : money(x, currency, { sign: true }));
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  useUnsavedChanges(rejecting && !!reason.trim(), { baseline: false });

  return (
    <article className="card" style={{ gridColumn: 'span 3', padding: '20px 22px', gap: 16 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span className="small">
          {row.key} · {row.purpose}
          {row.per ? ` · per ${row.per.name}` : ''}
        </span>
        <h2 style={{ fontSize: 20 }}>{row.description || row.key}</h2>
      </div>
      {flags.length > 0 && (
        <div className="notice" role="note">
          <strong style={{ whiteSpace: 'nowrap' }}>Needs a look.</strong>
          <span>
            {row.misused ? `It is used by ${row.misused}, which its purpose (${row.purpose}) does not cover. Point ${row.misused.startsWith('1 ') ? 'that record' : 'those records'} at an assumption with the right purpose. ` : ''}
            {!row.owner ? 'It has no owner. Pick one under Edit details.' : !row.owner.onTeam ? `${row.owner.name} is no longer on the program team. Pick a new owner under Edit details.` : ''}
          </span>
        </div>
      )}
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
          <Reactivate keyPath={keyPath} canAdopt={canAdopt} onDone={() => onMaintained(`${row.key} is active again with its last value. Fields that take its purpose can pick it.`, 'all')} />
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
      <DetailsBox
        key={`${row.description}|${row.purpose}|${row.valueType}|${row.per?.id ?? ''}|${row.owner?.id ?? ''}`}
        row={row}
        programId={programId}
        currency={currency}
        keyPath={keyPath}
        canEdit={canAdopt && !row.retired}
        onSaved={() => onMaintained(`Details of ${row.key} saved. Its value and version are unchanged.`)}
      />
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
      {row.proposed && !canAdopt && <p className="small">Waiting for adoption by someone who may adopt assumptions.</p>}
      {row.active && canAdopt && (
        <Retire
          keyPath={keyPath}
          blockedBy={row.proposed ? 'it has an open proposal. Adopt or reject the proposal first.' : usedBy ? `it is still used by ${usedBy}. Point them at another assumption first.` : null}
          onDone={() => onMaintained(`${row.key} retired. The forecast no longer uses it, and you can restore it from the Retired list.`, 'retired')}
        />
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
        <h3 style={{ margin: '0 0 4px', fontSize: 13, fontWeight: 600 }}>Version history</h3>
        {timeline(history.data ?? [], events.data ?? []).map((t) =>
          t.kind === 'version' ? (
            <div key={t.h.id} className="history">
              <span style={{ fontWeight: 600 }}>v{t.h.versionNo}</span>
              <span style={{ color: 'var(--ink-3)' }}>
                {showValue(t.h.value, unit)} · {t.h.discarded ? `Discarded${t.h.discardReason ? `: ${t.h.discardReason}` : ''}` : t.h.status}
                {t.h.note ? ` · ${t.h.note}` : ''}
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

/** What needs a look on an assumption: a use its purpose does not cover, or no owner on the team. Only older data has any. */
function checks(r: AssumptionRow): string[] {
  return [r.misused ? 'used outside its purpose' : '', !r.owner ? 'no owner' : !r.owner.onTeam ? 'owner left the team' : ''].filter(Boolean);
}

/** The people who can own an assumption: the program team, plus whoever is signed in and the current owner. */
function usePeople(programId: string, current?: { id: string; name: string } | null) {
  const me = useMe();
  const members = useMembers(programId);
  const byId = new Map<string, string>();
  for (const m of members.data ?? []) byId.set(m.userId, m.displayName);
  if (current && !byId.has(current.id)) byId.set(current.id, `${current.name} (not on the team)`);
  const people = [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  return { me: me.data, people, onTeam: (id: string) => (members.data ?? []).some((m) => m.userId === id) };
}

/** The Units list, for what a money or number value is per. A retired unit stays only where it is already picked. */
function useUnits(programId: string, currentId?: string) {
  const reference = useReference(programId);
  return (reference.data ?? []).filter((r) => r.list === 'unit' && (!r.retired || r.id === currentId));
}

const readsAs = (type: ValueType, currency: string) => (type === 'Percentage' ? 'Percentage' : type === 'Money' ? `Money (${currency})` : 'Number');

/** Purpose, how the value reads, owner and description: read-only, or edited in place by someone who may adopt. */
function DetailsBox({ row, programId, currency, keyPath, canEdit, onSaved }: { row: AssumptionRow; programId: string; currency: string; keyPath: string; canEdit: boolean; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const start = { description: row.description, ownerId: row.owner?.id ?? '', purpose: row.purpose, valueType: row.valueType, perUnitId: row.per?.id ?? '', note: '' };
  const [f, setF] = useState(start);
  const { people } = usePeople(programId, row.owner);
  const units = useUnits(programId, row.per?.id);
  const used = assumptionUseTotal(row.uses) > 0;
  const valueType = valueTypeFor(f.purpose, f.valueType) ?? f.valueType;
  const live = [row.active, row.proposed].filter((x) => !!x);
  const purposeProblem = f.purpose !== row.purpose ? live.map((x) => valueProblem(f.purpose, x.value)).find(Boolean) : null;
  const save = useMutation({
    mutationFn: () =>
      api(keyPath, {
        method: 'PATCH',
        body: {
          ...(f.description.trim() !== row.description ? { description: f.description.trim() } : {}),
          ...(f.ownerId && f.ownerId !== (row.owner?.id ?? '') ? { ownerId: f.ownerId } : {}),
          ...(f.purpose !== row.purpose ? { purpose: f.purpose } : {}),
          ...(valueType !== row.valueType ? { valueType } : {}),
          ...(valueType !== 'Percentage' && f.perUnitId !== (row.per?.id ?? '') ? { perUnitId: f.perUnitId || null } : {}),
          note: f.note,
        },
      }),
    onSuccess: async () => {
      setEditing(false);
      await onSaved();
    },
  });
  const changed = f.description.trim() !== row.description || f.ownerId !== start.ownerId || f.purpose !== row.purpose || valueType !== row.valueType || (valueType !== 'Percentage' && f.perUnitId !== start.perUnitId);
  useUnsavedChanges(editing && (changed || !!f.note.trim()), { baseline: false });
  if (!editing) {
    return (
      <div className="details-box">
        <div className="kv">
          <span className="small">Purpose</span>
          <strong>{row.purpose}</strong>
        </div>
        <div className="kv">
          <span className="small">Value reads as</span>
          <strong>
            {readsAs(row.valueType, currency)}
            {row.per ? ` per ${row.per.name}` : ''}
          </strong>
        </div>
        <div className="kv">
          <span className="small">Owner</span>
          <strong>{row.owner ? `${row.owner.name}${row.owner.onTeam ? '' : ' (no longer on the team)'}` : 'Not set'}</strong>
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
        if (changed && f.description.trim() && !purposeProblem) save.mutate();
      }}
    >
      <div className="form-grid" style={{ flex: '1 1 100%' }}>
        <Field label="Description" wide>
          <input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={500} required autoFocus />
        </Field>
        <Field label="Owner">
          <select value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}>
            {!f.ownerId && <option value="">Choose a person</option>}
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Purpose" hint={used ? `Fixed while it is used by ${describeAssumptionUse(row.uses)}` : (purposeProblem ?? PURPOSE_HINTS[f.purpose])}>
          <select value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value as AssumptionPurpose })} disabled={used} aria-invalid={!!purposeProblem}>
            {ASSUMPTION_PURPOSES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </Field>
        <Field label="Value reads as" hint={PURPOSE_VALUE_TYPE[f.purpose] ? 'Set by the purpose' : undefined}>
          <select value={valueType} onChange={(e) => setF({ ...f, valueType: e.target.value as ValueType })} disabled={used || !!PURPOSE_VALUE_TYPE[f.purpose]}>
            {VALUE_TYPES.map((t) => (
              <option key={t} value={t}>
                {readsAs(t, currency)}
              </option>
            ))}
          </select>
        </Field>
        {valueType !== 'Percentage' && (
          <Field label="Per" hint="Optional. From the Units list">
            <select value={f.perUnitId} onChange={(e) => setF({ ...f, perUnitId: e.target.value })}>
              <option value="">Nothing</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.value}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Why? (optional, shown in the history)" wide>
          <input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={1000} />
        </Field>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="submit" className="btn primary small" disabled={!changed || !f.description.trim() || !!purposeProblem || save.isPending}>
          Save details
        </button>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            setF(start);
            setEditing(false);
          }}
        >
          Cancel
        </button>
        <span className="small">These change no figure, so they apply at once without a proposal. The key {row.key} never changes.</span>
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
          <span className="small">{blockedBy ? `Can't retire yet: ${blockedBy}` : 'Retiring takes it out of the forecast. It is never deleted: it stays in the history and can be restored.'}</span>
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
        <span className="small">Retired. Someone who may adopt assumptions can restore it.</span>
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
        Restore with its last value
      </label>
      <input id="reactivate-reason" className="field" placeholder="Why is it needed again?" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button type="submit" className="btn small" style={{ alignSelf: 'flex-start' }} disabled={!reason.trim() || go.isPending}>
        Restore
      </button>
      {go.error ? <ErrorBox error={go.error} /> : null}
    </form>
  );
}

function ProposeBox({ row, programId, canPropose, onProposed }: { row: AssumptionRow; programId: string; canPropose: boolean; onProposed: () => Promise<void> }) {
  const unit = row.unit;
  const [text, setText] = useState(row.active ? toInput(row.active.value, unit) : '');
  const [note, setNote] = useState('');
  const value = fromInput(text, unit);
  const problem = value === null ? null : valueProblem(row.purpose, value);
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
        if (value !== null && !unchanged && !problem) propose.mutate();
      }}
    >
      <label className="small" htmlFor="propose-value" style={{ color: 'var(--amber-ink)' }}>
        Propose a new value
      </label>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input id="propose-value" className="field big-field num" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} aria-invalid={value === null || !!problem} />
        <span className="small">{inputSuffix(unit)}</span>
      </span>
      {problem && <span className="small risk-text">{problem}</span>}
      <input className="field" placeholder="Why? (shown in the history)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Reason for the proposal" />
      <button type="submit" className="btn small" style={{ alignSelf: 'flex-start' }} disabled={value === null || unchanged || !!problem || propose.isPending}>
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

const unitOf = (type: ValueType, currency: string) => (type === 'Percentage' ? '%' : type === 'Money' ? currency : '');

/** Add an assumption. The app gives it the next key. Adopters add it Active; proposers add a proposal. */
function NewAssumption({ programId, currency, canAdopt, onCancel, onCreated }: { programId: string; currency: string; canAdopt: boolean; onCancel: () => void; onCreated: (key: string, status: string) => Promise<void> }) {
  const { me, people } = usePeople(programId);
  const units = useUnits(programId);
  const [f, setF] = useState({ description: '', purpose: 'Revenue estimate' as AssumptionPurpose, valueType: 'Number' as ValueType, perUnitId: '', value: '', ownerId: null as string | null, note: '' });
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const { dirty } = useUnsavedChanges(f);
  const valueType = valueTypeFor(f.purpose, f.valueType)!;
  const unit = unitOf(valueType, currency);
  const value = fromInput(f.value, unit);
  const problem = value === null ? null : valueProblem(f.purpose, value);
  // Owner defaults to whoever is entering the assumption.
  const ownerId = f.ownerId ?? me?.id ?? '';
  const meListed = people.some((p) => p.id === me?.id);
  const ready = !!f.description.trim() && value !== null && !problem;
  const create = useMutation({
    mutationFn: () =>
      api<{ key: string; status: string }>(`/programs/${programId}/assumptions`, {
        method: 'POST',
        body: {
          description: f.description.trim(), purpose: f.purpose, value, note: f.note.trim(),
          ...(PURPOSE_VALUE_TYPE[f.purpose] ? {} : { valueType }),
          ...(valueType !== 'Percentage' && f.perUnitId ? { perUnitId: f.perUnitId } : {}),
          ...(ownerId ? { ownerId } : {}),
        },
      }),
    onSuccess: (r) => onCreated(r.key, r.status),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) create.mutate();
  };
  return (
    <form className="card" onSubmit={submit} aria-label="New assumption" style={{ gap: 14 }}>
      <div className="card-head">
        <h2>New assumption</h2>
      </div>
      <div className="form-grid">
        <Field label="Description" hint="What people read. The app gives the assumption its key (A-001, A-002 and so on)" wide>
          <input value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={500} required autoFocus />
        </Field>
        <Field label="Purpose" hint={PURPOSE_HINTS[f.purpose]}>
          <select value={f.purpose} onChange={(e) => set({ purpose: e.target.value as AssumptionPurpose })}>
            {ASSUMPTION_PURPOSES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </Field>
        <Field label="Value reads as" hint={PURPOSE_VALUE_TYPE[f.purpose] ? 'Set by the purpose' : undefined}>
          <select value={valueType} onChange={(e) => set({ valueType: e.target.value as ValueType })} disabled={!!PURPOSE_VALUE_TYPE[f.purpose]}>
            {VALUE_TYPES.map((t) => (
              <option key={t} value={t}>
                {readsAs(t, currency)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`Value${inputSuffix(unit) ? ` (${inputSuffix(unit)})` : ''}`} hint={problem ?? (valueType === 'Percentage' ? 'Type 25 for 25%' : undefined)}>
          <input className="num" inputMode="decimal" value={f.value} onChange={(e) => set({ value: e.target.value })} required aria-invalid={(f.value !== '' && value === null) || !!problem} />
        </Field>
        {valueType !== 'Percentage' && (
          <Field label="Per" hint="Optional. From the Units list">
            <select value={f.perUnitId} onChange={(e) => set({ perUnitId: e.target.value })}>
              <option value="">Nothing</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.value}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Owner" hint="Someone on the program team">
          <select value={ownerId} onChange={(e) => set({ ownerId: e.target.value })}>
            {!ownerId && <option value="">Choose a person</option>}
            {me && !meListed && <option value={me.id}>{me.displayName}</option>}
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Why? (optional, shown in the history)" wide>
          <input value={f.note} onChange={(e) => set({ note: e.target.value })} maxLength={1000} />
        </Field>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="submit" className="btn primary" disabled={!ready || create.isPending}>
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

/** Add several assumptions from pasted rows. They are read and shown first; nothing is added until every row is right. */
function PasteAssumptions({ programId, currency, canAdopt, onCancel, onCreated }: { programId: string; currency: string; canAdopt: boolean; onCancel: () => void; onCreated: (keys: string[], status: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const { dirty } = useUnsavedChanges(text);
  const id = useId();
  const rows = useMemo(() => parsePastedAssumptions(text), [text]);
  const bad = rows.filter((r) => r.problem).length;
  const tooMany = rows.length > ASSUMPTION_PASTE_MAX;
  const create = useMutation({
    mutationFn: () =>
      api<{ created: { key: string; status: string }[] }>(`/programs/${programId}/assumptions/bulk`, {
        method: 'POST',
        body: { items: rows.map((r) => ({ description: r.description, purpose: r.purpose, value: r.value, ...(PURPOSE_VALUE_TYPE[r.purpose!] ? {} : { valueType: r.valueType }) })) },
      }),
    onSuccess: (r) => onCreated(r.created.map((c) => c.key), r.created[0]?.status ?? 'Active'),
  });
  const ready = rows.length > 0 && bad === 0 && !tooMany;
  return (
    <form
      className="card"
      aria-label="Paste several assumptions"
      style={{ gap: 14 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) create.mutate();
      }}
    >
      <div className="card-head">
        <h2>Paste several assumptions</h2>
      </div>
      <div className="form-field wide">
        <label htmlFor={id}>One assumption per line: description, purpose, value</label>
        <textarea id={id} className="field list-paste" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Description, Margin, 35\nDescription, Unit cost, 1400'} autoFocus />
        <span className="hint">
          Paste from a spreadsheet (three columns) or separate with commas. Purposes: {ASSUMPTION_PURPOSES.join(', ')}. Type a percentage as 25 or 25%. Money is in {currency}. The app gives each one its key.
        </span>
      </div>
      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="data compact">
            <thead>
              <tr>
                <th scope="col">Line</th>
                <th scope="col">Description</th>
                <th scope="col">Purpose</th>
                <th scope="col" className="num">
                  Value
                </th>
                <th scope="col">Check</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.line}>
                  <td>{r.line}</td>
                  <td>{r.description}</td>
                  <td>{r.purpose ?? '–'}</td>
                  <td className="num">{r.value !== null && r.valueType ? showValue(r.value, unitOf(r.valueType, currency)) : '–'}</td>
                  <td className={r.problem ? 'risk-text' : undefined}>{r.problem ?? 'Ready'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="submit" className="btn primary" disabled={!ready || create.isPending}>
          {rows.length ? `${canAdopt ? 'Add' : 'Propose'} ${rows.length} assumption${rows.length === 1 ? '' : 's'}` : canAdopt ? 'Add assumptions' : 'Propose assumptions'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
        <span className="small" role="status">
          {tooMany ? `At most ${ASSUMPTION_PASTE_MAX} at a time.` : bad ? `${bad} line${bad === 1 ? ' needs' : 's need'} fixing before anything is added.` : rows.length ? 'All lines are ready. You will own them.' : ''}
        </span>
      </div>
      {create.error ? <ErrorBox error={create.error} /> : null}
    </form>
  );
}
