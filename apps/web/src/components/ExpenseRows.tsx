// An Expense line's page body: cost only. Its cost rows (quantity × unit
// cost, typed or from an assumption), each phased in a month or over the
// line's months, and the cost EAC against POs and invoices. People with
// lines.manage add and change rows.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { api, type AssumptionRow, type ExpenseRow, type LineDetail } from '../api';
import { AssumptionSelect } from './AssumptionSelect';
import { expenseBasisLabel, EXPENSE_BASES } from '../expense-view';
import { money, month, monthRange, number } from '../format';
import { listChoices } from '../lines-view';
import { FORECAST_KEYS, useReference } from '../queries';
import { DeleteWithReason } from './LineEditing';
import { ErrorBox, Kpi } from './ui';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from './Unsaved';

function F({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

const parseNum = (s: string) => {
  const n = Number(s.replace(/[,\s]/g, ''));
  return s.trim() !== '' && Number.isFinite(n) ? n : null;
};

export function ExpenseLineBody({ line, programId, currency, canEdit, seesCosts }: { line: LineDetail; programId: string; currency: string; canEdit: boolean; seesCosts: boolean }) {
  const m = (v: number) => money(v, currency);
  const rows = line.expenseRows ?? [];
  const [mode, setMode] = useState<{ kind: 'idle' } | { kind: 'add' } | { kind: 'edit'; row: ExpenseRow } | { kind: 'remove'; row: ExpenseRow }>({ kind: 'idle' });
  const forms = useDiscardGuard();
  const qc = useQueryClient();
  const refresh = () => Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
  if (!seesCosts) return <p className="empty">This is an expense line: it holds cost only, which your role doesn't see.</p>;
  const planned = rows.reduce((s, r) => s + r.cost, 0);
  return (
    <UnsavedScope scope={forms.scope}>
      <section aria-label="Line totals" className="grid-4">
        <Kpi label="Cost EAC" value={m(line.costEac ?? 0)} note="Expense line: cost only, not billed, so it lowers GP" />
        <Kpi label="Planned" value={m(planned)} note={`${number(rows.length)} cost row${rows.length === 1 ? '' : 's'}`} />
        <Kpi label="Committed" value={m(line.committedCost ?? 0)} note={`${m(line.supplierInvoiced ?? 0)} invoiced · ${m(line.etc ?? 0)} still to commit`} />
        <Kpi label="Downside / upside cost" value={`${m(line.downsideCost ?? 0)} – ${m(line.upsideCost ?? 0)}`} note="From each row's basis band" small />
      </section>
      {line.check && line.check !== 'OK' && (
        <div className="callout warn" role="status">
          <strong>{line.check}.</strong>{' '}
          {line.check === 'Committed above plan'
            ? 'POs and invoices are more than the cost rows plan, so the cost EAC follows the commitments. Raise the rows if the plan was low.'
            : line.check === 'No cost rows'
              ? 'Add what is being bought below.'
              : 'Give rows a month, or give the line start and end months to spread them over.'}
        </div>
      )}
      <section className="card flush" aria-label="Cost rows">
        <div className="card-head">
          <h2>Cost rows</h2>
          <span className="hint" style={{ marginRight: 'auto', marginLeft: 12 }}>
            Rows without a month are spread over {line.startMonth ? monthRange(line.startMonth, line.endMonth) : "the line's months (none set yet)"}
          </span>
          {canEdit && mode.kind === 'idle' && (
            <button type="button" className="btn small" onClick={() => void forms.guard(() => setMode({ kind: 'add' }))}>
              Add cost row
            </button>
          )}
        </div>
        {mode.kind === 'add' && (
          <div style={{ padding: '0 20px 16px' }}>
            <ExpenseRowForm programId={programId} lineId={line.id} currency={currency} onDone={() => setMode({ kind: 'idle' })} />
          </div>
        )}
        {!rows.length ? (
          mode.kind !== 'add' && <div className="empty">No cost rows yet. Add what is being bought: trips, licences, events, office costs.</div>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>What</th>
                  <th className="r">Quantity</th>
                  <th className="r">Unit cost</th>
                  <th>Basis</th>
                  <th>When</th>
                  <th className="r">Cost</th>
                  {canEdit && <th />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Fragment key={r.id}>
                    {mode.kind === 'edit' && mode.row.id === r.id ? (
                      <tr>
                        <td colSpan={7}>
                          <ExpenseRowForm programId={programId} lineId={line.id} currency={currency} row={r} onDone={() => setMode({ kind: 'idle' })} />
                        </td>
                      </tr>
                    ) : mode.kind === 'remove' && mode.row.id === r.id ? (
                      <tr>
                        <td colSpan={7}>
                          <DeleteWithReason
                            what={r.description}
                            path={`/programs/${programId}/lines/${line.id}/expense-rows/${r.id}`}
                            version={r.version}
                            onDone={async () => {
                              setMode({ kind: 'idle' });
                              await refresh();
                            }}
                            onCancel={() => setMode({ kind: 'idle' })}
                          />
                        </td>
                      </tr>
                    ) : (
                      <tr>
                        <td>
                          <strong style={{ fontWeight: 600 }}>{r.description}</strong>
                          {r.note && <span className="sub">{r.note}</span>}
                        </td>
                        <td className="r">
                          {number(r.quantity, 2)} {r.unit}
                        </td>
                        <td className="r">
                          {money(r.appliedUnitCost, currency, { compact: false })}
                          {r.unitCostAssumptionKey && <span className="sub">Assumption {r.unitCostAssumptionKey}</span>}
                        </td>
                        <td>{expenseBasisLabel(r.basis)}</td>
                        <td>{r.month ? month(r.month) : <span className="hint">Spread</span>}</td>
                        <td className="r">{money(r.cost, currency, { compact: false })}</td>
                        {canEdit && (
                          <td>
                            <div className="action-bar" style={{ gap: 4, flexWrap: 'nowrap' }}>
                              <button type="button" className="btn small" onClick={() => void forms.guard(() => setMode({ kind: 'edit', row: r }))}>
                                Edit
                              </button>
                              <button type="button" className="icon-btn" aria-label={`Remove ${r.description}`} onClick={() => void forms.guard(() => setMode({ kind: 'remove', row: r }))}>
                                ×
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </UnsavedScope>
  );
}

function ExpenseRowForm({ programId, lineId, currency, row, onDone }: { programId: string; lineId: string; currency: string; row?: ExpenseRow; onDone: () => void }) {
  const qc = useQueryClient();
  const assumptions = useQuery({ queryKey: ['assumptions', programId], queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions`) });
  const units = listChoices(useReference(programId).data, 'unit', row?.unitId);
  const [f, setF] = useState({
    description: row?.description ?? '',
    quantity: row ? String(row.quantity) : '1',
    unitId: row?.unitId ?? '',
    unitCost: row && !row.unitCostAssumptionKey ? String(row.unitCost) : '',
    unitCostAssumptionKey: row?.unitCostAssumptionKey ?? '',
    basis: row?.basis ?? 'Estimated',
    month: row?.month ?? '',
    note: row?.note ?? '',
  });
  const { dirty } = useUnsavedChanges(f);
  const quantity = parseNum(f.quantity);
  const unitCost = f.unitCostAssumptionKey ? 0 : parseNum(f.unitCost);
  const chosen = (assumptions.data ?? []).find((a) => a.key === f.unitCostAssumptionKey);
  // A proposed-only assumption counts as zero until it is adopted.
  const keyValue = chosen?.active?.value;
  const effective = f.unitCostAssumptionKey ? keyValue ?? 0 : unitCost ?? 0;
  const valid = f.description.trim() && quantity !== null && quantity >= 0 && (f.unitCostAssumptionKey || (unitCost !== null && unitCost >= 0));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        description: f.description.trim(), quantity, unitId: f.unitId || null, unitCost: unitCost ?? 0, unitCostAssumptionKey: f.unitCostAssumptionKey,
        basis: f.basis, month: f.month || null, note: f.note.trim(),
      };
      const base = `/programs/${programId}/lines/${lineId}/expense-rows`;
      return row ? api(`${base}/${row.id}`, { method: 'PATCH', body: { ...body, version: row.version } }) : api(base, { method: 'POST', body });
    },
    onSuccess: async () => {
      await Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
      onDone();
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="inline-form"
      aria-label={row ? `Edit ${row.description}` : 'Add a cost row'}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <div className="form-grid">
        <F label="What" hint="For example Site visits, or Software licences">
          {(id) => <input id={id} value={f.description} onChange={set('description')} required maxLength={200} autoFocus />}
        </F>
        <F label="Quantity">{(id) => <input id={id} inputMode="decimal" value={f.quantity} onChange={set('quantity')} style={{ width: 100 }} />}</F>
        <F label="Unit" hint={units.length ? 'From the Units list' : 'The Units list is empty. Add units on Program setup'}>
          {(id) => (
            <select id={id} value={f.unitId} onChange={set('unitId')} style={{ width: 140 }}>
              <option value="">No unit</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.text}
                </option>
              ))}
            </select>
          )}
        </F>
        <F label="Unit cost from" hint={f.unitCostAssumptionKey ? `${money(keyValue ?? 0, currency, { compact: false })} each, previewed and adopted with assumptions` : 'An assumption whose purpose is Unit cost, or type the unit cost'}>
          {(id) => (
            <AssumptionSelect id={id} rows={assumptions.data ?? []} use="expenseUnitCost" value={f.unitCostAssumptionKey} onChange={(k) => setF({ ...f, unitCostAssumptionKey: k })} none="Typed below" />
          )}
        </F>
        {!f.unitCostAssumptionKey && (
          <F label={`Unit cost (${currency})`}>{(id) => <input id={id} inputMode="decimal" value={f.unitCost} onChange={set('unitCost')} style={{ width: 130 }} required />}</F>
        )}
        <F label="Basis" hint="How firm the cost is">
          {(id) => (
            <select id={id} value={f.basis} onChange={set('basis')}>
              {EXPENSE_BASES.map((b) => (
                <option key={b} value={b}>
                  {expenseBasisLabel(b)}
                </option>
              ))}
            </select>
          )}
        </F>
        <F label="Month" hint="Blank = spread over the line's months">
          {(id) => <input id={id} type="month" value={f.month} onChange={set('month')} />}
        </F>
        <F label="Note">{(id) => <input id={id} value={f.note} onChange={set('note')} maxLength={1000} />}</F>
      </div>
      <p className="hint" style={{ margin: '4px 0 8px' }}>
        Cost {money((quantity ?? 0) * effective, currency, { compact: false })}
      </p>
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar">
        <button type="submit" className="btn primary small" disabled={!valid || save.isPending}>
          {row ? 'Save' : 'Add'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}
