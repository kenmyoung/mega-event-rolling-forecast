// Supplier assignments: who does the work.
//
// A supplier quote says what a supplier charges. An assignment says which
// supplier, or which split of suppliers, a row is costed from. One card is
// shown in three places: the Assignments tab of Rate cards (the whole
// program), a venue's page and a line's page. Each edits the assignments made
// at its own place and lists the ones made elsewhere that matter there.
//
// Reading needs costs.view and changing needs catalog.manage, the right that
// maintains the catalog and supplier quotes. The API checks both.

import { ASSIGNMENT_SHARE_TOLERANCE } from '@rolling-forecast/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { api, type CatalogItem, type Supplier, type SupplierAssignment } from '../api';
import { coverText, otherAssignments, ownAssignments, picksFrom, picksProblem, placeText, sharesFromPicks, suppliersText, type AssignmentScope, type SupplierPick } from '../assignments-view';
import { listChoices } from '../lines-view';
import { FORECAST_KEYS, useCatalog, useReference } from '../queries';
import { pickable } from '../rate-cards-view';
import { DeleteWithReason } from './LineEditing';
import { useProgram } from './Shell';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from './Unsaved';
import { ErrorBox, Skeletons } from './ui';

const KEYS = ['supplier-assignments', 'suppliers', 'catalog', 'reference', ...FORECAST_KEYS];

function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all(KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

const INTRO: Record<AssignmentScope['kind'], string> = {
  program:
    'A quote says what a supplier charges. An assignment says who does the work. These apply to the whole program; one made for a venue or on a line wins there. At the same place, an assignment for an item wins over one for its discipline, which wins over one for everything.',
  venue: 'Who does the work at this venue. For rows here these win over the whole program’s assignments, and an assignment made on a line wins over these.',
  line: 'Who does the work on this line. For this line’s rows these win over its venue’s assignments and the whole program’s.',
};
const NONE_HERE: Record<AssignmentScope['kind'], string> = {
  program: 'No assignments for the whole program. An item with one supplier quote needs none. An item with several quotes is costed at its dearest quote, and flagged, until a supplier is assigned.',
  venue: 'No assignments for this venue. Its rows follow the whole program’s assignments, or each item’s quotes.',
  line: 'No assignments on this line. Its rows follow its venue’s and the whole program’s assignments, or each item’s quotes.',
};
const ELSEWHERE: Record<AssignmentScope['kind'], string> = {
  program: 'On venues and lines',
  venue: 'For the whole program, and on this venue’s lines',
  line: 'For this line’s venue and the whole program',
};

export function SupplierAssignments({ scope, notes }: { scope: AssignmentScope; /** Things to know here, shown above the list. */ notes?: string[] }) {
  const { programId, can } = useProgram();
  const manage = can('catalog.manage');
  const refresh = useRefresh();
  const list = useQuery({ queryKey: ['supplier-assignments', programId], queryFn: () => api<SupplierAssignment[]>(`/programs/${programId}/supplier-assignments`) });
  const [open, setOpen] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const form = useDiscardGuard();
  const title = scope.kind === 'program' ? 'Supplier assignments' : 'Suppliers';
  if (list.error) return <ErrorBox error={list.error} />;
  if (!list.data) return <Skeletons count={1} />;
  const own = ownAssignments(list.data, scope);
  const others = otherAssignments(list.data, scope);
  return (
    <section className="card" aria-label={title}>
      <div className="card-head">
        <h2>{title}</h2>
        {manage && (
          <button type="button" className="btn primary small" onClick={() => void form.guard(() => (setRemoving(null), setOpen(open === 'new' ? null : 'new')))}>
            {open === 'new' ? 'Close' : 'Assign a supplier'}
          </button>
        )}
      </div>
      <p className="hint" style={{ marginTop: 0 }}>
        {INTRO[scope.kind]}
      </p>
      {notes?.map((n) => (
        <p key={n} className="callout" role="note" style={{ marginBottom: 12 }}>
          {n} The order stands as it was placed.
        </p>
      ))}
      <UnsavedScope scope={form.scope}>{open === 'new' && <AssignmentForm scope={scope} taken={own} onDone={() => setOpen(null)} />}</UnsavedScope>
      {!own.length ? (
        <p className="empty">{NONE_HERE[scope.kind]}</p>
      ) : (
        <div className="table-wrap">
          <table className="data compact" aria-label={scope.kind === 'program' ? 'Assignments for the whole program' : scope.kind === 'venue' ? 'Assignments for this venue' : 'Assignments on this line'}>
            <thead>
              <tr>
                <th>What</th>
                <th>Who does the work</th>
                {manage && <th />}
              </tr>
            </thead>
            <tbody>
              {own.map((a) => (
                <Fragment key={a.id}>
                  <tr>
                    <td>{coverText(a)}</td>
                    <td>
                      <Who a={a} />
                    </td>
                    {manage && (
                      <td className="nowrap">
                        <button type="button" className="link-button" aria-label={`Change who does ${coverText(a)}`} onClick={() => void form.guard(() => (setRemoving(null), setOpen(open === a.id ? null : a.id)))}>
                          Change
                        </button>{' '}
                        <button type="button" className="link-button" aria-label={`Remove the assignment for ${coverText(a)}`} onClick={() => void form.guard(() => (setOpen(null), setRemoving(removing === a.id ? null : a.id)))}>
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                  {open === a.id && (
                    <tr className="detail-row">
                      <td colSpan={3}>
                        <UnsavedScope scope={form.scope}>
                          <AssignmentForm scope={scope} assignment={a} taken={own} onDone={() => setOpen(null)} />
                        </UnsavedScope>
                      </td>
                    </tr>
                  )}
                  {removing === a.id && (
                    <tr className="detail-row">
                      <td colSpan={3}>
                        <DeleteWithReason
                          what={`the assignment for ${coverText(a)}`}
                          path={`/programs/${programId}/supplier-assignments/${a.id}`}
                          version={a.version}
                          onDone={async () => {
                            setRemoving(null);
                            await refresh();
                          }}
                          onCancel={() => setRemoving(null)}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {others.length > 0 && (
        <>
          <h3 className="mini-head" style={{ marginTop: 20 }}>
            {ELSEWHERE[scope.kind]}
          </h3>
          <div className="table-wrap">
            <table className="data compact" aria-label="Assignments made elsewhere">
              <thead>
                <tr>
                  <th>Where</th>
                  <th>What</th>
                  <th>Who does the work</th>
                </tr>
              </thead>
              <tbody>
                {others.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Where a={a} programId={programId} />
                    </td>
                    <td>{coverText(a)}</td>
                    <td>
                      <Who a={a} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** The suppliers of an assignment, with what to know about them. */
function Who({ a }: { a: SupplierAssignment }) {
  const retired = a.suppliers.filter((s) => s.retired).map((s) => s.supplier);
  // Only an assignment carried from earlier data can have shares that do not add up: the form refuses them.
  const total = a.suppliers.reduce((t, s) => t + s.share, 0);
  return (
    <>
      {suppliersText(a)}
      {Math.abs(total - 1) > ASSIGNMENT_SHARE_TOLERANCE && (
        <>
          {' '}
          <span className="chip risk" title="The shares are weighted between the suppliers as they stand. Change the assignment to make them add up to 100%.">
            Shares add up to {Math.round(total * 1000) / 10}%
          </span>
        </>
      )}
      {a.withoutQuote.length > 0 && (
        <>
          {' '}
          <span className="chip risk" title="Rows are costed from the item’s estimated cost margin until there is a quote">
            No quote from {a.withoutQuote.join(', ')}
          </span>
        </>
      )}
      {retired.length > 0 && (
        <>
          {' '}
          <span className="chip">{retired.join(', ')} retired</span>
        </>
      )}
    </>
  );
}

/** Where an assignment was made, as a link to the screen that edits it. */
function Where({ a, programId }: { a: SupplierAssignment; programId: string }) {
  if (a.line)
    return (
      <Link to="/p/$programId/lines/$lineId" params={{ programId, lineId: a.line.id }} search={{}}>
        {placeText(a)}
      </Link>
    );
  if (a.venue)
    return (
      <Link to="/p/$programId/venues/$venueId" params={{ programId, venueId: a.venue.id }} search={{}}>
        {placeText(a)}
      </Link>
    );
  return (
    <Link to="/p/$programId/rates" params={{ programId }} search={{ tab: 'assignments' }}>
      {placeText(a)}
    </Link>
  );
}

function Field({ label, children, wide }: { label: string; wide?: boolean; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={`form-field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

type Cover = SupplierAssignment['cover'];

/** A new assignment at this place, or a change to who gets an existing one. What an assignment covers is set when it is made. */
function AssignmentForm({ scope, assignment, taken, onDone }: { scope: AssignmentScope; assignment?: SupplierAssignment; /** The assignments this place already has: one per cover. */ taken: SupplierAssignment[]; onDone: () => void }) {
  const { programId } = useProgram();
  const refresh = useRefresh();
  const suppliers = useQuery({ queryKey: ['suppliers', programId], queryFn: () => api<Supplier[]>(`/programs/${programId}/suppliers`) });
  const catalog = useCatalog(programId, !assignment);
  const reference = useReference(programId);
  const [f, setF] = useState<{ cover: Cover; itemId: string; disciplineId: string; picks: SupplierPick[] }>({
    cover: assignment?.cover ?? 'discipline',
    itemId: '',
    disciplineId: '',
    picks: assignment ? picksFrom(assignment) : [{ supplierId: '', percent: '' }],
  });
  const { dirty } = useUnsavedChanges(f);
  const kept = new Set(assignment?.suppliers.map((s) => s.supplierId));
  const offered = (suppliers.data ?? []).filter((s) => !s.retired || kept.has(s.id));
  const split = f.picks.length > 1;
  const setPick = (i: number, change: Partial<SupplierPick>) => setF({ ...f, picks: f.picks.map((p, j) => (j === i ? { ...p, ...change } : p)) });
  // Going from one supplier to two starts from the whole with the first.
  const addPick = () => setF({ ...f, picks: [...(split ? f.picks : f.picks.map((p) => ({ ...p, percent: p.percent || '100' }))), { supplierId: '', percent: '' }] });
  const dropPick = (i: number) => setF({ ...f, picks: f.picks.filter((_, j) => j !== i) });

  const clash = !assignment && taken.find((a) => a.cover === f.cover && (f.cover === 'item' ? a.item?.id === f.itemId : f.cover === 'discipline' ? a.discipline?.id === f.disciplineId : true));
  const coverProblem = assignment
    ? null
    : f.cover === 'item' && !f.itemId
      ? 'Pick the item.'
      : f.cover === 'discipline' && !f.disciplineId
        ? 'Pick the discipline.'
        : clash
          ? `There is already an assignment for ${coverText(clash)} here. Change that one instead.`
          : null;
  const unpicked = f.picks.some((p) => !p.supplierId);
  const problem = coverProblem ?? (unpicked ? 'Pick a supplier.' : picksProblem(f.picks));
  const total = f.picks.reduce((t, p) => t + (Number(p.percent) || 0), 0);

  const save = useMutation({
    mutationFn: () => {
      const body = { suppliers: sharesFromPicks(f.picks) };
      if (assignment) return api(`/programs/${programId}/supplier-assignments/${assignment.id}`, { method: 'PATCH', body: { ...body, version: assignment.version } });
      return api(`/programs/${programId}/supplier-assignments`, {
        method: 'POST',
        body: {
          ...body,
          venueId: scope.kind === 'venue' ? scope.venueId : null,
          lineId: scope.kind === 'line' ? scope.lineId : null,
          itemId: f.cover === 'item' ? f.itemId : null,
          disciplineId: f.cover === 'discipline' ? f.disciplineId : null,
        },
      });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const where = scope.kind === 'line' ? `line ${scope.lineCode}` : scope.kind === 'venue' ? scope.venueName : 'the whole program';
  return (
    <form
      className="inline-form"
      aria-label={assignment ? `Who does ${coverText(assignment)}` : 'New supplier assignment'}
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) save.mutate();
      }}
    >
      {!assignment && (
        <div className="form-grid">
          <Field label="What it covers">
            {(id) => (
              <select id={id} value={f.cover} onChange={(e) => setF({ ...f, cover: e.target.value as Cover })}>
                <option value="discipline">Every item of one discipline</option>
                <option value="item">One catalog item</option>
                <option value="everything">Everything</option>
              </select>
            )}
          </Field>
          {f.cover === 'discipline' && (
            <Field label="Discipline">
              {(id) => (
                <select id={id} value={f.disciplineId} onChange={(e) => setF({ ...f, disciplineId: e.target.value })}>
                  <option value="">Choose…</option>
                  {listChoices(reference.data, 'discipline').map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.text}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
          {f.cover === 'item' && (
            <Field label="Item" wide>
              {(id) => (
                <select id={id} value={f.itemId} onChange={(e) => setF({ ...f, itemId: e.target.value })}>
                  <option value="">Choose…</option>
                  {pickable((catalog.data ?? []) as CatalogItem[]).map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.code} · {i.description}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
        </div>
      )}
      <fieldset className="plain-fieldset" style={{ border: 0, padding: 0, margin: '12px 0 0' }}>
        <legend className="mini-head">{split ? 'Who does the work, and how much of it' : 'Who does the work'}</legend>
        {f.picks.map((p, i) => (
          <div key={i} className="form-grid" style={{ marginBottom: 8 }}>
            <Field label={split ? `Supplier ${i + 1}` : 'Supplier'}>
              {(id) => (
                <select id={id} value={p.supplierId} onChange={(e) => setPick(i, { supplierId: e.target.value })}>
                  <option value="">Choose…</option>
                  {offered.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {s.retired ? ' (retired)' : ''}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {split && (
              <>
                <Field label="Share (%)">{(id) => <input id={id} inputMode="decimal" value={p.percent} onChange={(e) => setPick(i, { percent: e.target.value })} />}</Field>
                <div className="form-field" style={{ alignSelf: 'end', justifySelf: 'start' }}>
                  <button type="button" className="btn small" onClick={() => dropPick(i)} aria-label={`Take supplier ${i + 1} off the split`}>
                    Take off
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
        <button type="button" className="link-button" onClick={addPick}>
          {split ? 'Add another supplier' : 'Split the work with another supplier'}
        </button>
        {split && (
          <span className="hint" style={{ marginLeft: 12 }} role="status">
            Shares add up to {Math.round(total * 10) / 10}%
          </span>
        )}
      </fieldset>
      {problem && dirty && (
        <p className="hint" role="status" style={{ marginTop: 8 }}>
          {problem}
        </p>
      )}
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={!!problem || save.isPending}>
          {save.isPending ? 'Saving…' : assignment ? 'Save' : `Assign for ${where}`}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}
