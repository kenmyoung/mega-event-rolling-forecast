// Purchase orders and invoices entered by hand: supplier POs with their
// invoices, and client invoices, which show on a line as Actual. A client's
// approval is not entered here: it is a venue plan's sign-off, or the approval
// recorded on a line. Files go through Imports. Editing needs commitments.manage.
//
// A purchase order picks its supplier from the supplier records and sits on
// any line. A client invoice sits on a line that earns revenue, or on a
// workstream's team from the team plan.

import { lineTitle, PO_DESCRIPTION_MAX, PO_STATUSES, suggestedRevenueCovered } from '@rolling-forecast/domain';
import { lineCategory } from '../lines-view';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { api, type Commitment, type Invoice, type Line, type PurchaseOrder, type TeamPlan } from '../api';
import { DeleteWithReason } from '../components/LineEditing';
import { useProgram } from '../components/Shell';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, number, pct } from '../format';
import { commitmentTotals, filterCommitments, filterPos, invoiceTarget, poTotals, targetBody } from '../commitments-view';
import { FORECAST_KEYS, useLines, useSuppliers } from '../queries';
import { commitmentsRoute, type CommitmentsTab } from '../router';

const PO_CHIP: Record<string, string> = { Open: 'blue', Closed: 'good', Cancelled: '' };
const KEYS = ['purchase-orders', 'purchase-order', 'commitments', 'suppliers', ...FORECAST_KEYS];
/** The check a line shows when its client invoices add up to more than its revenue. */
const INVOICED_ABOVE = 'Client invoiced above revenue';

function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all(KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

function F({ label, wide, children }: { label: string; wide?: boolean; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={`form-field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

/** A typed amount: allows "1,250.50" and negatives (credits). */
const parseAmount = (s: string) => {
  const n = Number(s.replace(/[,\s]/g, ''));
  return s.trim() !== '' && Number.isFinite(n) ? n : null;
};

function LineSelect({ id, lines, value, onChange, allowAll }: { id?: string; lines: Line[]; value: string; onChange: (v: string) => void; allowAll?: boolean }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{allowAll ? 'All lines' : 'Choose…'}</option>
      {lines.map((l) => (
        <option key={l.id} value={l.id}>
          {lineTitle(l)} · {l.venue} · {[l.workstream, lineCategory(l)].filter(Boolean).join(' / ')}
        </option>
      ))}
    </select>
  );
}

/** A workstream's team a client invoice can go on. */
interface TeamTarget {
  teamId: string;
  area: string;
  above: boolean;
}

/** Forecast lines that earn revenue, then workstream teams, held as `line:<id>` or `team:<id>`. */
function TargetSelect({ id, lines, teams, value, onChange, allowAll }: { id?: string; lines: Line[]; teams: TeamTarget[]; value: string; onChange: (v: string) => void; allowAll?: boolean }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{allowAll ? 'All lines and teams' : 'Choose…'}</option>
      <optgroup label="Forecast lines">
        {lines.map((l) => (
          <option key={l.id} value={`line:${l.id}`}>
            {lineTitle(l)} · {l.venue} · {[l.workstream, lineCategory(l)].filter(Boolean).join(' / ')}
          </option>
        ))}
      </optgroup>
      {teams.length > 0 && (
        <optgroup label="Workstream teams (team plan)">
          {teams.map((t) => (
            <option key={t.teamId} value={`team:${t.teamId}`}>
              {t.area} team
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

/** The team plan's workstream teams, for client invoices. */
function useTeamTargets(programId: string): TeamTarget[] {
  const team = useQuery({ queryKey: ['team', programId, false], queryFn: () => api<TeamPlan>(`/programs/${programId}/team`) });
  return (team.data?.areas ?? []).filter((a) => a.teamId).map((a) => ({ teamId: a.teamId!, area: a.area, above: a.invoicedAboveRevenue }));
}

export function CommitmentsPage() {
  const { programId } = useProgram();
  const { tab = 'pos' } = commitmentsRoute.useSearch();
  const navigate = useNavigate();
  const lines = useLines(programId, false);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Purchase orders and invoices</h1>
          <p className="sub">
            Enter supplier purchase orders with their invoices, and client invoices, by hand. Files from the finance system go through{' '}
            <Link to="/p/$programId/imports" params={{ programId }} search={{}}>
              Imports
            </Link>
            .
          </p>
        </div>
      </header>
      <div className="tabs" role="tablist" aria-label="Purchase orders and invoices" style={{ maxWidth: 480 }}>
        {(
          [
            ['pos', 'Purchase orders'],
            ['commitments', 'Client invoices'],
          ] as [CommitmentsTab, string][]
        ).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => navigate({ to: '.', search: (s: Record<string, unknown>) => ({ ...s, tab: k }) })}>
            {l}
          </button>
        ))}
      </div>
      {lines.error ? <ErrorBox error={lines.error} /> : !lines.data ? <Skeletons count={2} /> : tab === 'commitments' ? <Commitments lines={lines.data} /> : <PurchaseOrders lines={lines.data} />}
    </>
  );
}

// ----------------------------------------------------------- purchase orders

function PurchaseOrders({ lines }: { lines: Line[] }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manage = can('commitments.manage');
  const pos = useQuery({ queryKey: ['purchase-orders', programId], queryFn: () => api<PurchaseOrder[]>(`/programs/${programId}/purchase-orders`) });
  const [q, setQ] = useState('');
  const [lineId, setLineId] = useState('');
  const [status, setStatus] = useState('');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const openRow = useDiscardGuard();
  const newForm = useDiscardGuard();
  const ids = { q: useId(), l: useId(), s: useId() };
  if (pos.error) return <ErrorBox error={pos.error} />;
  if (!pos.data) return <Skeletons count={1} />;
  const t = poTotals(pos.data);
  const shown = filterPos(pos.data, q, lineId, status);
  const m = (v: number) => money(v, cur);
  return (
    <>
      <section className="grid-4" aria-label="Purchase order totals">
        <Kpi label="Committed on POs" value={m(t.committed)} note={`${number(t.count)} POs, not counting cancelled`} small />
        <Kpi label="Invoiced" value={m(t.invoiced)} small />
        <Kpi label="Still to invoice on open POs" value={m(t.openRemaining)} small />
        <Kpi label="Over-invoiced" value={number(t.overInvoiced)} note={t.overInvoiced ? 'Invoices exceed the PO value' : 'None'} small />
      </section>
      <section className="card" aria-label="Purchase orders">
        <div className="toolbar">
          <div className="form-field" style={{ flex: '1 1 200px' }}>
            <label htmlFor={ids.q}>Search</label>
            <input id={ids.q} value={q} onChange={(e) => setQ(e.target.value)} placeholder="PO number, description, supplier or line" />
          </div>
          <div className="form-field" style={{ flex: '1 1 260px' }}>
            <label htmlFor={ids.l}>Line</label>
            <LineSelect id={ids.l} lines={lines} value={lineId} onChange={setLineId} allowAll />
          </div>
          <div className="form-field">
            <label htmlFor={ids.s}>Status</label>
            <select id={ids.s} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {PO_STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
          {manage && (
            <button type="button" className="btn primary small" style={{ alignSelf: 'end' }} onClick={() => void newForm.guard(() => setAdding(!adding))} disabled={!lines.length} title={lines.length ? undefined : 'Add a forecast line first'}>
              {adding ? 'Close' : 'New PO'}
            </button>
          )}
        </div>
        <UnsavedScope scope={newForm.scope}>{adding && <PoForm lines={lines} onDone={() => setAdding(false)} />}</UnsavedScope>
        {!shown.length ? (
          <p className="empty">{pos.data.length ? 'Nothing matches.' : 'No purchase orders yet.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="data compact" style={{ minWidth: 960 }}>
              <thead>
                <tr>
                  <th>PO</th>
                  <th>Supplier</th>
                  <th>Line</th>
                  <th>Status</th>
                  <th className="num">Value</th>
                  <th className="num">Invoiced</th>
                  <th className="num">Remaining</th>
                  <th>Issued</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => {
                  const isOpen = open === p.id;
                  return (
                    <Fragment key={p.id}>
                      <tr className={`clickable${isOpen ? ' open' : ''}`} onClick={() => void openRow.guard(() => setOpen(isOpen ? null : p.id))}>
                        <td>
                          <button type="button" className="link-button mono nowrap" aria-expanded={isOpen} onClick={(e) => (e.stopPropagation(), void openRow.guard(() => setOpen(isOpen ? null : p.id)))}>
                            {p.poNumber}
                          </button>
                          {p.description && <span className="po-description">{p.description}</span>}
                        </td>
                        <td>
                          {p.supplier || <span className="chip risk">No supplier yet</span>}
                          {p.supplierRetired && <span className="chip"> Retired</span>}
                        </td>
                        <td className="mono">{p.lineCode}</td>
                        <td>
                          <span className={`chip ${PO_CHIP[p.status]}`}>{p.status}</span>
                        </td>
                        <td className="num">{m(p.amount)}</td>
                        <td className="num">{m(p.invoiced)}</td>
                        <td className="num">{p.status === 'Cancelled' ? '–' : p.overInvoiced ? <span className="chip risk">Over by {m(-p.remaining)}</span> : m(p.remaining)}</td>
                        <td>{p.issuedOn ? date(p.issuedOn) : ''}</td>
                      </tr>
                      {isOpen && (
                        <tr className="detail-row">
                          <td colSpan={8}>
                            <UnsavedScope scope={openRow.scope}>
                              <PoDetail po={p} lines={lines} onClose={() => setOpen(null)} />
                            </UnsavedScope>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function PoForm({ po, lines, onDone }: { po?: PurchaseOrder; lines: Line[]; onDone: () => void }) {
  const { programId, program } = useProgram();
  const cur = program?.currency ?? 'USD';
  const refresh = useRefresh();
  const suppliers = useSuppliers(programId);
  const [f, setF] = useState({
    poNumber: po?.poNumber ?? '',
    supplierId: po?.supplierId ?? '',
    description: po?.description ?? '',
    lineId: po?.lineId ?? '',
    status: po?.status ?? 'Open',
    amount: po ? String(po.amount) : '',
    sellValueCovered: po ? String(po.sellValueCovered) : '',
    issuedOn: po?.issuedOn ?? '',
    note: po?.note ?? '',
  });
  // A new order shows the suggested revenue covered until the person types their own figure.
  const [coveredTyped, setCoveredTyped] = useState(!!po);
  const { dirty } = useUnsavedChanges(f);
  const amount = parseAmount(f.amount);
  const line = lines.find((l) => l.id === f.lineId);
  // An Expense line earns no revenue, so an order on one covers none and is not asked.
  const expense = line?.model === 'Expense';
  const margin = line?.marginUncommitted ?? 0;
  const suggestion = line && !expense && amount !== null && amount > 0 ? suggestedRevenueCovered(amount, margin, line.revenueEac) : null;
  const coveredText = coveredTyped ? f.sellValueCovered : suggestion === null ? '' : String(suggestion);
  const sell = expense ? 0 : parseAmount(coveredText || '0');
  const save = useMutation({
    mutationFn: () => {
      const body = { poNumber: f.poNumber.trim(), supplierId: f.supplierId, description: f.description.trim(), lineId: f.lineId, status: f.status, amount, sellValueCovered: sell, issuedOn: f.issuedOn || null, note: f.note.trim() };
      return po ? api(`/programs/${programId}/purchase-orders/${po.id}`, { method: 'PATCH', body: { ...body, version: po.version } }) : api(`/programs/${programId}/purchase-orders`, { method: 'POST', body });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const valid = f.poNumber.trim() && f.supplierId && f.lineId && amount !== null && sell !== null;
  // Suppliers that can be picked: the ones not retired, and the one this order already has.
  const offered = (suppliers.data ?? []).filter((x) => !x.retired || x.id === po?.supplierId);
  return (
    <form
      className="inline-form"
      aria-label={po ? `Edit ${po.poNumber}` : 'New purchase order'}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <div className="form-grid">
        <F label="PO number">{(id) => <input id={id} value={f.poNumber} onChange={set('poNumber')} required maxLength={64} />}</F>
        <F label="Supplier">
          {(id) => (
            <>
              <select id={id} value={f.supplierId} onChange={set('supplierId')} required>
                <option value="">Choose…</option>
                {offered.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                    {x.retired ? ' (retired)' : ''}
                  </option>
                ))}
              </select>
              {suppliers.data && !offered.length && (
                <span className="hint">
                  No suppliers yet. Add one on{' '}
                  <Link to="/p/$programId/rates" params={{ programId }} search={{ tab: 'supplier-list' }}>
                    Rate cards, Suppliers
                  </Link>
                  .
                </span>
              )}
            </>
          )}
        </F>
        <F label="Description (optional)" wide>
          {(id) => <input id={id} value={f.description} onChange={set('description')} maxLength={PO_DESCRIPTION_MAX} placeholder="What the order buys, in a few words" />}
        </F>
        <F label="Forecast line" wide>
          {(id) => <LineSelect id={id} lines={lines} value={f.lineId} onChange={(v) => setF({ ...f, lineId: v })} />}
        </F>
        <F label={`Value (${program?.currency ?? ''})`}>{(id) => <input id={id} inputMode="decimal" value={f.amount} onChange={set('amount')} aria-invalid={f.amount !== '' && amount === null} />}</F>
        {!expense && (
          <F label={`Revenue covered (${program?.currency ?? ''})`}>
            {(id) => (
              <input
                id={id}
                inputMode="decimal"
                value={coveredText}
                onChange={(e) => {
                  setCoveredTyped(true);
                  setF({ ...f, sellValueCovered: e.target.value });
                }}
                aria-invalid={coveredText !== '' && sell === null}
              />
            )}
          </F>
        )}
        <F label="Status">
          {(id) => (
            <select id={id} value={f.status} onChange={set('status')}>
              {PO_STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          )}
        </F>
        <F label="Issued on">{(id) => <input id={id} type="date" value={f.issuedOn} onChange={set('issuedOn')} />}</F>
        <F label="Note" wide>
          {(id) => <input id={id} value={f.note} onChange={set('note')} maxLength={1000} />}
        </F>
      </div>
      {expense ? (
        <p className="hint">{line?.code} is an Expense line, which earns no revenue, so this order covers none.</p>
      ) : (
        <p className="hint" aria-label="Revenue covered, explained">
          Revenue covered is the part of the line’s revenue this order’s cost pays for. The forecast stops estimating cost for that part and counts the order instead.{' '}
          {suggestion === null ? (
            'Pick the line and enter the value to see a suggested figure.'
          ) : (
            <>
              Suggested: <strong>{money(suggestion, cur)}</strong>, the order’s value divided by one minus the line’s {pct(margin)} margin, and never more than the line’s revenue of {money(line?.revenueEac ?? 0, cur)}.{' '}
              {coveredTyped && sell !== suggestion ? (
                <button type="button" className="link-button" onClick={() => (setCoveredTyped(true), setF({ ...f, sellValueCovered: String(suggestion) }))}>
                  Use the suggested figure
                </button>
              ) : coveredTyped ? null : (
                'Overtype it if the order covers a different part.'
              )}
            </>
          )}
          {coveredTyped && sell === 0 && ' At zero, the order’s cost is added on top of the line’s forecast cost.'}
        </p>
      )}
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={!valid || save.isPending}>
          {save.isPending ? 'Saving…' : po ? 'Save PO' : 'Add PO'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

function PoDetail({ po, lines, onClose }: { po: PurchaseOrder; lines: Line[]; onClose: () => void }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manage = can('commitments.manage');
  const refresh = useRefresh();
  const [mode, setMode] = useState<'view' | 'edit' | 'remove'>('view');
  const [removingInvoice, setRemovingInvoice] = useState<Invoice | null>(null);
  const detail = useQuery({ queryKey: ['purchase-order', programId, po.id], queryFn: () => api<PurchaseOrder>(`/programs/${programId}/purchase-orders/${po.id}`) });
  if (mode === 'edit') return <PoForm po={po} lines={lines} onDone={() => setMode('view')} />;
  if (mode === 'remove')
    return (
      <DeleteWithReason
        what={`PO ${po.poNumber}`}
        path={`/programs/${programId}/purchase-orders/${po.id}`}
        version={po.version}
        onDone={async () => {
          onClose();
          await refresh();
        }}
        onCancel={() => setMode('view')}
      />
    );
  const invoices = detail.data?.invoices ?? [];
  return (
    <div className="item-detail">
      <div>
        <h3 className="mini-head">Invoices</h3>
        {invoices.length ? (
          <table className="data compact">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Date</th>
                <th className="num">Amount</th>
                <th>Note</th>
                {manage && <th />}
              </tr>
            </thead>
            <tbody>
              {invoices.map((i) =>
                removingInvoice?.id === i.id ? (
                  <tr key={i.id}>
                    <td colSpan={manage ? 5 : 4}>
                      <DeleteWithReason
                        what={`invoice ${i.invoiceNumber}`}
                        path={`/programs/${programId}/purchase-orders/${po.id}/invoices/${i.id}`}
                        version={i.version}
                        onDone={async () => {
                          setRemovingInvoice(null);
                          await refresh();
                        }}
                        onCancel={() => setRemovingInvoice(null)}
                      />
                    </td>
                  </tr>
                ) : (
                  <tr key={i.id}>
                    <td className="mono">{i.invoiceNumber}</td>
                    <td>{i.invoicedOn ? date(i.invoicedOn) : ''}</td>
                    <td className="num">{money(i.amount, cur)}</td>
                    <td>{i.note}</td>
                    {manage && (
                      <td>
                        <button type="button" className="icon-btn" onClick={() => setRemovingInvoice(i)} aria-label={`Remove invoice ${i.invoiceNumber}`}>
                          ×
                        </button>
                      </td>
                    )}
                  </tr>
                ),
              )}
            </tbody>
          </table>
        ) : (
          <p className="hint">{detail.isLoading ? 'Loading…' : 'No invoices yet.'}</p>
        )}
        {manage && po.status !== 'Cancelled' && <InvoiceForm po={po} />}
        {manage && po.status === 'Cancelled' && <p className="hint">A cancelled order takes no more invoices.</p>}
      </div>
      <div>
        <h3 className="mini-head">Details</h3>
        <dl className="facts">
          <dt>Line</dt>
          <dd>
            <Link to="/p/$programId/lines/$lineId" params={{ programId, lineId: po.lineId }}>
              {po.lineCode}
            </Link>
          </dd>
          <dt>Supplier</dt>
          <dd>
            {po.supplier || 'None yet: pick one when you edit the order'}
            {po.supplierRetired ? ' (retired)' : ''}
          </dd>
          <dt>Description</dt>
          <dd>{po.description || '–'}</dd>
          <dt>Revenue covered</dt>
          <dd>{lines.find((l) => l.id === po.lineId)?.model === 'Expense' ? 'None: an Expense line earns no revenue' : money(po.sellValueCovered, cur)}</dd>
          <dt>Note</dt>
          <dd>{po.note || '–'}</dd>
        </dl>
        {manage && (
          <div className="action-bar" style={{ marginTop: 12 }}>
            <button type="button" className="btn small" onClick={() => setMode('edit')}>
              Edit PO
            </button>
            <button type="button" className="btn small" onClick={() => setMode('remove')} disabled={invoices.length > 0 || detail.isLoading}>
              Remove PO
            </button>
          </div>
        )}
        {manage && invoices.length > 0 && <p className="hint">An order with invoices is not removed. Cancel or close it instead, or remove its invoices first.</p>}
      </div>
    </div>
  );
}

function InvoiceForm({ po }: { po: PurchaseOrder }) {
  const { programId } = useProgram();
  const refresh = useRefresh();
  const [f, setF] = useState({ invoiceNumber: '', amount: '', invoicedOn: '', note: '' });
  useUnsavedChanges(f, { baseline: { invoiceNumber: '', amount: '', invoicedOn: '', note: '' } });
  const amount = parseAmount(f.amount);
  const add = useMutation({
    mutationFn: () => api(`/programs/${programId}/purchase-orders/${po.id}/invoices`, { method: 'POST', body: { invoiceNumber: f.invoiceNumber.trim(), amount, invoicedOn: f.invoicedOn || null, note: f.note.trim() } }),
    onSuccess: async () => {
      setF({ invoiceNumber: '', amount: '', invoicedOn: '', note: '' });
      await refresh();
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const valid = f.invoiceNumber.trim() && amount !== null;
  const over = amount !== null && po.invoiced + amount > po.amount;
  return (
    <form
      className="inline-form"
      aria-label={`Add invoice to ${po.poNumber}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) add.mutate();
      }}
    >
      <div className="form-grid">
        <F label="Invoice number">{(id) => <input id={id} value={f.invoiceNumber} onChange={set('invoiceNumber')} maxLength={64} />}</F>
        <F label="Amount">{(id) => <input id={id} inputMode="decimal" value={f.amount} onChange={set('amount')} />}</F>
        <F label="Invoice date">{(id) => <input id={id} type="date" value={f.invoicedOn} onChange={set('invoicedOn')} />}</F>
        <F label="Note">{(id) => <input id={id} value={f.note} onChange={set('note')} maxLength={1000} />}</F>
        <div className="form-check">
          <button type="submit" className="btn small primary" disabled={!valid || add.isPending}>
            Add invoice
          </button>
        </div>
      </div>
      {over && <p className="hint risk-text">This takes invoices above the PO value.</p>}
      {add.error && <ErrorBox error={add.error} />}
    </form>
  );
}

// ------------------------------------------------------------ client invoices

function Commitments({ lines }: { lines: Line[] }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manage = can('commitments.manage');
  const rows = useQuery({ queryKey: ['commitments', programId], queryFn: () => api<Commitment[]>(`/programs/${programId}/commitments`) });
  const teams = useTeamTargets(programId);
  const [q, setQ] = useState('');
  const [lineId, setLineId] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Commitment | null>(null);
  const edit = useDiscardGuard();
  const refresh = useRefresh();
  const ids = { q: useId(), l: useId() };
  if (rows.error) return <ErrorBox error={rows.error} />;
  if (!rows.data) return <Skeletons count={1} />;
  const totals = commitmentTotals(rows.data);
  const shown = filterCommitments(rows.data, q, lineId);
  // A client invoice sits on a line that earns revenue.
  const revenueLines = lines.filter((l) => l.model !== 'Expense');
  const above = lines.filter((l) => l.check === INVOICED_ABOVE);
  const teamsAbove = teams.filter((t) => t.above);
  return (
    <>
      <section className="grid-4" aria-label="Client invoice totals">
        <Kpi
          label="Invoiced to the client"
          value={money(totals.total, cur)}
          note={`${number(totals.count)} ${totals.count === 1 ? 'invoice' : 'invoices'} on ${number(totals.lines)} ${totals.lines === 1 ? 'line' : 'lines'}${totals.teams ? ` and ${number(totals.teams)} ${totals.teams === 1 ? 'team' : 'teams'}` : ''}`}
          small
        />
        <Kpi
          label="Invoiced above revenue"
          value={number(above.length + teamsAbove.length)}
          note={above.length + teamsAbove.length ? [...above.map((l) => l.code), ...teamsAbove.map((t) => `${t.area} team`)].slice(0, 6).join(', ') + (above.length + teamsAbove.length > 6 ? '…' : '') : 'None'}
          small
        />
      </section>
      <p className="small" style={{ margin: 0 }}>
        What the client has been invoiced shows on its line, or on its workstream’s team, as Actual; the rest stays at its tier. An invoice never changes what a line is worth: when invoices add up to more than a line’s revenue, the line is flagged and the extra is not counted.
      </p>
      <UnsavedScope scope={edit.scope}>
      <section className="card" aria-label="Client invoices">
        <div className="toolbar">
          <div className="form-field" style={{ flex: '1 1 200px' }}>
            <label htmlFor={ids.q}>Search</label>
            <input id={ids.q} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Reference, line, team or note" />
          </div>
          <div className="form-field" style={{ flex: '1 1 260px' }}>
            <label htmlFor={ids.l}>Line or team</label>
            <TargetSelect id={ids.l} lines={lines} teams={teams} value={lineId} onChange={setLineId} allowAll />
          </div>
          {manage && (
            <button type="button" className="btn primary small" style={{ alignSelf: 'end' }} onClick={() => void edit.guard(() => setEditing(editing === 'new' ? null : 'new'))} disabled={!revenueLines.length} title={revenueLines.length ? undefined : 'Add a forecast line first'}>
              {editing === 'new' ? 'Close' : 'New client invoice'}
            </button>
          )}
        </div>
        {editing === 'new' && <CommitmentForm lines={revenueLines} teams={teams} onDone={() => setEditing(null)} />}
        {!shown.length ? (
          <p className="empty">{rows.data.length ? 'Nothing matches.' : 'No client invoices yet.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="data compact" style={{ minWidth: 860 }}>
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Line or team</th>
                  <th className="num">Amount</th>
                  <th>Date</th>
                  <th>Note</th>
                  {manage && <th />}
                </tr>
              </thead>
              <tbody>
                {shown.map((c) =>
                  editing === c.id ? (
                    <tr key={c.id}>
                      <td colSpan={6}>
                        {/* An invoice from before the rule may sit on an Expense line: it keeps that line until it is moved. */}
                        <CommitmentForm commitment={c} lines={lines.filter((l) => l.model !== 'Expense' || l.id === c.lineId)} teams={teams} onDone={() => setEditing(null)} />
                      </td>
                    </tr>
                  ) : removing?.id === c.id ? (
                    <tr key={c.id}>
                      <td colSpan={6}>
                        <DeleteWithReason
                          what={`client invoice ${c.reference}`}
                          path={`/programs/${programId}/commitments/${c.id}`}
                          version={c.version}
                          onDone={async () => {
                            setRemoving(null);
                            await refresh();
                          }}
                          onCancel={() => setRemoving(null)}
                        />
                      </td>
                    </tr>
                  ) : (
                    <tr key={c.id}>
                      <td className="mono nowrap">{c.reference}</td>
                      <td className={c.lineId ? 'mono' : undefined}>
                        {c.lineId ? (
                          <Link to="/p/$programId/lines/$lineId" params={{ programId, lineId: c.lineId }}>
                            {c.lineCode}
                          </Link>
                        ) : (
                          <Link to="/p/$programId/team" params={{ programId }} search={{}}>
                            {c.team} team
                          </Link>
                        )}
                        {c.lineId && above.some((l) => l.id === c.lineId) && <span className="chip risk"> Above the line’s revenue</span>}
                        {c.teamId && teamsAbove.some((t) => t.teamId === c.teamId) && <span className="chip risk"> Above the team’s revenue</span>}
                      </td>
                      <td className="num">{money(c.amount, cur)}</td>
                      <td>{c.date ? date(c.date) : ''}</td>
                      <td>{c.note}</td>
                      {manage && (
                        <td className="nowrap" style={{ textAlign: 'right' }}>
                          <button type="button" className="btn small" onClick={() => void edit.guard(() => (setEditing(c.id), setRemoving(null)))} aria-label={`Edit ${c.reference}`}>
                            Edit
                          </button>{' '}
                          <button type="button" className="icon-btn" onClick={() => void edit.guard(() => (setRemoving(c), setEditing(null)))} aria-label={`Remove ${c.reference}`}>
                            ×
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
    </>
  );
}

function CommitmentForm({ commitment, lines, teams, onDone }: { commitment?: Commitment; lines: Line[]; teams: TeamTarget[]; onDone: () => void }) {
  const { programId, program } = useProgram();
  const refresh = useRefresh();
  const [f, setF] = useState({ reference: commitment?.reference ?? '', lineId: commitment ? invoiceTarget(commitment) : '', amount: commitment ? String(commitment.amount) : '', date: commitment?.date ?? '', note: commitment?.note ?? '' });
  const { dirty } = useUnsavedChanges(f);
  const amount = parseAmount(f.amount);
  const save = useMutation({
    mutationFn: () => {
      const body = { ...targetBody(f.lineId), amount, date: f.date || null, note: f.note.trim() };
      return commitment ? api(`/programs/${programId}/commitments/${commitment.id}`, { method: 'PATCH', body: { ...body, version: commitment.version } }) : api(`/programs/${programId}/commitments`, { method: 'POST', body: { ...body, reference: f.reference.trim() } });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const valid = (commitment || f.reference.trim()) && f.lineId && amount !== null;
  return (
    <form
      className="inline-form"
      aria-label={commitment ? `Edit ${commitment.reference}` : 'New client invoice'}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <div className="form-grid">
        {!commitment && <F label="Invoice number">{(id) => <input id={id} value={f.reference} onChange={set('reference')} required maxLength={64} />}</F>}
        <F label="Forecast line or workstream team" wide>
          {(id) => <TargetSelect id={id} lines={lines} teams={teams} value={f.lineId} onChange={(v) => setF({ ...f, lineId: v })} />}
        </F>
        <F label={`Amount (${program?.currency ?? ''})`}>{(id) => <input id={id} inputMode="decimal" value={f.amount} onChange={set('amount')} />}</F>
        <F label="Date">{(id) => <input id={id} type="date" value={f.date} onChange={set('date')} />}</F>
        <F label="Note" wide>
          {(id) => <input id={id} value={f.note} onChange={set('note')} maxLength={1000} />}
        </F>
      </div>
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={!valid || save.isPending}>
          {save.isPending ? 'Saving…' : commitment ? 'Save invoice' : 'Add client invoice'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}
