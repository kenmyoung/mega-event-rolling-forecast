// The one place to change a catalog item: its details, the client rate's
// prices (base, day prices or rental periods), each supplier quote's prices
// and status, and the client status (not submitted, submitted, agreed). One
// Save makes every change, in order, and the form says beforehand what it
// will do. A changed client price becomes a new rate version, used now or
// kept as a proposal; supplier quotes are changed in place.
//
// Two rights split the form. Maintaining the catalog covers the item's
// details and its supplier quotes; working on client rates covers the client
// prices and status. Someone with one of them sees the whole form and can
// change their part.

import { ITEM_SIDES, PRICING_MODELS, SIDE_LABELS, SUPPLIER_RATE_STATUSES, type ReferenceList } from '@rolling-forecast/domain';
import { useMutation } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { api, type CatalogItem, type PricingModel, type ReferenceItem, type SupplierRate } from '../api';
import { heldPriceKeys, priceColumns } from '../day-types-view';
import { planSave, startDraft, type ClientStatus, type ItemDraft, type PricesDraft, type QuoteStatus } from '../item-edit';
import { useCatalog, useDayRates, useReference } from '../queries';
import { AssumptionSelect, useAssumptionRows } from './AssumptionSelect';
import { RentalFields } from './RentalSetup';
import { useProgram } from './Shell';
import { UnsavedNote, useUnsavedChanges } from './Unsaved';
import { ErrorBox, Skeletons } from './ui';

export const PRICING_LABEL: Record<string, string> = { Labor: 'Labor (day-type prices)', Rental: 'Rental (hire periods)', Unit: 'Per unit (one price per unit)' };
export const SIDE_HINT: Record<string, string> = { Sell: 'Sell (client-priced)', Cost: 'Cost only (component)', Both: 'Both' };

/** The values of a program list a field can pick, by id: the ones not retired, and the one the record already has. */
export function listChoices(items: ReferenceItem[] | undefined, list: ReferenceList, currentId?: string | null): ReferenceItem[] {
  return (items ?? []).filter((r) => r.list === list && (!r.retired || r.id === currentId));
}

/** Picks a value of a program list. An empty list says where its values are added. */
export function ListSelect({ id, items, list, value, onChange, required, disabled, ariaLabel }: { id: string; items: ReferenceItem[] | undefined; list: ReferenceList; value: string; onChange: (id: string) => void; ariaLabel?: string; required?: boolean; disabled?: boolean }) {
  const choices = listChoices(items, list, value);
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} required={required} disabled={disabled} aria-label={ariaLabel}>
      <option value="">{required ? 'Choose…' : 'None'}</option>
      {choices.map((c) => (
        <option key={c.id} value={c.id}>
          {c.value}
          {c.retired ? ' (retired)' : ''}
        </option>
      ))}
    </select>
  );
}
export const PRICING_HINT: Record<string, string> = {
  Labor: 'Labor items can take prices for the program’s day types and shifts, set up under Day types.',
  Rental: 'Rental items are hired by the day: cards can add longer periods (a week, four weeks) and drop-off and pick-up per unit.',
  Unit: 'Per unit items charge one price per unit, however long they are used.',
};
const CLIENT_STATUSES: { value: ClientStatus; label: string }[] = [
  { value: 'Draft', label: 'Draft, not yet submitted' },
  { value: 'Submitted', label: 'Submitted to the client' },
  { value: 'Agreed', label: 'Agreed with the client' },
];

export function ItemEditor({ item, supplierRates, onDone, onSaved }: { item: CatalogItem; supplierRates: SupplierRate[]; onDone: () => void; onSaved: () => Promise<unknown> }) {
  const days = useDayRates(useProgram().programId);
  if (!days.data && days.isLoading) return <Skeletons count={1} />;
  return <Form item={item} supplierRates={supplierRates} onDone={onDone} onSaved={onSaved} dayCols={priceColumns(days.data?.dayRates)} />;
}

function Form({ item, supplierRates, onDone, onSaved, dayCols }: { item: CatalogItem; supplierRates: SupplierRate[]; onDone: () => void; onSaved: () => Promise<unknown>; dayCols: { key: string; label: string }[] }) {
  const { programId, program, can } = useProgram();
  const cur = program?.currency ?? 'USD';
  const costs = can('costs.view');
  const mayDetails = can('catalog.manage');
  const mayRates = can('client_rates.manage');
  const lists = useReference(programId).data;
  const catalog = useCatalog(programId).data;
  const margins = useAssumptionRows(programId, costs);
  // Quotes that were live when the form opened; one set to Expired here stays on screen until saved.
  const [quotes] = useState(() => (costs ? supplierRates.filter((r) => r.status !== 'Expired') : []));
  // Prices held for a retired day type or shift have no column here; they are carried through the save as they are.
  const [start] = useState(() => startDraft(item, quotes, [...new Set([...dayCols.map((c) => c.key), ...heldPriceKeys([item.proposed?.dayPrices ?? item.active?.dayPrices, ...quotes.map((q) => q.dayPrices)])])]));
  const [d, setD] = useState<ItemDraft>(start);
  const { dirty } = useUnsavedChanges(d, { baseline: start });
  const plan = planSave(item, quotes, start, d, { costs, details: mayDetails, clientRates: mayRates });
  const unitName = lists?.find((r) => r.id === d.details.unitId)?.value ?? item.unit;
  // A quantity row and a team position take their shape from the pricing model, so it is fixed while any use the item.
  const pricingFixed = (item.rowUses ?? 0) > 0;
  const parents = (catalog ?? []).filter((i) => i.id !== item.id && (!i.retired || i.id === d.details.parentId) && i.parentId !== item.id);
  const model = d.details.pricing;
  const sellsToClient = d.details.side !== 'Cost';
  const recoding = d.details.code.trim() && d.details.code.trim() !== item.code;

  const save = useMutation({
    mutationFn: async () => {
      if ('error' in plan) throw new Error(plan.error);
      for (const s of plan.steps) {
        if (s.kind === 'item') await api(`/programs/${programId}/catalog/${item.id}`, { method: 'PATCH', body: { ...s.body, version: item.version } });
        if (s.kind === 'supplier') await api(`/programs/${programId}/supplier-rates/${s.id}`, { method: 'PATCH', body: { ...s.body, version: (supplierRates.find((q) => q.id === s.id) ?? quotes.find((q) => q.id === s.id))!.version } });
        if (s.kind === 'propose') await api(`/programs/${programId}/client-rates/proposals`, { method: 'POST', body: { items: [s.body], note: d.useNow ? 'Entered and adopted on the rate cards screen' : 'Proposed on the rate cards screen' } });
        if (s.kind === 'adopt') await api(`/programs/${programId}/client-rates/adopt`, { method: 'POST', body: { itemIds: [item.id], note: 'Adopted on the rate cards screen' } });
        if (s.kind === 'agreement') await api(`/programs/${programId}/client-rates/agreement`, { method: 'POST', body: { agreement: s.agreement, itemIds: [item.id], note: `Marked ${s.agreement} on the rate cards screen` } });
      }
    },
    onSuccess: async () => {
      await onSaved();
      onDone();
    },
    // Some saves may have gone through: reload so a retry starts from the latest versions.
    onError: () => void onSaved(),
  });

  const setDetails = (k: keyof ItemDraft['details']) => (e: { target: { value: string } }) => setD({ ...d, details: { ...d.details, [k]: e.target.value } });
  const setClient = (c: PricesDraft) => setD({ ...d, client: c });
  const setQuote = (id: string, q: Partial<PricesDraft & { status: QuoteStatus }>) => setD({ ...d, suppliers: { ...d.suppliers, [id]: { ...d.suppliers[id]!, ...q } } });
  const quoteStatus = (r: SupplierRate) => (
    <select className="field status-select" aria-label={`Status of the ${r.supplier} quote`} value={d.suppliers[r.id]!.status} disabled={!mayDetails} onChange={(e) => setQuote(r.id, { status: e.target.value as QuoteStatus })}>
      {SUPPLIER_RATE_STATUSES.map((s) => (
        <option key={s}>{s}</option>
      ))}
    </select>
  );
  const canSave = !('error' in plan) && plan.steps.length > 0 && !save.isPending;

  return (
    <form
      className="item-editor"
      aria-label={`Edit ${item.code}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) save.mutate();
      }}
    >
      <fieldset className="sub-fieldset" disabled={!mayDetails}>
        <legend>Item</legend>
        {!mayDetails && (
          <p className="hint" role="note">
            Item details and supplier quotes are changed by people who maintain the catalog. You can change the client prices and status below.
          </p>
        )}
        <div className="form-grid">
          <F label="Code">{(id) => <input id={id} value={d.details.code} onChange={setDetails('code')} required maxLength={64} />}</F>
          <F label="Description" wide>
            {(id) => <input id={id} value={d.details.description} onChange={setDetails('description')} required maxLength={500} />}
          </F>
          <F label="Discipline">{(id) => <ListSelect id={id} items={lists} list="discipline" value={d.details.disciplineId} onChange={(v) => setD({ ...d, details: { ...d.details, disciplineId: v } })} />}</F>
          <F label="Unit">{(id) => <ListSelect id={id} items={lists} list="unit" value={d.details.unitId} onChange={(v) => setD({ ...d, details: { ...d.details, unitId: v } })} required />}</F>
          <F label="Side">
            {(id) => (
              <select id={id} value={d.details.side} onChange={setDetails('side')}>
                {ITEM_SIDES.map((x) => (
                  <option key={x} value={x}>
                    {SIDE_HINT[x] ?? SIDE_LABELS[x]}
                  </option>
                ))}
              </select>
            )}
          </F>
          <F label="Pricing model">
            {(id) => (
              <select id={id} value={model} disabled={pricingFixed} onChange={(e) => setD({ ...d, details: { ...d.details, pricing: e.target.value as PricingModel } })}>
                {PRICING_MODELS.map((p) => (
                  <option key={p} value={p}>
                    {PRICING_LABEL[p]}
                  </option>
                ))}
              </select>
            )}
          </F>
          {model === 'Rental' && <F label="Minimum hire days">{(id) => <input id={id} type="number" min={0} max={365} value={d.details.minHireDays} onChange={setDetails('minHireDays')} />}</F>}
          {costs && (
            <F label="Estimated cost margin">
              {(id) => <AssumptionSelect id={id} rows={margins} use="fallbackMargin" value={d.details.fallbackMarginKey} onChange={(k) => setD({ ...d, details: { ...d.details, fallbackMarginKey: k } })} />}
            </F>
          )}
          <F label="Variant of">
            {(id) => (
              <select id={id} value={d.details.parentId} onChange={setDetails('parentId')}>
                <option value="">Not a variant</option>
                {parents.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.code} · {i.description}
                  </option>
                ))}
              </select>
            )}
          </F>
          {d.details.parentId && <F label="Variant name">{(id) => <input id={id} value={d.details.variant} onChange={setDetails('variant')} maxLength={100} placeholder="For example: Eco" />}</F>}
        </div>
        {pricingFixed && (
          <p className="hint" role="note">
            The pricing model is fixed while {item.rowUses === 1 ? 'a quantity row or team position uses' : `${item.rowUses} quantity rows and team positions use`} this item, because each takes its shape from it. Add a new item to price it another way.
          </p>
        )}
        <p className="hint" role="note">
          {PRICING_HINT[model]}
          {model !== item.pricing ? ' Prices entered under the old pricing stay in the rate history but stop pricing the forecast.' : ''}
        </p>
        {recoding && (
          <p className="muted" role="note">
            Changing the code from {item.code} to {d.details.code.trim()} also changes it on every forecast line quantity and Team plan position that uses this item. Snapshots keep the old code.
          </p>
        )}
      </fieldset>

      <fieldset className="sub-fieldset">
        <legend>Prices</legend>
        {model === 'Rental' ? (
          <div className="rental-grid">
            {sellsToClient && (
              <fieldset className="bare-fieldset" disabled={!mayRates}>
                <RentalFields heading="Client price" d={d.client.rental} onChange={(rental) => setClient({ ...d.client, rental })} itemMinHire={Number(d.details.minHireDays) || 0} />
              </fieldset>
            )}
            {quotes.map((r) => (
              <fieldset key={r.id} className="bare-fieldset" disabled={!mayDetails}>
                <RentalFields heading={`${r.supplier} quote`} status={quoteStatus(r)} d={d.suppliers[r.id]!.rental} onChange={(rental) => setQuote(r.id, { rental })} itemMinHire={Number(d.details.minHireDays) || 0} />
              </fieldset>
            ))}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data compact price-edit">
              <thead>
                <tr>
                  <th>{model === 'Labor' ? 'Day' : 'Price'}</th>
                  {sellsToClient && <th className="num">Client ({cur})</th>}
                  {quotes.map((r) => (
                    <th key={r.id} className="num">
                      <div className="quote-head">
                        <span>{r.supplier}</span>
                        {quoteStatus(r)}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <PriceRow label={model === 'Labor' ? 'Base (all other days)' : `Per ${unitName || 'unit'}`} field="base" d={d} quotes={quotes} sellsToClient={sellsToClient} setClient={setClient} setQuote={setQuote} lock={{ client: !mayRates, quotes: !mayDetails }} />
                {model === 'Labor' && dayCols.map((c) => <PriceRow key={c.key} label={c.label} field={c.key} d={d} quotes={quotes} sellsToClient={sellsToClient} setClient={setClient} setQuote={setQuote} lock={{ client: !mayRates, quotes: !mayDetails }} />)}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">
          {model === 'Labor'
            ? `Leave a day blank to use the base price, plus the program's uplift for that day where one is set.${dayCols.length ? '' : ' Prices for weekends, holidays and other shifts appear here once day types or shifts are set up in Program setup.'} `
            : ''}
          {costs && !quotes.length ? 'No supplier quote yet: add one on the Supplier rates tab.' : ''}
          {sellsToClient && !mayRates ? ' Client prices and status are changed by people who work on client rates.' : ''}
        </p>
      </fieldset>

      {sellsToClient && (
        <fieldset className="sub-fieldset" disabled={!mayRates}>
          <legend>Client rate</legend>
          {item.proposed && (
            <p className="callout proposal-callout" role="note">
              Proposal v{item.proposed.version} is waiting, and its prices are shown above. The forecast uses {item.active ? `v${item.active.version}` : 'no rate'} until it is adopted.
            </p>
          )}
          <div className="choice-row" role="radiogroup" aria-label="Client status">
            <span className="choice-label">Status</span>
            {CLIENT_STATUSES.map((s) => (
              <label key={s.value} className="form-check">
                <input type="radio" name={`status-${item.id}`} checked={d.status === s.value} onChange={() => setD({ ...d, status: s.value })} /> {s.label}
              </label>
            ))}
          </div>
          {!('error' in plan) && plan.asksWhen && (
            <div className="choice-row" role="radiogroup" aria-label="When to use the new rate">
              <span className="choice-label">{item.proposed ? 'Proposal' : 'New rate'}</span>
              <label className="form-check">
                <input type="radio" name={`when-${item.id}`} checked={d.useNow} onChange={() => setD({ ...d, useNow: true })} /> Use in the forecast now
              </label>
              <label className="form-check">
                <input type="radio" name={`when-${item.id}`} checked={!d.useNow} onChange={() => setD({ ...d, useNow: false })} /> {item.proposed ? 'Keep waiting' : 'Save as a proposal to adopt later'}
              </label>
            </div>
          )}
        </fieldset>
      )}

      <div className="save-summary" aria-live="polite">
        {'error' in plan ? (
          <p className="error-text">{plan.error}</p>
        ) : plan.words.length ? (
          <>
            <strong>Saving will:</strong>
            <ul>
              {plan.words.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </>
        ) : (
          <p className="hint">No changes yet.</p>
        )}
      </div>
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={!canSave}>
          {save.isPending ? 'Saving…' : 'Save changes'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

function PriceRow({
  label,
  field,
  d,
  quotes,
  sellsToClient,
  setClient,
  setQuote,
  lock,
}: {
  label: string;
  /** 'base' or a day type key. */
  field: string;
  d: ItemDraft;
  quotes: SupplierRate[];
  sellsToClient: boolean;
  setClient: (c: PricesDraft) => void;
  setQuote: (id: string, q: Partial<PricesDraft>) => void;
  /** The parts this person's rights do not cover. */
  lock: { client: boolean; quotes: boolean };
}) {
  const get = (p: PricesDraft) => (field === 'base' ? p.base : (p.days[field] ?? ''));
  const put = (p: PricesDraft, v: string): Partial<PricesDraft> => (field === 'base' ? { base: v } : { days: { ...p.days, [field]: v } });
  return (
    <tr>
      <td>{label}</td>
      {sellsToClient && (
        <td className="num">
          <input className="field num" inputMode="decimal" style={{ width: 120 }} aria-label={`Client ${label} price`} placeholder={field === 'base' ? '' : 'base'} disabled={lock.client} value={get(d.client)} onChange={(e) => setClient({ ...d.client, ...put(d.client, e.target.value) })} />
        </td>
      )}
      {quotes.map((r) => {
        const q = d.suppliers[r.id]!;
        return (
          <td key={r.id} className="num">
            <input className="field num" inputMode="decimal" style={{ width: 120 }} aria-label={`${r.supplier} ${label} price`} placeholder={field === 'base' ? '' : 'base'} disabled={lock.quotes} value={get(q)} onChange={(e) => setQuote(r.id, put(q, e.target.value))} />
          </td>
        );
      })}
    </tr>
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
