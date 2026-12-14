// Rental setup on an item: the client card's hire periods and per-unit
// drop-off and pick-up beside each supplier quote's, as the forecast uses them.
// Client changes go through a proposal (or are used at once); supplier quotes
// are changed in place. Period names and lengths come from each card or quote.

import { useMutation } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api, type CatalogItem, type RentalTerms, type SupplierRate } from '../api';
import { money, rateStatusLabel } from '../format';
import { draftFrom, nextPeriod, readRental, rentalSummary, type RentalDraft } from '../rental-view';
import { useProgram } from './Shell';
import { useUnsavedChanges } from './Unsaved';
import { ErrorBox } from './ui';

const STATUS_CHIP: Record<string, string> = { Signed: 'good', Quoted: 'blue', Expired: '' };

export function RentalSetup({
  item,
  supplierRates,
  onAdopt,
  adopting,
  onSaved,
}: {
  item: CatalogItem;
  supplierRates: SupplierRate[];
  onAdopt: () => void;
  adopting: boolean;
  onSaved: () => Promise<unknown>;
}) {
  const { can, program } = useProgram();
  const cur = program?.currency ?? 'USD';
  const manage = can('rates.manage');
  const seesCosts = can('costs.view');
  const [editing, setEditing] = useState<string | null>(null); // 'client' or a supplier rate id
  const live = supplierRates.filter((r) => r.status !== 'Expired');
  const done = async () => {
    setEditing(null);
    await onSaved();
  };

  return (
    <div style={{ gridColumn: '1 / -1' }}>
      <h3 className="mini-head">Rental periods and charges</h3>
      <p className="hint">
        Each unit's hire is priced at the cheapest mix of the periods on offer, after the minimum hire. Drop-off and pick-up are charged once per unit. Client and supplier are priced separately, so their periods need not match.
      </p>
      <div className="rental-grid">
        {item.side !== 'Cost' &&
          (editing === 'client' ? (
            <RentalEditor
              title={item.proposed ? `Change proposal v${item.proposed.version}` : 'New client rate'}
              from={item.proposed ?? item.active}
              itemMinHire={item.minHireDays}
              onCancel={() => setEditing(null)}
              item={item}
              onDone={done}
            />
          ) : (
            <RentalSide
              heading="Client price"
              status={item.active ? `In use, ${rateStatusLabel(item.active.agreement).toLowerCase()}` : 'No rate yet'}
              rate={item.active?.rate ?? 0}
              rental={item.active?.rental}
              itemMinHire={item.minHireDays}
              empty="No client rate yet."
              action={manage ? { label: item.proposed ? 'Change the proposal' : item.active ? 'New client rate' : 'Add client rate', onClick: () => setEditing('client') } : undefined}
            >
              {item.proposed && (
                <div className="callout proposal-callout" role="status" style={{ marginTop: 8 }}>
                  <strong>Proposal v{item.proposed.version} is waiting:</strong> {rentalSummary(item.proposed.rate, item.proposed.rental, cur) || 'no prices'}. The forecast uses {item.active ? `v${item.active.version}` : 'no rate'} until it is adopted.
                  {manage && (
                    <div className="action-bar" style={{ marginTop: 8 }}>
                      <button type="button" className="btn primary small" onClick={onAdopt} disabled={adopting}>
                        {adopting ? 'Adopting…' : 'Adopt proposal'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </RentalSide>
          ))}
        {seesCosts &&
          (live.length ? (
            live.map((r) =>
              editing === r.id ? (
                <RentalEditor key={r.id} title={`${r.supplier} quote`} from={r} itemMinHire={item.minHireDays} supplier={r} item={item} onCancel={() => setEditing(null)} onDone={done} />
              ) : (
                <RentalSide
                  key={r.id}
                  heading="Supplier cost"
                  status={`${r.status}, ${r.supplier}${r.share < 1 ? `, ${Math.round(r.share * 100)}% of volume` : ''}`}
                  statusChip={STATUS_CHIP[r.status]}
                  rate={r.rate}
                  rental={r.rental}
                  itemMinHire={item.minHireDays}
                  empty=""
                  action={manage ? { label: 'Edit quote', onClick: () => setEditing(r.id) } : undefined}
                />
              ),
            )
          ) : (
            <div className="rental-side">
              <h4 className="mini-head">Supplier cost</h4>
              <p className="hint">No supplier quote. Cost falls back to {item.fallbackMarginKey ? `the ${item.fallbackMarginKey} margin` : 'the fallback margin'} on the client's hire price. Add a quote on the Supplier rates tab.</p>
            </div>
          ))}
      </div>
    </div>
  );
}

function RentalSide({
  heading,
  status,
  statusChip,
  rate,
  rental,
  itemMinHire,
  empty,
  action,
  children,
}: {
  heading: string;
  status: string;
  statusChip?: string;
  rate: number;
  rental: RentalTerms | undefined;
  itemMinHire: number;
  empty: string;
  action?: { label: string; onClick: () => void };
  children?: ReactNode;
}) {
  const { program } = useProgram();
  const cur = program?.currency ?? 'USD';
  const periods = [...(rate > 0 ? [{ name: 'Day', days: 1, price: rate }] : []), ...[...(rental?.periods ?? [])].sort((a, b) => a.days - b.days)];
  const minHire = rental?.minHireDays ?? itemMinHire;
  return (
    <div className="rental-side">
      <div className="rental-side-head">
        <h4 className="mini-head">{heading}</h4>
        <span className={statusChip !== undefined ? `chip ${statusChip}` : 'hint'}>{status}</span>
      </div>
      {periods.length ? (
        <table className="data compact">
          <thead>
            <tr>
              <th>Period</th>
              <th className="num">Length</th>
              <th className="num">Price</th>
            </tr>
          </thead>
          <tbody>
            {periods.map((p) => (
              <tr key={p.days}>
                <td>{p.name}</td>
                <td className="num">{p.days === 1 ? '1 day' : `${p.days} days`}</td>
                <td className="num">{money(p.price, cur, { compact: false })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        empty && <p className="hint">{empty}</p>
      )}
      <dl className="facts" style={{ marginTop: 8 }}>
        <dt>Drop-off</dt>
        <dd>{rental?.dropOff !== undefined ? `${money(rental.dropOff, cur, { compact: false })} per unit` : 'None'}</dd>
        <dt>Pick-up</dt>
        <dd>{rental?.pickUp !== undefined ? `${money(rental.pickUp, cur, { compact: false })} per unit` : 'None'}</dd>
        <dt>Minimum hire</dt>
        <dd>
          {minHire ? `${minHire} days` : 'None'}
          {rental?.minHireDays === undefined && minHire ? <span className="hint"> (item)</span> : null}
        </dd>
      </dl>
      {children}
      {action && (
        <div className="action-bar" style={{ marginTop: 10 }}>
          <button type="button" className="btn small" onClick={action.onClick}>
            {action.label}
          </button>
        </div>
      )}
    </div>
  );
}

/** One form for a rate's day price, its periods and its charges. */
function RentalEditor({
  title,
  from,
  itemMinHire,
  item,
  supplier,
  onCancel,
  onDone,
}: {
  title: string;
  from: { rate: number; rental?: RentalTerms } | null;
  itemMinHire: number;
  item: CatalogItem;
  supplier?: SupplierRate;
  onCancel: () => void;
  onDone: () => Promise<void>;
}) {
  const { programId, program } = useProgram();
  const cur = program?.currency ?? 'USD';
  const [start] = useState<RentalDraft>(() => {
    const d = draftFrom(from?.rate, from?.rental);
    return d.periods.length || d.day ? d : { ...d, periods: [nextPeriod([])] };
  });
  const [d, setD] = useState<RentalDraft>(start);
  useUnsavedChanges(d, { baseline: start });
  const read = readRental(d);
  const save = useMutation({
    mutationFn: async (adopt: boolean) => {
      if ('error' in read) throw new Error(read.error);
      if (supplier) {
        return api(`/programs/${programId}/supplier-rates/${supplier.id}`, { method: 'PATCH', body: { rate: read.rate, rental: read.rental, version: supplier.version } });
      }
      await api(`/programs/${programId}/client-rates/proposals`, {
        method: 'POST',
        body: { items: [{ itemId: item.id, rate: read.rate, rental: read.rental }], note: adopt ? 'Entered and adopted on the rate cards screen' : 'Proposed on the rate cards screen' },
      });
      if (adopt) await api(`/programs/${programId}/client-rates/adopt`, { method: 'POST', body: { itemIds: [item.id], note: 'Adopted on the rate cards screen' } });
    },
    onSuccess: onDone,
  });
  const setPeriod = (i: number, k: 'name' | 'days' | 'price', v: string) => setD({ ...d, periods: d.periods.map((p, j) => (j === i ? { ...p, [k]: v } : p)) });
  const ok = !('error' in read);

  return (
    <form
      className="rate-editor rental-side"
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) save.mutate(false);
      }}
    >
      <h4 className="mini-head">{title}</h4>
      <table className="data compact">
        <thead>
          <tr>
            <th>Period</th>
            <th className="num">Days</th>
            <th className="num">Price ({cur})</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Day</td>
            <td className="num">1</td>
            <td className="num">
              <input className="field num" inputMode="decimal" style={{ width: 110 }} aria-label="Day price" placeholder="none" value={d.day} onChange={(e) => setD({ ...d, day: e.target.value })} autoFocus />
            </td>
            <td />
          </tr>
          {d.periods.map((p, i) => (
            <tr key={i}>
              <td>
                <input className="field" style={{ width: 110 }} aria-label={`Period ${i + 1} name`} value={p.name} onChange={(e) => setPeriod(i, 'name', e.target.value)} maxLength={40} />
              </td>
              <td className="num">
                <input className="field num" inputMode="numeric" style={{ width: 64 }} aria-label={`Period ${i + 1} days`} value={p.days} onChange={(e) => setPeriod(i, 'days', e.target.value)} />
              </td>
              <td className="num">
                <input className="field num" inputMode="decimal" style={{ width: 110 }} aria-label={`${p.name || `Period ${i + 1}`} price`} value={p.price} onChange={(e) => setPeriod(i, 'price', e.target.value)} />
              </td>
              <td>
                <button type="button" className="btn small" aria-label={`Remove ${p.name || 'period'}`} onClick={() => setD({ ...d, periods: d.periods.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {d.periods.length < 12 && (
        <button type="button" className="btn small" style={{ marginTop: 6 }} onClick={() => setD({ ...d, periods: [...d.periods, nextPeriod(d.periods)] })}>
          Add period
        </button>
      )}
      <div className="form-grid" style={{ marginTop: 10 }}>
        <label className="form-field">
          <span>Drop-off per unit</span>
          <input className="field num" inputMode="decimal" value={d.dropOff} placeholder="none" onChange={(e) => setD({ ...d, dropOff: e.target.value })} />
        </label>
        <label className="form-field">
          <span>Pick-up per unit</span>
          <input className="field num" inputMode="decimal" value={d.pickUp} placeholder="none" onChange={(e) => setD({ ...d, pickUp: e.target.value })} />
        </label>
        <label className="form-field">
          <span>Minimum hire (days)</span>
          <input className="field num" inputMode="numeric" value={d.minHire} placeholder={itemMinHire ? `${itemMinHire} (item)` : 'none'} onChange={(e) => setD({ ...d, minHire: e.target.value })} />
        </label>
      </div>
      <div className="action-bar" style={{ marginTop: 10 }}>
        {supplier ? (
          <button type="submit" className="btn primary small" disabled={!ok || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save quote'}
          </button>
        ) : (
          <>
            <button type="button" className="btn primary small" disabled={!ok || save.isPending} onClick={() => save.mutate(true)}>
              {save.isPending ? 'Saving…' : 'Save and use now'}
            </button>
            <button type="submit" className="btn small" disabled={!ok || save.isPending}>
              Save as proposal
            </button>
          </>
        )}
        <button type="button" className="btn small" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <p className="hint">
        {'error' in read
          ? read.error
          : supplier
            ? 'Leave the day price blank where the quote has none. Blank minimum hire uses the item’s.'
            : 'Save and use now adopts the rate straight away. Save as proposal keeps the current rate in the forecast until someone adopts it. Leave the day price blank where the card has none.'}
      </p>
      {save.error && <ErrorBox error={save.error} />}
    </form>
  );
}
