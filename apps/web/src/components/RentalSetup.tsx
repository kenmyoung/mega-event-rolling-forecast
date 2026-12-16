// Rental setup on an item: the client card's hire periods and per-unit
// drop-off and pick-up beside each supplier quote's, as the forecast uses them,
// read only; and the fields for one rate's periods and charges, used by the
// item's edit form. Period names and lengths come from each card or quote.

import type { ReactNode } from 'react';
import type { CatalogItem, RentalTerms, SupplierRate } from '../api';
import { money, rateStatusLabel } from '../format';
import { nextPeriod, type RentalDraft } from '../rental-view';
import { useProgram } from './Shell';

const STATUS_CHIP: Record<string, string> = { Signed: 'good', Quoted: 'blue', Expired: '' };

/** Read only: the client card's periods and charges beside each live supplier quote's. */
export function RentalView({ item, supplierRates }: { item: CatalogItem; supplierRates: SupplierRate[] }) {
  const { can } = useProgram();
  const seesCosts = can('costs.view');
  const live = supplierRates.filter((r) => r.status !== 'Expired');

  return (
    <div style={{ gridColumn: '1 / -1' }}>
      <h3 className="mini-head">Rental periods and charges</h3>
      <p className="hint">
        Each unit's hire is priced at the cheapest mix of the periods on offer, after the minimum hire. Drop-off and pick-up are charged once per unit. Client and supplier are priced separately, so their periods need not match.
      </p>
      <div className="rental-grid">
        {item.side !== 'Cost' && (
          <RentalSide
            heading="Client price"
            status={item.active ? `In use, ${rateStatusLabel(item.active.agreement).toLowerCase()}` : 'No rate yet'}
            rate={item.active?.rate ?? 0}
            rental={item.active?.rental}
            itemMinHire={item.minHireDays}
            empty="No client rate yet."
          />
        )}
        {seesCosts &&
          (live.length ? (
            live.map((r) => (
              <RentalSide
                key={r.id}
                heading="Supplier cost"
                status={`${r.status}, ${r.supplier}${r.share < 1 ? `, ${Math.round(r.share * 100)}% of volume` : ''}`}
                statusChip={STATUS_CHIP[r.status]}
                rate={r.rate}
                rental={r.rental}
                itemMinHire={item.minHireDays}
                empty=""
              />
            ))
          ) : (
            <div className="rental-side">
              <h4 className="mini-head">Supplier cost</h4>
              <p className="hint">No supplier quote. The cost is estimated from {item.fallbackMarginKey ? `the ${item.fallbackMarginKey} margin` : 'the estimated cost margin'} on the client's hire price. Add a quote on the Supplier rates tab.</p>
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
  children,
}: {
  heading: string;
  status: string;
  statusChip?: string;
  rate: number;
  rental: RentalTerms | undefined;
  itemMinHire: number;
  empty: string;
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
    </div>
  );
}

/** The fields of one rate's day price, periods and charges, for the item's edit form. */
export function RentalFields({ heading, status, d, onChange, itemMinHire }: { heading: string; status?: ReactNode; d: RentalDraft; onChange: (d: RentalDraft) => void; itemMinHire: number }) {
  const { program } = useProgram();
  const cur = program?.currency ?? 'USD';
  const setPeriod = (i: number, k: 'name' | 'days' | 'price', v: string) => onChange({ ...d, periods: d.periods.map((p, j) => (j === i ? { ...p, [k]: v } : p)) });
  const label = (s: string) => `${heading}: ${s}`;
  return (
    <div className="rental-side rental-fields" role="group" aria-label={heading}>
      <div className="rental-side-head">
        <h4 className="mini-head">{heading}</h4>
        {status}
      </div>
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
              <input className="field num" inputMode="decimal" style={{ width: 110 }} aria-label={label('day price')} placeholder="none" value={d.day} onChange={(e) => onChange({ ...d, day: e.target.value })} />
            </td>
            <td />
          </tr>
          {d.periods.map((p, i) => (
            <tr key={i}>
              <td>
                <input className="field" style={{ width: 110 }} aria-label={label(`period ${i + 1} name`)} value={p.name} onChange={(e) => setPeriod(i, 'name', e.target.value)} maxLength={40} />
              </td>
              <td className="num">
                <input className="field num" inputMode="numeric" style={{ width: 64 }} aria-label={label(`period ${i + 1} days`)} value={p.days} onChange={(e) => setPeriod(i, 'days', e.target.value)} />
              </td>
              <td className="num">
                <input className="field num" inputMode="decimal" style={{ width: 110 }} aria-label={label(`${p.name || `period ${i + 1}`} price`)} value={p.price} onChange={(e) => setPeriod(i, 'price', e.target.value)} />
              </td>
              <td>
                <button type="button" className="btn small" aria-label={label(`remove ${p.name || 'period'}`)} onClick={() => onChange({ ...d, periods: d.periods.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {d.periods.length < 12 && (
        <button type="button" className="btn small" style={{ marginTop: 6 }} onClick={() => onChange({ ...d, periods: [...d.periods, nextPeriod(d.periods)] })}>
          Add period
        </button>
      )}
      <div className="form-grid" style={{ marginTop: 10 }}>
        <label className="form-field">
          <span>Drop-off per unit</span>
          <input className="field num" inputMode="decimal" value={d.dropOff} placeholder="none" onChange={(e) => onChange({ ...d, dropOff: e.target.value })} />
        </label>
        <label className="form-field">
          <span>Pick-up per unit</span>
          <input className="field num" inputMode="decimal" value={d.pickUp} placeholder="none" onChange={(e) => onChange({ ...d, pickUp: e.target.value })} />
        </label>
        <label className="form-field">
          <span>Minimum hire (days)</span>
          <input className="field num" inputMode="numeric" value={d.minHire} placeholder={itemMinHire ? `${itemMinHire} (item)` : 'none'} onChange={(e) => onChange({ ...d, minHire: e.target.value })} />
        </label>
      </div>
    </div>
  );
}
