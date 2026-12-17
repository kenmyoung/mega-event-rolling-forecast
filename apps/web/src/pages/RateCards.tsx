// Rate cards: the catalog with client rates (versioned: propose, adopt, mark
// agreed), what each item costs and on what basis, supplier rates, who does
// the work (supplier assignments), the suppliers themselves, and the history
// of rate changes. Two rights split the
// work: catalog.manage covers items, supplier quotes and suppliers;
// client_rates.manage covers client prices and their status. Costs need
// costs.view. The API checks each right on its own.
//
// An item or a supplier in use is never deleted: it is retired, which takes
// it out of the pickers and leaves it on the records that have it.

import { ITEM_SIDES, PRICING_LABELS, PRICING_MODELS, SIDE_LABELS, SUPPLIER_RATE_STATUSES, type ItemSide } from '@rolling-forecast/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { api, type CatalogItem, type DayRates, type ClientRateVersion, type RateChange, type Supplier, type SupplierRate } from '../api';
import { AssumptionSelect, useAssumptionRows } from '../components/AssumptionSelect';
import { DeleteWithReason } from '../components/LineEditing';
import { SupplierAssignments } from '../components/SupplierAssignments';
import { costedFromText } from '../assignments-view';
import { ItemEditor, ListSelect, PRICING_HINT, PRICING_LABEL, SIDE_HINT } from '../components/ItemEditor';
import { RentalView } from '../components/RentalSetup';
import { rentalSummary } from '../rental-view';
import { useProgram } from '../components/Shell';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, number, pct, rateStatusLabel } from '../format';
import { FORECAST_KEYS, setParam, useDayRates, useReference } from '../queries';
import { priceColumns } from '../day-types-view';
import { disciplines, filterCatalog, pickable, proposedChange, removal, type CatalogFilter } from '../rate-cards-view';
import { ratesRoute, type RatesTab } from '../router';

const AGREEMENT_CHIP: Record<string, string> = { Agreed: 'good', Submitted: 'blue', Proposed: '', None: 'risk' };
const STATUS_CHIP: Record<string, string> = { Signed: 'good', Quoted: 'blue', Expired: '' };
const RATE_KEYS = ['catalog', 'supplier-rates', 'supplier-assignments', 'suppliers', 'mixes', 'reference', 'rate-changes', 'client-rate-history', 'team', 'team-staffing', ...FORECAST_KEYS];
const sideLabel = (side: string) => SIDE_LABELS[side as ItemSide] ?? side;
const pricingLabel = (pricing: string) => PRICING_LABELS[pricing as keyof typeof PRICING_LABELS] ?? pricing;

function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all(RATE_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

export function RateCardsPage() {
  const { programId, preview, can } = useProgram();
  const { tab = 'catalog', items: only } = ratesRoute.useSearch();
  const navigate = useNavigate();
  const costs = can('costs.view');
  const tabs: { key: RatesTab; label: string }[] = [
    { key: 'catalog', label: 'Catalog and client rates' },
    ...(costs ? [{ key: 'suppliers' as const, label: 'Supplier rates' }, { key: 'assignments' as const, label: 'Assignments' }, { key: 'supplier-list' as const, label: 'Suppliers' }] : []),
    { key: 'changes', label: 'Change history' },
  ];
  const catalog = useQuery({ queryKey: ['catalog', programId, preview], queryFn: () => api<CatalogItem[]>(`/programs/${programId}/catalog${setParam(preview)}`), placeholderData: (p) => p });

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Rate cards</h1>
          <p className="sub">
            Client rates change through proposals that are adopted later, so the forecast never moves by surprise. Load whole cards on the{' '}
            <Link to="/p/$programId/imports" params={{ programId }} search={{}}>
              Imports
            </Link>{' '}
            screen.
          </p>
        </div>
      </header>
      <div className="tabs" role="tablist" aria-label="Rate cards" style={{ maxWidth: 900 }}>
        {tabs.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={t.key === tab} onClick={() => navigate({ to: '.', search: (s: Record<string, unknown>) => ({ ...s, tab: t.key }) })}>
            {t.label}
          </button>
        ))}
      </div>
      {catalog.error ? (
        <ErrorBox error={catalog.error} />
      ) : !catalog.data ? (
        <Skeletons count={2} />
      ) : tab === 'suppliers' && costs ? (
        <SupplierRates items={catalog.data} />
      ) : tab === 'assignments' && costs ? (
        <SupplierAssignments scope={{ kind: 'program' }} />
      ) : tab === 'supplier-list' && costs ? (
        <Suppliers />
      ) : tab === 'changes' ? (
        <Changes />
      ) : (
        <Catalog items={catalog.data} only={only ? only.split(',') : undefined} onShowAll={() => navigate({ to: '.', search: (s: Record<string, unknown>) => ({ ...s, items: undefined }) })} />
      )}
    </>
  );
}

// ------------------------------------------------------------------- catalog

function Catalog({ items, only, onShowAll }: { items: CatalogItem[]; /** Item codes to show alone, from a cockpit link. */ only?: string[]; onShowAll: () => void }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manageItems = can('catalog.manage');
  const manageRates = can('client_rates.manage');
  const costs = can('costs.view');
  const refresh = useRefresh();
  const [q, setQ] = useState('');
  const [showRetired, setShowRetired] = useState(false);
  const [discipline, setDiscipline] = useState('');
  const [pricing, setPricing] = useState('');
  const [filter, setFilter] = useState<CatalogFilter>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const openRow = useDiscardGuard();
  const newForm = useDiscardGuard();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const shown = filterCatalog(items, { q, discipline, pricing, filter, only, retired: showRetired });
  // The figures count the items in use; retired ones are listed only when asked for.
  const live = items.filter((i) => !i.retired);
  const retiredCount = items.length - live.length;
  const proposals = items.filter((i) => i.proposed);
  const attention = live.filter((i) => i.check && i.check !== 'OK').length;
  const unpriced = live.filter((i) => i.side !== 'Cost' && !i.active).length;
  const agreed = live.filter((i) => i.active?.agreement === 'Agreed').length;
  const priced = live.filter((i) => i.active).length;
  const ids = { q: useId(), d: useId(), p: useId() };

  const adopt = useMutation({
    mutationFn: () => api(`/programs/${programId}/client-rates/adopt`, { method: 'POST', body: { note: 'Adopted on the rate cards screen' } }),
    onSuccess: refresh,
  });
  const agreement = useMutation({
    mutationFn: (to: 'Submitted' | 'Agreed') => api(`/programs/${programId}/client-rates/agreement`, { method: 'POST', body: { agreement: to, itemIds: [...selected], note: `Marked ${to} on the rate cards screen` } }),
    onSuccess: async () => {
      setSelected(new Set());
      await refresh();
    },
  });
  const selectable = shown.filter((i) => i.active);
  const allSelected = selectable.length > 0 && selectable.every((i) => selected.has(i.id));

  return (
    <>
      <section className="grid-4" aria-label="Summary">
        <Kpi label="Items" value={number(live.length)} note={retiredCount ? `${number(retiredCount)} retired` : undefined} small />
        <Kpi label="Client rates agreed" value={priced ? pct(agreed / priced, 0) : '–'} note={`${number(agreed)} of ${number(priced)} priced items`} small />
        <Kpi label="Proposals waiting" value={number(proposals.length)} note="Adopt to use them in the forecast" small />
        <Kpi label={costs ? 'Need attention' : 'Not priced yet'} value={number(costs ? attention : unpriced)} note={costs ? 'Margin or cost checks' : 'No client rate'} small />
      </section>

      <section className="card" aria-label="Catalog">
        {only && (
          <div className="notice" role="status" style={{ marginBottom: 12 }}>
            <span>
              Showing the {number(only.length)} item{only.length === 1 ? '' : 's'} the forecast uses that {only.length === 1 ? 'is' : 'are'} still costed on an estimated cost margin. Add a supplier rate to firm up the cost.
            </span>
            <button type="button" onClick={onShowAll}>
              Show all items
            </button>
          </div>
        )}
        <div className="toolbar">
          <div className="form-field" style={{ flex: '1 1 220px' }}>
            <label htmlFor={ids.q}>Search</label>
            <input id={ids.q} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Code or description" />
          </div>
          <div className="form-field">
            <label htmlFor={ids.d}>Discipline</label>
            <select id={ids.d} value={discipline} onChange={(e) => setDiscipline(e.target.value)}>
              <option value="">All</option>
              {disciplines(items).map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor={ids.p}>Pricing</label>
            <select id={ids.p} value={pricing} onChange={(e) => setPricing(e.target.value)}>
              <option value="">All</option>
              {PRICING_MODELS.map((p) => (
                <option key={p} value={p}>
                  {PRICING_LABELS[p]}
                </option>
              ))}
            </select>
          </div>
          {retiredCount > 0 && (
            <label className="form-check" style={{ alignSelf: 'end' }}>
              <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired ({retiredCount})
            </label>
          )}
          <div className="tabs filter-tabs" role="tablist" aria-label="Show">
            {(
              [
                ['all', 'All'],
                ['proposed', `Proposals (${proposals.length})`],
                ...(costs ? [['attention', `Needs attention (${attention})`]] : []),
                ['unpriced', `No client rate (${unpriced})`],
              ] as [CatalogFilter, string][]
            ).map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={filter === k} onClick={() => setFilter(k)}>
                {l}
              </button>
            ))}
          </div>
        </div>

        {(manageItems || manageRates) && (
          <div className="action-bar" style={{ margin: '12px 0' }}>
            {manageItems && (
              <button type="button" className="btn small" onClick={() => void newForm.guard(() => setAdding(!adding))}>
                {adding ? 'Close new item' : 'Add item'}
              </button>
            )}
            {manageRates && proposals.length > 0 && (
              <button type="button" className="btn primary small" onClick={() => adopt.mutate()} disabled={adopt.isPending}>
                {adopt.isPending ? 'Adopting…' : `Adopt ${proposals.length} ${proposals.length === 1 ? 'proposal' : 'proposals'}`}
              </button>
            )}
            {selected.size > 0 && (
              <>
                <span className="hint">{number(selected.size)} selected:</span>
                <button type="button" className="btn small" onClick={() => agreement.mutate('Agreed')} disabled={agreement.isPending}>
                  Mark agreed
                </button>
                <button type="button" className="btn small" onClick={() => agreement.mutate('Submitted')} disabled={agreement.isPending}>
                  Mark submitted
                </button>
                <button type="button" className="link-button" onClick={() => setSelected(new Set())}>
                  Clear
                </button>
              </>
            )}
          </div>
        )}
        {(adopt.error || agreement.error) && <ErrorBox error={adopt.error ?? agreement.error} />}
        <UnsavedScope scope={newForm.scope}>{adding && <ItemForm onDone={() => setAdding(false)} />}</UnsavedScope>

        {!items.length ? (
          <p className="empty">No items yet. Import a rate card, or add items one by one.</p>
        ) : !shown.length ? (
          <p className="empty">Nothing matches.</p>
        ) : (
          <div className="table-wrap">
            <table className="data compact" style={{ minWidth: costs ? 1080 : 760 }}>
              <thead>
                <tr>
                  {manageRates && (
                    <th>
                      <input type="checkbox" aria-label="Select all shown" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map((i) => i.id)))} />
                    </th>
                  )}
                  <th>Code</th>
                  <th>Description</th>
                  <th>Unit</th>
                  <th className="num">Client rate</th>
                  <th>Status</th>
                  <th className="num">Proposed</th>
                  {costs && (
                    <>
                      <th className="num">Cost</th>
                      <th>Cost basis</th>
                      <th className="num">Margin</th>
                      <th>Check</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, 600).map((i) => {
                  const change = proposedChange(i);
                  const isOpen = open === i.id;
                  return (
                    <Fragment key={i.id}>
                      <tr className={`clickable${isOpen ? ' open' : ''}`} onClick={() => void openRow.guard(() => setOpen(isOpen ? null : i.id))}>
                        {manageRates && (
                          <td onClick={(e) => e.stopPropagation()}>
                            {i.active && (
                              <input
                                type="checkbox"
                                aria-label={`Select ${i.code}`}
                                checked={selected.has(i.id)}
                                onChange={() => {
                                  const next = new Set(selected);
                                  next.has(i.id) ? next.delete(i.id) : next.add(i.id);
                                  setSelected(next);
                                }}
                              />
                            )}
                          </td>
                        )}
                        <td className="mono nowrap">
                          <button type="button" className="link-button mono" aria-expanded={isOpen} onClick={(e) => (e.stopPropagation(), void openRow.guard(() => setOpen(isOpen ? null : i.id)))}>
                            {i.code}
                          </button>
                        </td>
                        <td>
                          {i.description}
                          {i.side === 'Cost' && <span className="chip"> Cost only</span>}
                          {i.retired && <span className="chip"> Retired</span>}
                        </td>
                        <td>{i.unit || (i.retired ? '' : <span className="chip amber">No unit</span>)}</td>
                        <td className="num">{i.active ? money(i.active.rate, cur) : '–'}</td>
                        <td>{i.side !== 'Cost' && <span className={`chip ${AGREEMENT_CHIP[i.active?.agreement ?? 'None']}`}>{rateStatusLabel(i.active?.agreement)}</span>}</td>
                        <td className="num">
                          {i.proposed ? (
                            <span className="chip amber">
                              {money(i.proposed.rate, cur)}
                              {change !== null && ` (${pct(change, 1, { sign: true })})`}
                            </span>
                          ) : (
                            ''
                          )}
                        </td>
                        {costs && (
                          <>
                            <td className="num">{i.cost ? money(i.cost, cur) : '–'}</td>
                            <td>{i.costBasis}</td>
                            <td className="num">{i.impliedMargin === null || i.impliedMargin === undefined ? '–' : pct(i.impliedMargin, 1)}</td>
                            <td>{i.check && i.check !== 'OK' ? <span className="chip risk">{i.check}</span> : ''}</td>
                          </>
                        )}
                      </tr>
                      {isOpen && (
                        <tr className="detail-row">
                          <td colSpan={manageRates ? (costs ? 11 : 7) : costs ? 10 : 6}>
                            <UnsavedScope scope={openRow.scope}>
                              <ItemDetail item={i} onClose={() => setOpen(null)} />
                            </UnsavedScope>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            {shown.length > 600 && <p className="hint">Showing the first 600 of {number(shown.length)}. Search to narrow the list.</p>}
          </div>
        )}
      </section>
    </>
  );
}

function F({ label, children, wide }: { label: string; wide?: boolean; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={`form-field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

/** A new item, with an optional first client rate. Existing items change in ItemEditor. */
function ItemForm({ onDone }: { onDone: () => void }) {
  const { programId, can } = useProgram();
  const refresh = useRefresh();
  const lists = useReference(programId).data;
  const mayRates = can('client_rates.manage');
  const [f, setF] = useState({ code: '', description: '', disciplineId: '', unitId: '', side: 'Sell', pricing: 'Unit', minHireDays: '0', fallbackMarginKey: '', rate: '' });
  const margins = useAssumptionRows(programId, can('costs.view'));
  const save = useMutation({
    mutationFn: async () => {
      const body = { code: f.code.trim(), description: f.description.trim(), disciplineId: f.disciplineId || null, unitId: f.unitId, side: f.side, pricing: f.pricing, minHireDays: Number(f.minHireDays) || 0, ...(can('costs.view') ? { fallbackMarginKey: f.fallbackMarginKey.trim() } : {}) };
      const created = await api<{ id: string }>(`/programs/${programId}/catalog`, { method: 'POST', body });
      // A first rate for a new item is a proposal, adopted like any other.
      if (mayRates && f.rate.trim() && f.side !== 'Cost') await api(`/programs/${programId}/client-rates/proposals`, { method: 'POST', body: { items: [{ itemId: created.id, rate: Number(f.rate) }], note: 'First rate for a new item' } });
      return created;
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { dirty } = useUnsavedChanges(f);
  const valid = f.code.trim() && f.description.trim() && f.unitId && (!f.rate.trim() || Number(f.rate) >= 0);
  const noUnits = !!lists && !lists.some((r) => r.list === 'unit' && !r.retired);
  return (
    <form
      className="inline-form"
      aria-label="New item"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <div className="form-grid">
        <F label="Code">{(id) => <input id={id} value={f.code} onChange={set('code')} required maxLength={64} />}</F>
        <F label="Description" wide>
          {(id) => <input id={id} value={f.description} onChange={set('description')} required maxLength={500} />}
        </F>
        <F label="Discipline">{(id) => <ListSelect id={id} items={lists} list="discipline" value={f.disciplineId} onChange={(v) => setF({ ...f, disciplineId: v })} />}</F>
        <F label="Unit">{(id) => <ListSelect id={id} items={lists} list="unit" value={f.unitId} onChange={(v) => setF({ ...f, unitId: v })} required />}</F>
        <F label="Side">
          {(id) => (
            <select id={id} value={f.side} onChange={set('side')}>
              {ITEM_SIDES.map((x) => (
                <option key={x} value={x}>
                  {SIDE_HINT[x]}
                </option>
              ))}
            </select>
          )}
        </F>
        <F label="Pricing model">
          {(id) => (
            <select id={id} value={f.pricing} onChange={set('pricing')}>
              {PRICING_MODELS.map((p) => (
                <option key={p} value={p}>
                  {PRICING_LABEL[p]}
                </option>
              ))}
            </select>
          )}
        </F>
        {f.pricing === 'Rental' && <F label="Minimum hire days">{(id) => <input id={id} type="number" min={0} max={365} value={f.minHireDays} onChange={set('minHireDays')} />}</F>}
        {can('costs.view') && (
          <F label="Estimated cost margin">
            {(id) => <AssumptionSelect id={id} rows={margins} use="fallbackMargin" value={f.fallbackMarginKey} onChange={(k) => setF({ ...f, fallbackMarginKey: k })} />}
          </F>
        )}
        {mayRates && f.side !== 'Cost' && <F label="Client rate (proposed)">{(id) => <input id={id} inputMode="decimal" value={f.rate} onChange={set('rate')} placeholder="Optional" />}</F>}
      </div>
      <p className="hint" role="note">
        {PRICING_HINT[f.pricing]} Day prices, hire periods and supplier quotes are added from the item once it exists.
        {noUnits ? ' The Units list is empty: add units under Program setup, Lists.' : ' Units and disciplines are picked from the program’s lists, kept under Program setup.'}
      </p>
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={!valid || save.isPending}>
          {save.isPending ? 'Saving…' : 'Add item'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

/** Retire or restore an item, a mix or a supplier. */
function useRetire(path: string, onDone: () => Promise<unknown>) {
  return useMutation({
    mutationFn: (v: { retired: boolean; version: number }) => api(`${path}/retire`, { method: 'POST', body: v }),
    onSuccess: onDone,
  });
}

/**
 * An open catalog row. Read only: the client rate in use and its status, the
 * prices by day or hire period beside each supplier quote, and the history.
 * Edit opens one form for the item's details, every price and the status.
 */
function ItemDetail({ item, onClose }: { item: CatalogItem; onClose: () => void }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manageItems = can('catalog.manage');
  const manage = manageItems || can('client_rates.manage');
  const costs = can('costs.view');
  const refresh = useRefresh();
  const [mode, setMode] = useState<'view' | 'edit' | 'remove'>('view');
  const retire = useRetire(`/programs/${programId}/catalog/${item.id}`, refresh);
  const remove = removal(item);
  const days = useDayRates(programId);
  const history = useQuery({ queryKey: ['client-rate-history', programId, item.id], queryFn: () => api<ClientRateVersion[]>(`/programs/${programId}/catalog/${item.id}/client-rates`) });
  const supplier = useQuery({ queryKey: ['supplier-rates', programId], queryFn: () => api<SupplierRate[]>(`/programs/${programId}/supplier-rates`), enabled: costs });
  const mine = supplier.data?.filter((s) => s.itemId === item.id) ?? [];
  if (mode === 'edit') {
    if (costs && !supplier.data) return <Skeletons count={1} />;
    return <ItemEditor item={item} supplierRates={mine} onDone={() => setMode('view')} onSaved={refresh} />;
  }
  if (mode === 'remove')
    return (
      <DeleteWithReason
        what={`item ${item.code}`}
        path={`/programs/${programId}/catalog/${item.id}`}
        version={item.version}
        onDone={async () => {
          onClose();
          await refresh();
        }}
        onCancel={() => setMode('view')}
      />
    );
  const since = history.data?.find((h) => h.lifecycle === 'Active')?.createdAt;
  return (
    <div className="item-detail">
      <dl className="item-meta">
        <div>
          <dt>Pricing model</dt>
          <dd>{pricingLabel(item.pricing)}</dd>
        </div>
        {item.discipline && (
          <div>
            <dt>Discipline</dt>
            <dd>{item.discipline}</dd>
          </div>
        )}
        <div>
          <dt>Side</dt>
          <dd>{sideLabel(item.side)}</dd>
        </div>
        {item.pricing === 'Rental' && (
          <div>
            <dt>Minimum hire</dt>
            <dd>{item.minHireDays ? `${item.minHireDays} days` : 'None'}</dd>
          </div>
        )}
        {costs && (
          <div>
            <dt>Estimated cost margin</dt>
            <dd>{item.fallbackMarginKey || '–'}</dd>
          </div>
        )}
        {item.parentCode && (
          <div>
            <dt>Variant of</dt>
            <dd>
              {item.parentCode}
              {item.variant ? ` (${item.variant})` : ''}
            </dd>
          </div>
        )}
        {item.retired && (
          <div>
            <dt>Status</dt>
            <dd>Retired</dd>
          </div>
        )}
      </dl>
      {item.side !== 'Cost' && (
        <div>
          <h3 className="mini-head">Client rate</h3>
          {item.active ? (
            <>
              <div className="rate-headline">
                <span className="big">{item.pricing === 'Rental' && !item.active.rate ? 'By period' : money(item.active.rate, cur)}</span>
                <span className={`chip ${AGREEMENT_CHIP[item.active.agreement] ?? ''}`}>{rateStatusLabel(item.active.agreement)}</span>
              </div>
              <p className="hint">
                In use: v{item.active.version}
                {since ? `, since ${date(since)}` : ''}.{item.pricing === 'Labor' ? ' Base price; day prices below.' : item.pricing === 'Rental' ? ' Day price; periods and charges below.' : ''}
              </p>
            </>
          ) : (
            <p className="hint">No client rate yet.</p>
          )}
          {item.proposed && (
            <p className="callout proposal-callout" role="status">
              <strong>Proposal v{item.proposed.version} is waiting:</strong>{' '}
              {item.pricing === 'Rental' ? rentalSummary(item.proposed.rate, item.proposed.rental, cur) : money(item.proposed.rate, cur)}
              {item.pricing === 'Labor' && Object.keys(item.proposed.dayPrices ?? {}).length ? `; ${dayPricesSummary(item.proposed.dayPrices, days.data?.dayRates, cur)}` : ''}. {manage ? 'Edit to adopt or change it.' : 'The forecast uses the rate in use until it is adopted.'}
            </p>
          )}
        </div>
      )}
      {costs && (
        <div>
          <h3 className="mini-head">Supplier rates</h3>
          {mine.length ? (
            <ul className="plain-list">
              {mine.map((s) => (
                <li key={s.id}>
                  <span className={`chip ${STATUS_CHIP[s.status]}`}>{s.status}</span> {s.supplier}: {money(s.rate, cur)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">None. The cost is estimated from {item.fallbackMarginKey ? `the ${item.fallbackMarginKey} margin` : 'the estimated cost margin, once one is picked'}.</p>
          )}
          {costedFromText(item.costedFrom, item.costedVia) && (
            <p className="hint">
              {costedFromText(item.costedFrom, item.costedVia)}.{' '}
              {item.costedVia === 'dearest' && (
                <>
                  <Link to="/p/$programId/rates" params={{ programId }} search={{ tab: 'assignments' }}>
                    Assign a supplier
                  </Link>
                  .{' '}
                </>
              )}
              A venue or a line with its own assignment can differ.
            </p>
          )}
          <dl className="facts">
            <dt>Cost</dt>
            <dd>
              {item.cost ? money(item.cost, cur) : '–'} ({item.costBasis})
            </dd>
            {!!item.recipeRows && (
              <>
                <dt>Recipe</dt>
                <dd>
                  {item.recipeRows} components, {money(item.recipeCost ?? 0, cur)}
                </dd>
              </>
            )}
          </dl>
        </div>
      )}
      {item.pricing === 'Labor' && <DayPrices item={item} supplierRates={mine} />}
      {item.pricing === 'Rental' && <RentalView item={item} supplierRates={mine} />}
      {item.side !== 'Cost' && (
        <details className="rate-history" style={{ gridColumn: '1 / -1' }}>
          <summary>Client rate history{history.data ? ` (${history.data.length} ${history.data.length === 1 ? 'version' : 'versions'})` : ''}</summary>
          {history.data?.length ? (
            <table className="data compact" style={{ maxWidth: 760 }}>
              <thead>
                <tr>
                  <th>Version</th>
                  <th className="num">{item.pricing === 'Rental' ? 'Day price' : 'Rate'}</th>
                  {item.pricing !== 'Unit' && <th>{item.pricing === 'Rental' ? 'Periods and charges' : 'Day prices'}</th>}
                  <th>State</th>
                  <th>Since</th>
                </tr>
              </thead>
              <tbody>
                {history.data.map((h) => (
                  <tr key={h.id}>
                    <td>v{h.version}</td>
                    <td className="num">{money(h.rate, cur)}</td>
                    {item.pricing === 'Labor' && <td className="hint">{dayPricesSummary(h.dayPrices, days.data?.dayRates, cur)}</td>}
                    {item.pricing === 'Rental' && <td className="hint">{rentalSummary(0, h.rental, cur)}</td>}
                    <td>
                      {h.lifecycle === 'Proposed' ? <strong>Proposed, not in use yet</strong> : h.lifecycle}
                      {h.lifecycle !== 'Superseded' && ` · ${rateStatusLabel(h.agreement)}`}
                    </td>
                    <td>{date(h.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="hint">{history.isLoading ? 'Loading…' : 'No client rate yet.'}</p>
          )}
        </details>
      )}
      {manage && (
        <div className="action-bar" style={{ gridColumn: '1 / -1' }}>
          <button type="button" className="btn primary small" onClick={() => setMode('edit')}>
            {manageItems && can('client_rates.manage') ? 'Edit item and rates' : manageItems ? 'Edit item and supplier quotes' : 'Edit client rate'}
          </button>
          {manageItems && (
            <button type="button" className="btn small" disabled={retire.isPending} onClick={() => retire.mutate({ retired: !item.retired, version: item.version })}>
              {item.retired ? 'Restore item' : 'Retire item'}
            </button>
          )}
          {manageItems && remove.canDelete && (
            <button type="button" className="btn small" onClick={() => setMode('remove')}>
              Delete item
            </button>
          )}
          {manageItems && remove.note && <span className="hint">{remove.note}</span>}
        </div>
      )}
      {retire.error && <ErrorBox error={retire.error} />}
    </div>
  );
}

/** "Sunday $2,000 · Overnight $2,000" for a rate version's own day prices. */
function dayPricesSummary(d: Record<string, number> | undefined, dayRates: DayRates | undefined, cur: string) {
  if (!d || !Object.keys(d).length) return '';
  const order = priceColumns(dayRates);
  const label = (k: string) => order.find((c) => c.key === k)?.label ?? k;
  return Object.keys(d)
    .sort((a, b) => order.findIndex((c) => c.key === a) - order.findIndex((c) => c.key === b))
    .map((k) => `${label(k)} ${money(d[k]!, cur)}`)
    .join(' · ');
}

/**
 * Day prices, read only: what the item charges and costs on each day type and
 * on each shift, and where each client price comes from.
 */
function DayPrices({ item, supplierRates }: { item: CatalogItem; supplierRates: SupplierRate[] }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const seesCosts = can('costs.view');
  const days = useDayRates(programId);
  const cols = priceColumns(days.data?.dayRates);
  const card = item.active?.dayPrices ?? {};
  const hasAny = Object.keys(card).length > 0 || supplierRates.some((r) => Object.keys(r.dayPrices ?? {}).length > 0);
  if (item.side === 'Cost' && !seesCosts) return null;
  if (!days.data?.dayRates.dayTypes.length && !hasAny) return null;
  const source = (k: string) => (card[k] !== undefined ? 'card' : item.clientDay?.[k] !== undefined ? 'uplift' : 'base');
  const live = supplierRates.filter((r) => r.status !== 'Expired');

  return (
    <div style={{ gridColumn: '1 / -1' }}>
      <h3 className="mini-head">Day prices in use</h3>
      <p className="hint">Labor rows on these days, or on these shifts, use these prices; a row on a shift takes the higher of the day's price and the shift's price. A day with no price on the card or quote uses the base price, plus the program's uplift for that day where one is set.</p>
      <table className="data compact" style={{ maxWidth: 760 }}>
        <thead>
          <tr>
            <th>Day</th>
            {item.side !== 'Cost' && <th className="num">Client price</th>}
            {item.side !== 'Cost' && <th>From</th>}
            {seesCosts && <th className="num">Cost</th>}
            {seesCosts && live.map((r) => <th key={r.id} className="num">{r.supplier}</th>)}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Base</td>
            {item.side !== 'Cost' && <td className="num">{money(item.clientRate, cur)}</td>}
            {item.side !== 'Cost' && <td className="hint">rate</td>}
            {seesCosts && <td className="num">{item.cost ? money(item.cost, cur) : '–'}</td>}
            {seesCosts && live.map((r) => <td key={r.id} className="num">{money(r.rate, cur)}</td>)}
          </tr>
          {cols.map((c) => (
            <tr key={c.key}>
              <td>{c.label}</td>
              {item.side !== 'Cost' && <td className="num">{money(item.clientDay?.[c.key] ?? item.clientRate, cur)}</td>}
              {item.side !== 'Cost' && <td className="hint">{source(c.key)}</td>}
              {seesCosts && <td className="num">{item.cost ? money(item.costDay?.[c.key] ?? item.cost, cur) : '–'}</td>}
              {seesCosts &&
                live.map((r) => (
                  <td key={r.id} className="num">
                    {r.dayPrices?.[c.key] !== undefined ? (
                      money(r.dayPrices[c.key]!, cur)
                    ) : (
                      <span className="hint" title="No day price on this quote: its base price, plus the program's supplier uplift for this day where one is set">
                        –
                      </span>
                    )}
                  </td>
                ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------ supplier rates

function SupplierRates({ items }: { items: CatalogItem[] }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manage = can('catalog.manage');
  const refresh = useRefresh();
  const rates = useQuery({ queryKey: ['supplier-rates', programId], queryFn: () => api<SupplierRate[]>(`/programs/${programId}/supplier-rates`) });
  const [q, setQ] = useState('');
  const [showExpired, setShowExpired] = useState(false);
  const [adding, setAdding] = useState(false);
  const newForm = useDiscardGuard();
  const setStatus = useMutation({
    mutationFn: ({ r, status }: { r: SupplierRate; status: string }) => api(`/programs/${programId}/supplier-rates/${r.id}`, { method: 'PATCH', body: { status, version: r.version } }),
    onSuccess: refresh,
  });
  const qid = useId();
  if (rates.error) return <ErrorBox error={rates.error} />;
  if (!rates.data) return <Skeletons count={1} />;
  const desc = new Map(items.map((i) => [i.id, i.description]));
  const needle = q.trim().toLowerCase();
  const shown = rates.data.filter((r) => (showExpired || r.status !== 'Expired') && (!needle || r.itemCode.toLowerCase().includes(needle) || r.supplier.toLowerCase().includes(needle) || (desc.get(r.itemId) ?? '').toLowerCase().includes(needle)));
  return (
    <section className="card" aria-label="Supplier rates">
      <div className="toolbar">
        <div className="form-field" style={{ flex: '1 1 220px' }}>
          <label htmlFor={qid}>Search</label>
          <input id={qid} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Supplier, code or description" />
        </div>
        <label className="form-check">
          <input type="checkbox" checked={showExpired} onChange={(e) => setShowExpired(e.target.checked)} /> Show expired
        </label>
        {manage && (
          <button type="button" className="btn primary small" style={{ alignSelf: 'end' }} onClick={() => void newForm.guard(() => setAdding(!adding))}>
            {adding ? 'Close' : 'Add supplier rate'}
          </button>
        )}
      </div>
      <UnsavedScope scope={newForm.scope}>{adding && <SupplierRateForm items={items} rates={rates.data} onDone={() => setAdding(false)} />}</UnsavedScope>
      {setStatus.error && <ErrorBox error={setStatus.error} />}
      {!shown.length ? (
        <p className="empty">{rates.data.length ? 'Nothing matches.' : 'No supplier rates yet. Costs use each item’s estimated cost margin until there are.'}</p>
      ) : (
        <div className="table-wrap">
          <table className="data compact" style={{ minWidth: 820 }}>
            <thead>
              <tr>
                <th>Supplier</th>
                <th>Code</th>
                <th>Description</th>
                <th className="num">Rate</th>
                <th>Status</th>
                <th>Reference</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td>{r.supplier}</td>
                  <td className="mono">{r.itemCode}</td>
                  <td>{desc.get(r.itemId) ?? ''}</td>
                  <td className="num">{money(r.rate, cur)}</td>
                  <td>
                    {manage ? (
                      <select className={`field status-select ${STATUS_CHIP[r.status]}`} value={r.status} onChange={(e) => setStatus.mutate({ r, status: e.target.value })} aria-label={`Status of ${r.supplier} rate for ${r.itemCode}`}>
                        {SUPPLIER_RATE_STATUSES.map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    ) : (
                      <span className={`chip ${STATUS_CHIP[r.status]}`}>{r.status}</span>
                    )}
                  </td>
                  <td>{r.reference}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function SupplierRateForm({ items, rates, onDone }: { items: CatalogItem[]; rates: SupplierRate[]; onDone: () => void }) {
  const { programId } = useProgram();
  const refresh = useRefresh();
  const suppliers = useQuery({ queryKey: ['suppliers', programId], queryFn: () => api<Supplier[]>(`/programs/${programId}/suppliers`) });
  const [f, setF] = useState({ supplierId: '', newSupplier: '', itemId: '', status: 'Quoted', rate: '', reference: '', replace: false });
  // A supplier has one live quote for an item: a new one replaces it, and the old one is kept as Expired.
  const live = rates.find((r) => r.supplierId === f.supplierId && r.itemId === f.itemId && r.status !== 'Expired');
  const save = useMutation({
    mutationFn: async () => {
      const supplierId = f.supplierId === 'new' ? (await api<Supplier>(`/programs/${programId}/suppliers`, { method: 'POST', body: { name: f.newSupplier.trim() } })).id : f.supplierId;
      return api(`/programs/${programId}/supplier-rates`, { method: 'POST', body: { supplierId, itemId: f.itemId, status: f.status, rate: Number(f.rate), reference: f.reference.trim(), replace: !!live && f.replace } });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const set = (k: Exclude<keyof typeof f, 'replace'>) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { dirty } = useUnsavedChanges(f);
  const valid = (f.supplierId === 'new' ? f.newSupplier.trim() : f.supplierId) && f.itemId && f.rate.trim() && Number(f.rate) >= 0 && (!live || f.replace);
  return (
    <form
      className="inline-form"
      aria-label="New supplier rate"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <div className="form-grid">
        <F label="Supplier">
          {(id) => (
            <select id={id} value={f.supplierId} onChange={set('supplierId')}>
              <option value="">Choose…</option>
              <option value="new">New supplier…</option>
              {suppliers.data
                ?.filter((s) => !s.retired)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          )}
        </F>
        {f.supplierId === 'new' && <F label="Supplier name">{(id) => <input id={id} value={f.newSupplier} onChange={set('newSupplier')} maxLength={200} />}</F>}
        <F label="Item" wide>
          {(id) => (
            <select id={id} value={f.itemId} onChange={set('itemId')}>
              <option value="">Choose…</option>
              {pickable(items).map((i) => (
                <option key={i.id} value={i.id}>
                  {i.code} · {i.description}
                </option>
              ))}
            </select>
          )}
        </F>
        <F label="Status">
          {(id) => (
            <select id={id} value={f.status} onChange={set('status')}>
              <option>Quoted</option>
              <option>Signed</option>
            </select>
          )}
        </F>
        <F label="Rate">{(id) => <input id={id} inputMode="decimal" value={f.rate} onChange={set('rate')} />}</F>
        <F label="Reference">{(id) => <input id={id} value={f.reference} onChange={set('reference')} maxLength={200} placeholder="Quote or contract number" />}</F>
      </div>
      {live && (
        <label className="form-check" role="note">
          <input type="checkbox" checked={f.replace} onChange={(e) => setF({ ...f, replace: e.target.checked })} /> {live.supplier} already has a live quote for {live.itemCode}. Replace it with this one: the old quote is kept as Expired.
        </label>
      )}
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={!valid || save.isPending}>
          {save.isPending ? 'Saving…' : 'Add supplier rate'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

// ----------------------------------------------------------------- suppliers

/**
 * The program's suppliers: each a record with a name, a description and an
 * address. Their quotes link to the record, so a rename is carried everywhere.
 */
function Suppliers() {
  const { programId, can } = useProgram();
  const manage = can('catalog.manage');
  const refresh = useRefresh();
  const suppliers = useQuery({ queryKey: ['suppliers', programId], queryFn: () => api<Supplier[]>(`/programs/${programId}/suppliers`) });
  const [q, setQ] = useState('');
  const [showRetired, setShowRetired] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const form = useDiscardGuard();
  const retire = useMutation({
    mutationFn: (s: Supplier) => api(`/programs/${programId}/suppliers/${s.id}/retire`, { method: 'POST', body: { retired: !s.retired, version: s.version } }),
    onSuccess: refresh,
  });
  const qid = useId();
  if (suppliers.error) return <ErrorBox error={suppliers.error} />;
  if (!suppliers.data) return <Skeletons count={1} />;
  const needle = q.trim().toLowerCase();
  const retiredCount = suppliers.data.filter((s) => s.retired).length;
  const shown = suppliers.data.filter((s) => (showRetired || !s.retired) && (!needle || [s.name, s.description, s.address].some((v) => v.toLowerCase().includes(needle))));
  return (
    <section className="card" aria-label="Suppliers">
      <div className="card-head">
        <h2>Suppliers</h2>
        <span className="hint">Who the program buys from. Supplier quotes, assignments and purchase orders pick from this list.</span>
      </div>
      <div className="toolbar">
        <div className="form-field" style={{ flex: '1 1 220px' }}>
          <label htmlFor={qid}>Search</label>
          <input id={qid} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, description or address" />
        </div>
        {retiredCount > 0 && (
          <label className="form-check">
            <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired ({retiredCount})
          </label>
        )}
        {manage && (
          <button type="button" className="btn primary small" style={{ alignSelf: 'end' }} onClick={() => void form.guard(() => setOpen(open === 'new' ? null : 'new'))}>
            {open === 'new' ? 'Close' : 'Add supplier'}
          </button>
        )}
      </div>
      <UnsavedScope scope={form.scope}>{open === 'new' && <SupplierForm all={suppliers.data} onDone={() => setOpen(null)} />}</UnsavedScope>
      {retire.error && <ErrorBox error={retire.error} />}
      {!shown.length ? (
        <p className="empty">{suppliers.data.length ? 'Nothing matches.' : 'No suppliers yet. Add them here, or load a supplier rate card on the Imports screen: it adds the supplier it names.'}</p>
      ) : (
        <div className="table-wrap">
          <table className="data compact" style={{ minWidth: 820 }}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Description</th>
                <th>Address</th>
                <th className="num">Quotes</th>
                <th className="num">Assignments</th>
                <th className="num">Purchase orders</th>
                <th>Status</th>
                {manage && <th />}
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => (
                <Fragment key={s.id}>
                  <tr>
                    <td>{s.name}</td>
                    <td>{s.description}</td>
                    <td style={{ whiteSpace: 'pre-line' }}>{s.address}</td>
                    <td className="num">{number(s.quotes)}</td>
                    <td className="num">{number(s.assignments ?? 0)}</td>
                    <td className="num">{number(s.orders)}</td>
                    <td>
                      <span className={`chip ${s.retired ? '' : 'good'}`}>{s.retired ? 'Retired' : 'Active'}</span>
                    </td>
                    {manage && (
                      <td className="nowrap">
                        <button type="button" className="link-button" aria-label={`Edit ${s.name}`} onClick={() => void form.guard(() => (setRemoving(null), setOpen(open === s.id ? null : s.id)))}>
                          Edit
                        </button>{' '}
                        <button type="button" className="link-button" aria-label={`${s.retired ? 'Restore' : 'Retire'} ${s.name}`} disabled={retire.isPending} onClick={() => retire.mutate(s)}>
                          {s.retired ? 'Restore' : 'Retire'}
                        </button>{' '}
                        {s.quotes === 0 && s.orders === 0 && !s.assignments && (
                          <button type="button" className="link-button" aria-label={`Delete ${s.name}`} onClick={() => void form.guard(() => (setOpen(null), setRemoving(removing === s.id ? null : s.id)))}>
                            Delete
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                  {open === s.id && (
                    <tr className="detail-row">
                      <td colSpan={8}>
                        <UnsavedScope scope={form.scope}>
                          <SupplierForm supplier={s} all={suppliers.data} onDone={() => setOpen(null)} />
                        </UnsavedScope>
                      </td>
                    </tr>
                  )}
                  {removing === s.id && (
                    <tr className="detail-row">
                      <td colSpan={8}>
                        <DeleteWithReason
                          what={`supplier ${s.name}`}
                          path={`/programs/${programId}/suppliers/${s.id}`}
                          version={s.version}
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
      <p className="hint" style={{ marginTop: 12 }}>
        A supplier with quotes, assignments or purchase orders cannot be deleted. Retiring it stops it being offered for new quotes, new assignments and new orders, and keeps the ones it has.
      </p>
    </section>
  );
}

/** Add a supplier, or change one. */
function SupplierForm({ supplier, all, onDone }: { supplier?: Supplier; all: Supplier[]; onDone: () => void }) {
  const { programId } = useProgram();
  const refresh = useRefresh();
  const [f, setF] = useState({ name: supplier?.name ?? '', description: supplier?.description ?? '', address: supplier?.address ?? '' });
  const { dirty } = useUnsavedChanges(f);
  const save = useMutation({
    mutationFn: () => {
      const body = { name: f.name.trim(), description: f.description.trim(), address: f.address.trim() };
      return supplier
        ? api(`/programs/${programId}/suppliers/${supplier.id}`, { method: 'PATCH', body: { ...body, version: supplier.version } })
        : api(`/programs/${programId}/suppliers`, { method: 'POST', body });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const key = f.name.trim().toLowerCase();
  const clash = key ? all.find((s) => s.id !== supplier?.id && s.name.trim().toLowerCase() === key) : undefined;
  const valid = !!f.name.trim() && !clash;
  return (
    <form
      className="inline-form"
      aria-label={supplier ? `Edit ${supplier.name}` : 'New supplier'}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <div className="form-grid">
        <F label="Name">{(id) => <input id={id} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={200} autoFocus />}</F>
        <F label="Description" wide>
          {(id) => <input id={id} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={500} placeholder="What they supply" />}
        </F>
        <F label="Address" wide>
          {(id) => <textarea id={id} className="field list-paste" rows={3} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} maxLength={500} />}
        </F>
      </div>
      {clash && <p className="error-text">{clash.retired ? `${clash.name} is already a supplier, retired. Restore it instead.` : `${clash.name} is already a supplier.`}</p>}
      {supplier && f.name.trim() !== supplier.name && !clash && f.name.trim() && <p className="hint">Its {supplier.quotes === 1 ? 'quote follows' : `${supplier.quotes} quotes follow`} the new name.</p>}
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={!valid || save.isPending}>
          {save.isPending ? 'Saving…' : supplier ? 'Save supplier' : 'Add supplier'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

// ------------------------------------------------------------------- history

const KIND_LABEL: Record<string, string> = { import: 'Rate-card import', load: 'Initial load', propose: 'Proposed', adopt: 'Adopted', agreement: 'Agreement status' };

function Changes() {
  const { programId } = useProgram();
  const changes = useQuery({ queryKey: ['rate-changes', programId], queryFn: () => api<RateChange[]>(`/programs/${programId}/rate-changes`) });
  if (changes.error) return <ErrorBox error={changes.error} />;
  if (!changes.data) return <Skeletons count={1} />;
  return (
    <section className="card" aria-label="Change history">
      <div className="card-head">
        <h2>Change history</h2>
        <span className="hint">Every change to client rates, newest first</span>
      </div>
      {!changes.data.length ? (
        <p className="empty">No rate changes yet.</p>
      ) : (
        <table className="data compact">
          <thead>
            <tr>
              <th>When</th>
              <th>Change</th>
              <th className="num">Items</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {changes.data.map((c) => (
              <tr key={c.id}>
                <td>{date(c.createdAt)}</td>
                <td>{KIND_LABEL[c.kind] ?? c.kind}</td>
                <td className="num">{number(c.itemCount)}</td>
                <td>{c.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
