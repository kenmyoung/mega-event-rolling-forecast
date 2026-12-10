// Gross-profit bridge as a horizontal waterfall: totals in the firm blue,
// gains in blue, losses in orange (the risk colour). One axis, values
// labelled at the bar ends, and a detail line on hover or focus.

import { useState } from 'react';
import { type BridgeData, waterfall } from '../bridge';
import { money } from '../format';
import { linear, ticks } from '../scale';

const FILL = { total: '#1D3A8A', up: '#2F5BD3', down: '#C2410C' } as const;
const ROW = 30;
const LABEL_W = 150;
const W = 960;

export function BridgeChart({ bridge, from, to, currency }: { bridge: BridgeData; from: string; to: string; currency: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const { bars, lo, hi, hidden } = waterfall(bridge, { from, to });
  // Zoomed axis: from just below the lowest value, or from zero when the range crosses it.
  const span = hi - lo || Math.abs(hi) || 1;
  const d0 = lo > 0 && lo - span * 0.6 > 0 ? lo - span * 0.6 : Math.min(0, lo - span * 0.1);
  const d1 = hi + span * 0.25;
  const x = linear([d0, d1], [LABEL_W, W - 90]);
  const xt = ticks(d0, d1, 5).filter((t) => t >= d0 && t <= d1);
  const zoomed = d0 > 0;
  const H = bars.length * ROW + 24;
  const m = (v: number, sign = false) => money(v, currency, { sign });
  // Totals and ticks sit close together on a zoomed axis, so show more digits.
  const fine = new Intl.NumberFormat('en-US', { style: 'currency', currency, notation: 'compact', maximumSignificantDigits: 4 });
  const f = (v: number) => fine.format(v);
  const active = hover === null ? null : bars[hover];

  return (
    <div className="chart">
      <div className="legend" style={{ marginBottom: 6 }}>
        <span>
          <span className="swatch" style={{ background: FILL.total }} aria-hidden="true" />
          Gross profit EAC
        </span>
        <span>
          <span className="swatch" style={{ background: FILL.up }} aria-hidden="true" />
          Increase
        </span>
        <span>
          <span className="swatch" style={{ background: FILL.down }} aria-hidden="true" />
          Decrease
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Gross profit bridge from ${m(bridge.priorGrossProfit)} to ${m(bridge.currentGrossProfit)}`} style={{ width: '100%', height: 'auto' }}>
        {xt.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={0} y2={H - 20} stroke={t === 0 ? '#9EA3AD' : '#EFEFEA'} />
            <text x={x(t)} y={H - 6} textAnchor="middle" fontSize="11" fill="#6B707A">
              {f(t)}
            </text>
          </g>
        ))}
        {bars.map((b, i) => {
          const y = i * ROW + 4;
          const x0 = b.kind === 'total' ? x(Math.max(d0, Math.min(0, b.end))) : x(Math.min(b.start, b.end));
          const x1 = x(Math.max(b.start, b.end));
          const right = b.end >= b.start;
          const next = bars[i + 1];
          return (
            <g
              key={`${b.label}-${i}`}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              tabIndex={0}
              aria-label={`${b.label}: ${b.kind === 'total' ? m(b.value) : m(b.value, true)}`}
              style={{ outline: 'none' }}
            >
              <rect x={0} y={y - 2} width={W} height={ROW} fill={hover === i ? '#F3F3EF' : 'transparent'} />
              <text x={LABEL_W - 10} y={y + 15} textAnchor="end" fontSize="12" fill="#2A2E36" fontWeight={b.kind === 'total' ? 600 : 400}>
                {b.label.length > 22 ? `${b.label.slice(0, 21)}…` : b.label}
              </text>
              <rect x={x0} y={y + 3} width={Math.max(2, x1 - x0)} height={ROW - 12} rx={3} fill={FILL[b.kind]} />
              <text x={right ? x1 + 6 : x0 - 6} y={y + 15} textAnchor={right ? 'start' : 'end'} fontSize="11" fill="#2A2E36" fontWeight={b.kind === 'total' ? 600 : 400}>
                {b.kind === 'total' ? f(b.value) : m(b.value, true)}
              </text>
              {next && <line x1={x(b.end)} x2={x(b.end)} y1={y + ROW - 9} y2={y + ROW + 7} stroke="#9EA3AD" strokeDasharray="2 2" />}
            </g>
          );
        })}
      </svg>
      <p className="small" aria-live="polite" style={{ minHeight: 18 }}>
        {active && active.kind !== 'total'
          ? `${active.label}: revenue ${m(active.revenue ?? 0, true)}, cost ${m(-(active.cost ?? 0), true)}, gross profit ${m(active.value, true)}.`
          : hidden > 0
            ? `${hidden} workstream${hidden === 1 ? '' : 's'} with no movement not shown.`
            : 'Hover a bar for its revenue and cost change.'}
        {zoomed && ` The axis starts at ${f(d0)} so the movements are visible.`}
      </p>
    </div>
  );
}
