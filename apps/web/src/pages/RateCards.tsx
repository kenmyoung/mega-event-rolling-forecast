// Rate cards: the catalog with client rates (versioned: propose, adopt, mark
// agreed), what each item costs and on what basis, supplier rates, and the
// history of rate changes. Editing needs rates.manage; costs need costs.view.

import { PRICING_MODELS, SUPPLIER_RATE_STATUSES } from '@rolling-forecast/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { api, type CatalogItem, type DayRates, type ClientRateVersion, type RateChange, type Supplier, type SupplierRate } from '../api';
import { DeleteWithReason } from '../components/LineEditing';
import { RentalSetup } from '../components/RentalSetup';
import { rentalSummary } from '../rental-view';
import { useProgram } from '../components/Shell';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, number, pct, rateStatusLabel } from '../format';
import { FORECAST_KEYS, setParam, useDayRates } from '../queries';
import { priceColumns, readDayPrices } from '../day-types-view';
import { disciplines, filterCatalog, proposedChange, type CatalogFilter } from '../rate-cards-view';
import { ratesRoute, type RatesTab } from '../router';

const PRICING_LABEL: Record<string, string> = { Labor: 'Labor (day-type prices)', Rental: 'Rental (hire periods)', Unit: 'Unit (one price per unit)' };
const PRICING_HINT: Record<string, string> = {
  Labor: 'Labor items can take prices for weekends, holidays and overnight, set up under Day types.',
  Rental: 'Rental items are hired by the day: cards can add longer periods (a week, four weeks) and drop-off and pick-up per unit.',
  Unit: 'Unit items charge one price per unit, however long they are used.',
};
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
  const manage = can('rates.manage');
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

function ItemForm({ item, onDone }: { item?: CatalogItem; onDone: () => void }) {
  const { programId, can } = useProgram();
  const refresh = useRefresh();
  const [f, setF] = useState({
    code: item?.code ?? '',
    description: item?.description ?? '',
    discipline: item?.discipline ?? '',
    unit: item?.unit ?? '',
    side: item?.side ?? 'Sell',
    pricing: item?.pricing ?? 'Unit',
    minHireDays: String(item?.minHireDays ?? 0),
    fallbackMarginKey: item?.fallbackMarginKey ?? '',
    rate: '',
  });
  const save = useMutation({
    mutationFn: async () => {
      const body = { description: f.description.trim(), discipline: f.discipline.trim(), unit: f.unit.trim(), side: f.side, pricing: f.pricing, minHireDays: Number(f.minHireDays) || 0, ...(can('costs.view') ? { fallbackMarginKey: f.fallbackMarginKey.trim() } : {}) };
      if (item) return api(`/programs/${programId}/catalog/${item.id}`, { method: 'PATCH', body: { ...body, ...(recoding ? { code: f.code.trim() } : {}), version: item.version } });
      const created = await api<{ id: string }>(`/programs/${programId}/catalog`, { method: 'POST', body: { ...body, code: f.code.trim() } });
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
  const recoding = !!item && !!f.code.trim() && f.code.trim() !== item.code;
  const valid = f.code.trim() && f.unit.trim() && (!f.rate.trim() || Number(f.rate) >= 0);
  return (
    <form
      className="inline-form"
      aria-label={item ? `Edit ${item.code}` : 'New item'}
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
            <select id={id} value={f.pricing} onChange={set('pricing')} aria-describedby={`${id}-hint`}>
              {PRICING_MODELS.map((p) => (
                <option key={p} value={p}>
                  {PRICING_LABEL[p]}
                </option>
              ))}
            </select>
          )}
        </F>
        {f.pricing === 'Rental' && <F label="Minimum hire days">{(id) => <input id={id} type="number" min={0} max={365} value={f.minHireDays} onChange={set('minHireDays')} />}</F>}
        {can('costs.view') && <F label="Fallback margin key">{(id) => <input id={id} value={f.fallbackMarginKey} onChange={set('fallbackMarginKey')} maxLength={64} placeholder="Assumption key" />}</F>}
        {!item && f.side !== 'Cost' && <F label="Client rate (proposed)">{(id) => <input id={id} inputMode="decimal" value={f.rate} onChange={set('rate')} placeholder="Optional" />}</F>}
      </div>
      <p className="hint" role="note">
        {PRICING_HINT[f.pricing as keyof typeof PRICING_HINT]}
        {item && f.pricing !== item.pricing ? ' Prices entered under the old pricing stay in the rate history but stop pricing the forecast.' : ''}
      </p>
      {recoding && (
        <p className="muted" role="note">
          Changing the code from {item.code} to {f.code.trim()} also changes it on every forecast line quantity and Team plan position that uses this item. Snapshots keep the old code.
        </p>
      )}
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={!valid || save.isPending}>
          {save.isPending ? 'Saving…' : item ? 'Save item' : 'Add item'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

function ItemDetail({ item, onClose }: { item: CatalogItem; onClose: () => void }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manage = can('rates.manage');
  const refresh = useRefresh();
  const [mode, setMode] = useState<'view' | 'edit' | 'remove'>('view');
  const days = useDayRates(programId);
  const history = useQuery({ queryKey: ['client-rate-history', programId, item.id], queryFn: () => api<ClientRateVersion[]>(`/programs/${programId}/catalog/${item.id}/client-rates`) });
  const supplier = useQuery({ queryKey: ['supplier-rates', programId], queryFn: () => api<SupplierRate[]>(`/programs/${programId}/supplier-rates`), enabled: can('costs.view') });
  const adoptOne = useMutation({
    mutationFn: () => api(`/programs/${programId}/client-rates/adopt`, { method: 'POST', body: { itemIds: [item.id], note: 'Adopted on the rate cards screen' } }),
    onSuccess: refresh,
  });
  const markOne = useMutation({
    mutationFn: (to: 'Submitted' | 'Agreed') => api(`/programs/${programId}/client-rates/agreement`, { method: 'POST', body: { agreement: to, itemIds: [item.id], note: `Marked ${to} on the rate cards screen` } }),
    onSuccess: refresh,
  });
  if (mode === 'edit') return <ItemForm item={item} onDone={() => setMode('view')} />;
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
  const mine = supplier.data?.filter((s) => s.itemId === item.id) ?? [];
  return (
    <div className="item-detail">
      <div>
        <h3 className="mini-head">Client rate history</h3>
        {history.data?.length ? (
          <table className="data compact">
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
                    {h.lifecycle === 'Active' && ` · ${rateStatusLabel(h.agreement)}`}
                  </td>
                  <td>{date(h.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="hint">{history.isLoading ? 'Loading…' : 'No client rate yet.'}</p>
        )}
        {manage && item.side !== 'Cost' && item.pricing !== 'Rental' && <ClientRateEditor item={item} onAdopt={() => adoptOne.mutate()} adopting={adoptOne.isPending} />}
        {manage && item.active && item.active.agreement !== 'Agreed' && (
          <div className="action-bar" style={{ marginTop: 10 }}>
            <span className="hint">Active rate is {rateStatusLabel(item.active.agreement).toLowerCase()}.</span>
            {item.active.agreement !== 'Submitted' && (
              <button type="button" className="btn small" onClick={() => markOne.mutate('Submitted')} disabled={markOne.isPending}>
                Mark submitted
              </button>
            )}
            <button type="button" className="btn small" onClick={() => markOne.mutate('Agreed')} disabled={markOne.isPending}>
              Mark agreed
            </button>
          </div>
        )}
        {(adoptOne.error || markOne.error) && <ErrorBox error={adoptOne.error ?? markOne.error} />}
      </div>
      {can('costs.view') && (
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
            <dt>Pricing</dt>
            <dd>{item.pricing}</dd>
          </dl>
        </div>
      )}
      {item.pricing === 'Labor' && <DayPrices item={item} supplierRates={mine} />}
      {item.pricing === 'Rental' && <RentalSetup item={item} supplierRates={mine} onAdopt={() => adoptOne.mutate()} adopting={adoptOne.isPending} onSaved={refresh} />}
      {manage && (
        <div className="action-bar" style={{ gridColumn: '1 / -1' }}>
          <button type="button" className="btn small" onClick={() => setMode('edit')}>
            Edit item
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
 * A new client rate, entered in one go: the base price and every day price.
 * It is saved as a proposal; Propose and adopt puts it in the forecast at once.
 * A waiting proposal is shown with its Adopt button, so nothing looks lost.
 */
function ClientRateEditor({ item, onAdopt, adopting }: { item: CatalogItem; onAdopt: () => void; adopting: boolean }) {
  const { programId, program } = useProgram();
  const cur = program?.currency ?? 'USD';
  const refresh = useRefresh();
  const days = useDayRates(programId);
  const cols = priceColumns(days.data?.dayRates);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [startedFrom, setStartedFrom] = useState<Record<string, string>>({});
  useUnsavedChanges(typed, { baseline: startedFrom, enabled: open });
  const from = item.proposed ?? item.active;
  const start = () => {
    const values: Record<string, string> = { base: from ? String(from.rate) : '' };
    for (const c of cols) values[c.key] = from?.dayPrices?.[c.key] === undefined ? '' : String(from.dayPrices[c.key]);
    setTyped(values);
    setStartedFrom(values);
    setOpen(true);
  };
  const base = Number(String(typed.base ?? '').replace(/[\s,$]/g, ''));
  const baseOk = (typed.base ?? '').trim() !== '' && Number.isFinite(base) && base >= 0;
  const { base: _b, ...dayTyped } = typed;
  const read = readDayPrices(dayTyped);
  // What a blank day gives: the program uplift (seen on the rate in use) or the base.
  const activeBase = item.active?.rate ?? 0;
  const blankGives = (k: string) => {
    const ownCard = item.active?.dayPrices?.[k] !== undefined;
    const resolved = item.clientDay?.[k];
    if (!ownCard && resolved !== undefined && activeBase > 0 && baseOk) return `${money((base * resolved) / activeBase, cur)} with uplift`;
    if (ownCard) return 'program uplift, or the base price';
    return baseOk ? `${money(base, cur)} (base)` : 'base price';
  };
  const save = useMutation({
    mutationFn: async (adopt: boolean) => {
      if ('error' in read) throw new Error(read.error);
      await api(`/programs/${programId}/client-rates/proposals`, { method: 'POST', body: { items: [{ itemId: item.id, rate: base, dayPrices: read.prices }], note: adopt ? 'Entered and adopted on the rate cards screen' : 'Proposed on the rate cards screen' } });
      if (adopt) await api(`/programs/${programId}/client-rates/adopt`, { method: 'POST', body: { itemIds: [item.id], note: 'Adopted on the rate cards screen' } });
    },
    onSuccess: async () => {
      setOpen(false);
      await refresh();
    },
  });

  if (!open) {
    return (
      <div className="stack" style={{ marginTop: 10, gap: 8 }}>
        {item.proposed && (
          <div className="callout proposal-callout" role="status">
            <strong>Proposal v{item.proposed.version} is waiting.</strong> The forecast uses {item.active ? `v${item.active.version}` : 'no rate'} until it is adopted: {money(item.proposed.rate, cur)}
            {Object.keys(item.proposed.dayPrices ?? {}).length ? `; ${dayPricesSummary(item.proposed.dayPrices, days.data?.dayRates, cur)}` : ''}.
            <div className="action-bar" style={{ marginTop: 8 }}>
              <button type="button" className="btn primary small" onClick={onAdopt} disabled={adopting}>
                {adopting ? 'Adopting…' : 'Adopt proposal'}
              </button>
            </div>
          </div>
        )}
        <div>
          <button type="button" className="btn small" onClick={start}>
            {item.proposed ? 'Change the proposal' : item.active ? 'New client rate' : 'Add client rate'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="rate-editor"
      aria-label="New client rate"
      onSubmit={(e) => {
        e.preventDefault();
        if (baseOk && !('error' in read)) save.mutate(false);
      }}
    >
      <h4 className="mini-head">{item.proposed ? `Change proposal v${item.proposed.version}` : 'New client rate'}</h4>
      <table className="data compact" style={{ maxWidth: 520 }}>
        <tbody>
          <tr>
            <td>Base price ({cur})</td>
            <td>
              <input className="field num" inputMode="decimal" style={{ width: 120 }} aria-label="Base price" value={typed.base ?? ''} onChange={(e) => setTyped({ ...typed, base: e.target.value })} autoFocus required />
            </td>
            <td className="hint">All other days</td>
          </tr>
          {cols.map((c) => (
            <tr key={c.key}>
              <td>{c.label}</td>
              <td>
                <input className="field num" inputMode="decimal" style={{ width: 120 }} aria-label={`${c.label} price`} value={typed[c.key] ?? ''} onChange={(e) => setTyped({ ...typed, [c.key]: e.target.value })} />
              </td>
              <td className="hint">{(typed[c.key] ?? '').trim() ? 'from the card' : `blank: ${blankGives(c.key)}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="action-bar" style={{ marginTop: 10 }}>
        <button type="button" className="btn primary small" disabled={!baseOk || 'error' in read || save.isPending} onClick={() => save.mutate(true)}>
          {save.isPending ? 'Saving…' : 'Save and use now'}
        </button>
        <button type="submit" className="btn small" disabled={!baseOk || 'error' in read || save.isPending}>
          Save as proposal
        </button>
        <button type="button" className="btn small" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      <p className="hint">
        {'error' in read
          ? read.error
          : 'Save and use now adopts the rate straight away. Save as proposal keeps the current rate in the forecast until someone adopts it. A blank day uses the program uplift, or the base price.'}
      </p>
      {save.error && <ErrorBox error={save.error} />}
    </form>
  );
}

/**
 * Day prices: what the item charges and costs on each day type and on the
 * overnight shift. Card prices are proposed and adopted like the base rate;
 * blanks use the program's uplift, or the base price.
 */
function DayPrices({ item, supplierRates }: { item: CatalogItem; supplierRates: SupplierRate[] }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manage = can('rates.manage');
  const seesCosts = can('costs.view');
  const refresh = useRefresh();
  const days = useDayRates(programId);
  const cols = priceColumns(days.data?.dayRates);
  const card = item.active?.dayPrices ?? {};
  const proposed = item.proposed;
  const [editing, setEditing] = useState<string | null>(null); // a supplier rate id; client rates change in the editor above
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [startedFrom, setStartedFrom] = useState<Record<string, string>>({});
  useUnsavedChanges(typed, { baseline: startedFrom, enabled: !!editing });
  const start = (what: string, from: Record<string, number>) => {
    const values = Object.fromEntries(cols.map((c) => [c.key, from[c.key] === undefined ? '' : String(from[c.key])]));
    setTyped(values);
    setStartedFrom(values);
    setEditing(what);
  };
  const read = readDayPrices(typed);
  const save = useMutation({
    mutationFn: async () => {
      if ('error' in read) throw new Error(read.error);
      const r = supplierRates.find((x) => x.id === editing)!;
      return api(`/programs/${programId}/supplier-rates/${r.id}`, { method: 'PATCH', body: { dayPrices: read.prices, version: r.version } });
    },
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
  });
  const hasAny = Object.keys(card).length > 0 || Object.keys(proposed?.dayPrices ?? {}).length > 0 || supplierRates.some((r) => Object.keys(r.dayPrices ?? {}).length > 0);
  if (item.side === 'Cost' && !seesCosts) return null;
  if (!days.data?.dayRates.dayTypes.length && !hasAny) return null;
  const source = (k: string) => (card[k] !== undefined ? 'card' : item.clientDay?.[k] !== undefined ? 'uplift' : 'base');
  const live = supplierRates.filter((r) => r.status !== 'Expired');

  return (
    <div style={{ gridColumn: '1 / -1' }}>
      <h3 className="mini-head">Day prices</h3>
      <p className="hint">
        Labor rows on these days, or marked Overnight, use these prices. An overnight shift takes the higher of the day's price and the overnight price. Other days use the base price. Where a card or quote has no day price (–), its base price applies, plus the
        program's uplift for that day if one is set in Program setup.
      </p>
      <table className="data compact" style={{ maxWidth: 760 }}>
        <thead>
          <tr>
            <th>Day</th>
            <th className="num">Client price{proposed ? ' in use' : ''}</th>
            <th>From</th>
            {proposed && <th className="num">Proposed v{proposed.version}</th>}
            {seesCosts && <th className="num">Cost</th>}
            {seesCosts && live.map((r) => <th key={r.id} className="num">{r.supplier}</th>)}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Base</td>
            <td className="num">{money(item.clientRate, cur)}</td>
            <td className="hint">rate</td>
            {proposed && <td className="num proposed-cell">{money(proposed.rate, cur)}</td>}
            {seesCosts && <td className="num">{item.cost ? money(item.cost, cur) : '–'}</td>}
            {seesCosts && live.map((r) => <td key={r.id} className="num">{money(r.rate, cur)}</td>)}
          </tr>
          {cols.map((c) => (
            <tr key={c.key}>
              <td>{c.label}</td>
              <td className="num">
                {money(item.clientDay?.[c.key] ?? item.clientRate, cur)}
              </td>
              <td className="hint">{source(c.key)}</td>
              {proposed && (
                <td className="num proposed-cell">
                  {proposed.dayPrices?.[c.key] !== undefined ? (
                    money(proposed.dayPrices[c.key]!, cur)
                  ) : (
                    <span className="hint" title="No day price in the proposal: its base price, plus the program's uplift for this day where one is set">
                      –
                    </span>
                  )}
                </td>
              )}
              {seesCosts && <td className="num">{item.cost ? money(item.costDay?.[c.key] ?? item.cost, cur) : '–'}</td>}
              {seesCosts &&
                live.map((r) => (
                  <td key={r.id} className="num">
                    {editing === r.id ? (
                      <input className="field num" inputMode="decimal" style={{ width: 110 }} aria-label={`${c.label} price from ${r.supplier}`} placeholder="base" value={typed[c.key] ?? ''} onChange={(e) => setTyped({ ...typed, [c.key]: e.target.value })} />
                    ) : r.dayPrices?.[c.key] !== undefined ? (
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
      {manage && seesCosts && live.length > 0 && (
        <div className="action-bar" style={{ marginTop: 10 }}>
          {editing ? (
            <>
              <button type="button" className="btn primary small" disabled={'error' in read || save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? 'Saving…' : 'Save supplier day prices'}
              </button>
              <button type="button" className="btn small" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <span className="hint">{'error' in read ? read.error : 'Leave a price blank to use the program uplift, or the base price.'}</span>
            </>
          ) : (
            <>
              {seesCosts &&
                live.map((r) => (
                  <button key={r.id} type="button" className="btn small" onClick={() => start(r.id, r.dayPrices ?? {})}>
                    Change {r.supplier} day prices
                  </button>
                ))}
            </>
          )}
        </div>
      )}
      {save.error && <ErrorBox error={save.error} />}
    </div>
  );
}

// ------------------------------------------------------------ supplier rates

function SupplierRates({ items }: { items: CatalogItem[] }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manage = can('rates.manage');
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
