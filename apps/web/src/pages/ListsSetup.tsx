// Lists: the program's own values for each list the app has. The lists are
// fixed; the values are the program's. A value can be renamed (every record
// that has it follows), moved, retired and restored. It can only be deleted
// while nothing uses it.

import { LIST_LABELS, LIST_PASTE_MAX, LIST_VALUE_MAX, REFERENCE_LISTS, splitPasted, type ReferenceList } from '@rolling-forecast/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api, type ReferenceItem } from '../api';
import { useProgram } from '../components/Shell';
import { useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Skeletons } from '../components/ui';
import { clashText, moved, nameClash, pasteSummary } from '../lists-view';
import { FORECAST_KEYS, useReferenceUsage } from '../queries';

export function ListsTab() {
  const { programId } = useProgram();
  const ref = useReferenceUsage(programId);
  if (ref.error) return <ErrorBox error={ref.error} />;
  if (!ref.data) return <Skeletons count={2} />;
  return (
    <>
      <p className="hint lists-intro">
        Names must be different within a list. Renaming a value changes it everywhere it is used. A value that is in use can be retired: it leaves the pickers and stays on the records that have it.
      </p>
      <div className="lists-grid">
        {REFERENCE_LISTS.map((l) => (
          <ListCard key={l} list={l} items={ref.data.filter((r) => r.list === l)} />
        ))}
      </div>
    </>
  );
}

function useRefresh(programId: string) {
  const qc = useQueryClient();
  // A rename shows on lines, rows, items and venues, so those are read again too.
  return () => Promise.all([['reference', programId], ...FORECAST_KEYS.map((k) => [k]), ['catalog']].map((queryKey) => qc.invalidateQueries({ queryKey })));
}

function ListCard({ list, items }: { list: ReferenceList; items: ReferenceItem[] }) {
  const { programId } = useProgram();
  const refresh = useRefresh(programId);
  const meta = LIST_LABELS[list];
  const live = items.filter((i) => !i.retired);
  const retired = items.filter((i) => i.retired);
  const base = `/programs/${programId}/reference`;

  const order = useMutation({
    mutationFn: (ids: string[]) => api(`${base}/order`, { method: 'PUT', body: { list, ids } }),
    onSettled: refresh,
  });
  // Retired values keep their place after the live ones.
  const move = (id: string, by: -1 | 1) => {
    const next = moved(live.map((i) => i.id), id, by);
    if (next) order.mutate([...next, ...retired.map((i) => i.id)]);
  };

  return (
    <section className="card" aria-label={meta.name}>
      <div className="card-head">
        <h2>{meta.name}</h2>
        <span className="hint">{meta.hint}</span>
      </div>
      {items.length ? (
        <ul className="list-values">
          {live.map((r, i) => (
            <ValueRow key={r.id} item={r} items={items} base={base} refresh={refresh} onMove={(by) => move(r.id, by)} first={i === 0} last={i === live.length - 1} moving={order.isPending} />
          ))}
          {retired.map((r) => (
            <ValueRow key={r.id} item={r} items={items} base={base} refresh={refresh} />
          ))}
        </ul>
      ) : (
        <p className="hint">No values yet.</p>
      )}
      {order.error && <ErrorBox error={order.error} />}
      <AddValues list={list} items={items} base={base} refresh={refresh} />
    </section>
  );
}

function ValueRow({ item, items, base, refresh, onMove, first, last, moving }: { item: ReferenceItem; items: ReferenceItem[]; base: string; refresh: () => Promise<unknown>; onMove?: (by: -1 | 1) => void; first?: boolean; last?: boolean; moving?: boolean }) {
  const [name, setName] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  useUnsavedChanges(name ?? item.value, { baseline: item.value });
  const patch = useMutation({
    mutationFn: (body: { value?: string; retired?: boolean }) => api(`${base}/${item.id}`, { method: 'PATCH', body: { ...body, version: item.version } }),
    onSuccess: async () => {
      await refresh();
      setName(null);
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`${base}/${item.id}`, { method: 'DELETE', body: { reason: 'Deleted on the Lists screen', version: item.version } }),
    onSuccess: refresh,
  });
  const busy = patch.isPending || remove.isPending;
  const inUse = (item.uses ?? 0) > 0;
  const error = patch.error ?? remove.error;

  if (name !== null) {
    const clash = clashText(nameClash(items, name, item.id));
    const same = name.trim() === item.value;
    return (
      <li className="list-value editing">
        <form
          className="list-value-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (same) setName(null);
            else if (name.trim() && !clash) patch.mutate({ value: name.trim() });
          }}
        >
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} maxLength={LIST_VALUE_MAX} aria-label={`New name for ${item.value}`} aria-invalid={!!clash} autoFocus />
          <button type="submit" className="btn small primary" disabled={!name.trim() || !!clash || busy}>
            {patch.isPending ? 'Saving…' : 'Save'}
          </button>
          <button type="button" className="btn small" onClick={() => (patch.reset(), setName(null))}>
            Cancel
          </button>
        </form>
        {clash ? <p className="hint risk-text">{clash}</p> : inUse && !same && name.trim() ? <p className="hint">Also changes {item.usedBy}.</p> : null}
        {error && <ErrorBox error={error} />}
      </li>
    );
  }

  return (
    <li className={`list-value${item.retired ? ' retired' : ''}`}>
      <div className="list-value-main">
        <span className="list-value-name">{item.value}</span>
        {item.retired && <span className="chip">Retired</span>}
        <span className="hint">{inUse ? `Used by ${item.usedBy}` : 'Not used'}</span>
      </div>
      <div className="list-value-actions">
        {confirming ? (
          <>
            <button type="button" className="btn small danger" disabled={busy} onClick={() => remove.mutate()}>
              Delete
            </button>
            <button type="button" className="btn small" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </>
        ) : (
          <>
            {onMove && (
              <>
                <button type="button" className="icon-btn plain" onClick={() => onMove(-1)} disabled={first || moving} aria-label={`Move ${item.value} up`} title="Move up">
                  ↑
                </button>
                <button type="button" className="icon-btn plain" onClick={() => onMove(1)} disabled={last || moving} aria-label={`Move ${item.value} down`} title="Move down">
                  ↓
                </button>
              </>
            )}
            <button type="button" className="btn small" onClick={() => setName(item.value)} disabled={busy} aria-label={`Rename ${item.value}`}>
              Rename
            </button>
            {item.retired ? (
              <button type="button" className="btn small" onClick={() => patch.mutate({ retired: false })} disabled={busy} aria-label={`Restore ${item.value}`}>
                Restore
              </button>
            ) : (
              <button type="button" className="btn small" onClick={() => patch.mutate({ retired: true })} disabled={busy} aria-label={`Retire ${item.value}`}>
                Retire
              </button>
            )}
            {!inUse && (
              <button type="button" className="btn small" onClick={() => setConfirming(true)} disabled={busy} aria-label={`Delete ${item.value}`}>
                Delete
              </button>
            )}
          </>
        )}
      </div>
      {error && <ErrorBox error={error} />}
    </li>
  );
}

function AddValues({ list, items, base, refresh }: { list: ReferenceList; items: ReferenceItem[]; base: string; refresh: () => Promise<unknown> }) {
  const meta = LIST_LABELS[list];
  const id = useId();
  const [several, setSeveral] = useState(false);
  const [value, setValue] = useState('');
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  useUnsavedChanges({ value: value.trim(), text: text.trim() }, { baseline: { value: '', text: '' } });

  const addOne = useMutation({
    mutationFn: () => api(base, { method: 'POST', body: { list, value: value.trim() } }),
    onSuccess: async () => {
      setValue('');
      setNote('');
      await refresh();
    },
  });
  const names = splitPasted(text);
  const addMany = useMutation({
    mutationFn: () => api<{ added: ReferenceItem[]; skipped: string[] }>(`${base}/bulk`, { method: 'POST', body: { list, values: names } }),
    onSuccess: async (res) => {
      setText('');
      setNote(pasteSummary(res.added.length, res.skipped));
      setSeveral(false);
      await refresh();
    },
  });
  const clash = clashText(nameClash(items, value));
  const tooMany = names.length > LIST_PASTE_MAX;
  const tooLong = names.find((n) => n.length > LIST_VALUE_MAX);

  return (
    <div className="list-add">
      {several ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (names.length && !tooMany && !tooLong) addMany.mutate();
          }}
        >
          <label htmlFor={id} className="hint">
            One {meta.one} per line. Names already in the list are skipped.
          </label>
          <textarea id={id} className="field list-paste" rows={6} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          {tooMany && <p className="hint risk-text">That is {names.length} names. Add up to {LIST_PASTE_MAX} at a time.</p>}
          {tooLong && <p className="hint risk-text">"{tooLong.slice(0, 40)}…" is longer than {LIST_VALUE_MAX} characters.</p>}
          <div className="action-bar">
            <button type="submit" className="btn small primary" disabled={!names.length || tooMany || !!tooLong || addMany.isPending}>
              {addMany.isPending ? 'Adding…' : names.length ? `Add ${names.length}` : 'Add'}
            </button>
            <button type="button" className="btn small" onClick={() => (setText(''), addMany.reset(), setSeveral(false))}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <form
          className="action-bar"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim() && !clash) addOne.mutate();
          }}
        >
          <label htmlFor={id} className="visually-hidden">
            New {meta.one}
          </label>
          <input id={id} className="field" value={value} onChange={(e) => setValue(e.target.value)} placeholder={`New ${meta.one}`} maxLength={LIST_VALUE_MAX} aria-invalid={!!clash} style={{ flex: 1, minWidth: 0 }} />
          <button type="submit" className="btn small" disabled={!value.trim() || !!clash || addOne.isPending}>
            Add
          </button>
          <button type="button" className="btn small" onClick={() => (setNote(''), addOne.reset(), setSeveral(true))}>
            Paste several
          </button>
        </form>
      )}
      {!several && clash && <p className="hint risk-text">{clash}</p>}
      {note && (
        <p className="hint" role="status">
          {note}
        </p>
      )}
      {(addOne.error || addMany.error) && <ErrorBox error={addOne.error ?? addMany.error} />}
    </div>
  );
}
