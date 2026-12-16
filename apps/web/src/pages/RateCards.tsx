// Rate cards: the catalog with client rates (versioned: propose, adopt, mark
// agreed), what each item costs and on what basis, supplier rates, and the
// history of rate changes. Editing items and their rates here needs both
// catalog.manage and client_rates.manage; supplier rates need catalog.manage;
// costs need costs.view. The API checks each right on its own.

import { PRICING_MODELS, SUPPLIER_RATE_STATUSES } from '@rolling-forecast/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { api, type CatalogItem, type DayRates, type ClientRateVersion, type RateChange, type Supplier, type SupplierRate } from '../api';
import { AssumptionSelect, useAssumptionRows } from '../components/AssumptionSelect';
import { DeleteWithReason } from '../components/LineEditing';
import { ItemEditor, PRICING_HINT, PRICING_LABEL } from '../components/ItemEditor';
import { RentalView } from '../components/RentalSetup';
import { rentalSummary } from '../rental-view';
import { useProgram } from '../components/Shell';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, number, pct, rateStatusLabel } from '../format';
import { FORECAST_KEYS, setParam, useDayRates } from '../queries';
import { priceColumns } from '../day-types-view';
import { disciplines, filterCatalog, proposedChange, type CatalogFilter } from '../rate-cards-view';
import { ratesRoute, type RatesTab } from '../router';

const AGREEMENT_CHIP: Record<string, string> = { Agreed: 'good', Submitted: 'blue', Proposed: '', None: 'risk' };
const STATUS_CHIP: Record<string, string> = { Signed: 'good', Quoted: 'blue', Expired: '' };
const RATE_KEYS = ['catalog', 'supplier-rates', 'rate-changes', 'client-rate-history', 'team', 'team-staffing', ...FORECAST_KEYS];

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
    ...(costs ? [{ key: 'suppliers' as const, label: 'Supplier rates' }] : []),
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
      <div className="tabs" role="tablist" aria-label="Rate cards" style={{ maxWidth: 620 }}>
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
  const manage = can('catalog.manage') && can('client_rates.manage');
  const costs = can('costs.view');
  const refresh = useRefresh();
  const [q, setQ] = useState('');
  const [discipline, setDiscipline] = useState('');
  const [pricing, setPricing] = useState('');
  const [filter, setFilter] = useState<CatalogFilter>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const openRow = useDiscardGuard();
  const newForm = useDiscardGuard();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const shown = filterCatalog(items, { q, discipline, pricing, filter, only });
  const proposals = items.filter((i) => i.proposed);
  const attention = items.filter((i) => i.check && i.check !== 'OK').length;
  const unpriced = items.filter((i) => i.side !== 'Cost' && !i.active).length;
  const agreed = items.filter((i) => i.active?.agreement === 'Agreed').length;
  const priced = items.filter((i) => i.active).length;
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
        <Kpi label="Items" value={number(items.length)} small />
        <Kpi label="Client rates agreed" value={priced ? pct(agreed / priced, 0) : '–'} note={`${number(agreed)} of ${number(priced)} priced items`} small />
        <Kpi label="Proposals waiting" value={number(proposals.length)} note="Adopt to use them in the forecast" small />
        <Kpi label={costs ? 'Need attention' : 'Not priced yet'} value={number(costs ? attention : unpriced)} note={costs ? 'Margin or cost checks' : 'No client rate'} small />
      </section>

      <section className="card" aria-label="Catalog">
        {only && (
          <div className="notice" role="status" style={{ marginBottom: 12 }}>
            <span>
              Showing the {number(only.length)} item{only.length === 1 ? '' : 's'} the forecast uses that {only.length === 1 ? 'is' : 'are'} still costed on a fallback target margin. Add a supplier rate to firm up the cost.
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
                <option key={p}>{p}</option>
              ))}
            </select>
          </div>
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

        {manage && (
          <div className="action-bar" style={{ margin: '12px 0' }}>
            <button type="button" className="btn small" onClick={() => void newForm.guard(() => setAdding(!adding))}>
              {adding ? 'Close new item' : 'Add item'}
            </button>
            {proposals.length > 0 && (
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
                  {manage && (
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
                        {manage && (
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
                        </td>
                        <td>{i.unit}</td>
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
                          <td colSpan={manage ? (costs ? 11 : 7) : costs ? 10 : 6}>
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
  const [f, setF] = useState({ code: '', description: '', discipline: '', unit: '', side: 'Sell', pricing: 'Unit', minHireDays: '0', fallbackMarginKey: '', rate: '' });
  const margins = useAssumptionRows(programId, can('costs.view'));
  const save = useMutation({
    mutationFn: async () => {
      const body = { code: f.code.trim(), description: f.description.trim(), discipline: f.discipline.trim(), unit: f.unit.trim(), side: f.side, pricing: f.pricing, minHireDays: Number(f.minHireDays) || 0, ...(can('costs.view') ? { fallbackMarginKey: f.fallbackMarginKey.trim() } : {}) };
      const created = await api<{ id: string }>(`/programs/${programId}/catalog`, { method: 'POST', body });
      // A first rate for a new item is a proposal, adopted like any other.
      if (f.rate.trim() && f.side !== 'Cost') await api(`/programs/${programId}/client-rates/proposals`, { method: 'POST', body: { items: [{ itemId: created.id, rate: Number(f.rate) }], note: 'First rate for a new item' } });
      return created;
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { dirty } = useUnsavedChanges(f);
  const valid = f.code.trim() && f.unit.trim() && (!f.rate.trim() || Number(f.rate) >= 0);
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
          {(id) => <input id={id} value={f.description} onChange={set('description')} maxLength={500} />}
        </F>
        <F label="Discipline">{(id) => <input id={id} value={f.discipline} onChange={set('discipline')} maxLength={100} />}</F>
        <F label="Unit">{(id) => <input id={id} value={f.unit} onChange={set('unit')} required maxLength={40} />}</F>
        <F label="Side">
          {(id) => (
            <select id={id} value={f.side} onChange={set('side')}>
              <option value="Sell">Sell (client-priced)</option>
              <option value="Cost">Cost only (component)</option>
              <option value="Both">Both</option>
            </select>
          )}
        </F>
        <F label="Pricing">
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
          <F label="Fallback margin">
            {(id) => <AssumptionSelect id={id} rows={margins} use="fallbackMargin" value={f.fallbackMarginKey} onChange={(k) => setF({ ...f, fallbackMarginKey: k })} />}
          </F>
        )}
        {f.side !== 'Cost' && <F label="Client rate (proposed)">{(id) => <input id={id} inputMode="decimal" value={f.rate} onChange={set('rate')} placeholder="Optional" />}</F>}
      </div>
      <p className="hint" role="note">
        {PRICING_HINT[f.pricing]} Day prices, hire periods and supplier quotes are added from the item once it exists.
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

/**
 * An open catalog row. Read only: the client rate in use and its status, the
 * prices by day or hire period beside each supplier quote, and the history.
 * Edit opens one form for the item's details, every price and the status.
 */
function ItemDetail({ item, onClose }: { item: CatalogItem; onClose: () => void }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manage = can('catalog.manage') && can('client_rates.manage');
  const costs = can('costs.view');
  const refresh = useRefresh();
  const [mode, setMode] = useState<'view' | 'edit' | 'remove'>('view');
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
          <dt>Pricing</dt>
          <dd>{item.pricing}</dd>
        </div>
        {item.discipline && (
          <div>
            <dt>Discipline</dt>
            <dd>{item.discipline}</dd>
          </div>
        )}
        <div>
          <dt>Side</dt>
          <dd>{item.side === 'Cost' ? 'Cost only' : item.side}</dd>
        </div>
        {item.pricing === 'Rental' && (
          <div>
            <dt>Minimum hire</dt>
            <dd>{item.minHireDays ? `${item.minHireDays} days` : 'None'}</dd>
          </div>
        )}
        {costs && (
          <div>
            <dt>Fallback margin</dt>
            <dd>{item.fallbackMarginKey || '–'}</dd>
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
                  {s.share < 1 && ` for ${pct(s.share, 0)} of volume`}
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">None. Cost falls back to {item.fallbackMarginKey ? `the ${item.fallbackMarginKey} margin` : 'the fallback margin'}.</p>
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
            Edit item and rates
          </button>
          <button type="button" className="btn small" onClick={() => setMode('remove')}>
            Remove item
          </button>
        </div>
      )}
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
 * on the overnight shift, and where each client price comes from.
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
      <p className="hint">Labor rows on these days, or marked Overnight, use these prices; an overnight shift takes the higher of the day's price and the overnight price. A day with no price on the card or quote uses the base price, plus the program's uplift for that day where one is set.</p>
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
      <UnsavedScope scope={newForm.scope}>{adding && <SupplierRateForm items={items} onDone={() => setAdding(false)} />}</UnsavedScope>
      {setStatus.error && <ErrorBox error={setStatus.error} />}
      {!shown.length ? (
        <p className="empty">{rates.data.length ? 'Nothing matches.' : 'No supplier rates yet. Costs use fallback margins until there are.'}</p>
      ) : (
        <div className="table-wrap">
          <table className="data compact" style={{ minWidth: 820 }}>
            <thead>
              <tr>
                <th>Supplier</th>
                <th>Code</th>
                <th>Description</th>
                <th className="num">Rate</th>
                <th className="num">Share</th>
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
                  <td className="num">{pct(r.share, 0)}</td>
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

function SupplierRateForm({ items, onDone }: { items: CatalogItem[]; onDone: () => void }) {
  const { programId } = useProgram();
  const refresh = useRefresh();
  const suppliers = useQuery({ queryKey: ['suppliers', programId], queryFn: () => api<Supplier[]>(`/programs/${programId}/suppliers`) });
  const [f, setF] = useState({ supplierId: '', newSupplier: '', itemId: '', status: 'Quoted', rate: '', share: '100', reference: '' });
  const save = useMutation({
    mutationFn: async () => {
      const supplierId = f.supplierId === 'new' ? (await api<Supplier>(`/programs/${programId}/suppliers`, { method: 'POST', body: { name: f.newSupplier.trim() } })).id : f.supplierId;
      return api(`/programs/${programId}/supplier-rates`, { method: 'POST', body: { supplierId, itemId: f.itemId, status: f.status, rate: Number(f.rate), share: Number(f.share) / 100, reference: f.reference.trim() } });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { dirty } = useUnsavedChanges(f);
  const valid = (f.supplierId === 'new' ? f.newSupplier.trim() : f.supplierId) && f.itemId && f.rate.trim() && Number(f.rate) >= 0 && Number(f.share) > 0 && Number(f.share) <= 100;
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
              {suppliers.data?.map((s) => (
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
              {items.map((i) => (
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
        <F label="Share of volume (%)">{(id) => <input id={id} inputMode="decimal" value={f.share} onChange={set('share')} />}</F>
        <F label="Reference">{(id) => <input id={id} value={f.reference} onChange={set('reference')} maxLength={200} placeholder="Quote or contract number" />}</F>
      </div>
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
