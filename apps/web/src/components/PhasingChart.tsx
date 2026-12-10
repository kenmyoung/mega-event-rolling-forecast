// Monthly revenue and cost phasing: two series as thin paired columns, a
// recessive grid, one axis, a legend, and a hover tooltip per month.

import { useMemo, useState } from 'react';
import { money, month } from '../format';
import { linear, ticks } from '../scale';

const W = 760;
const H = 220;
const M = { top: 10, right: 8, bottom: 26, left: 52 };
const SERIES = [
  { key: 'revenue', name: 'Revenue', fill: '#1D3A8A' },
  { key: 'cost', name: 'Cost', fill: '#9EA3AD' },
] as const;

export function PhasingChart({ months, revenue, cost, currency }: { months: string[]; revenue: number[]; cost: number[]; currency: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const { y, yTicks, band } = useMemo(() => {
    const max = Math.max(1, ...revenue, ...cost);
    const t = ticks(0, max, 4);
    const top = Math.max(max, t[t.length - 1] ?? max);
    return { y: linear([0, top], [H - M.bottom, M.top]), yTicks: t, band: (W - M.left - M.right) / Math.max(1, months.length) };
  }, [months, revenue, cost]);

  if (!months.length) return <p className="small">No phasing period is set for this program.</p>;
  const barW = Math.max(1, Math.min(10, (band - 6) / 2));
  const labelEvery = Math.ceil(months.length / 12);

  return (
    <div className="chart">
      <div className="legend" style={{ marginBottom: 8 }}>
        {SERIES.map((s) => (
          <span key={s.key}>
            <span className="swatch" style={{ background: s.fill }} aria-hidden="true" />
            {s.name}
          </span>
        ))}
      </div>
      <div style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Monthly revenue and cost phasing">
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={M.left} x2={W - M.right} y1={y(t)} y2={y(t)} stroke="#EFEFEA" />
            <text x={M.left - 8} y={y(t)} textAnchor="end" dominantBaseline="middle">
              {money(t, currency)}
            </text>
          </g>
        ))}
        {months.map((m, i) => {
          const x0 = M.left + i * band + band / 2;
          return (
            <g key={m}>
              {SERIES.map((s, j) => {
                const v = (s.key === 'revenue' ? revenue : cost)[i] ?? 0;
                const h = Math.max(0, y(0) - y(v));
                const x = x0 + (j === 0 ? -barW - 1 : 1);
                return v > 0 ? <path key={s.key} d={roundedTop(x, y(v), barW, h)} fill={s.fill} opacity={hover === null || hover === i ? 1 : 0.45} /> : null;
              })}
              {i % labelEvery === 0 && (
                <text x={x0} y={H - 8} textAnchor="middle">
                  {month(m, true)}
                </text>
              )}
              <rect x={M.left + i * band} y={M.top} width={band} height={H - M.top - M.bottom} fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
            </g>
          );
        })}
        <line x1={M.left} x2={W - M.right} y1={y(0)} y2={y(0)} stroke="#C9CAC4" />
      </svg>
      {hover !== null && (
        <div className="tooltip" style={{ left: `${((M.left + hover * band + band / 2) / W) * 100}%`, top: `${(y(Math.max(revenue[hover] ?? 0, cost[hover] ?? 0)) / H) * 100 + 8}%` }}>
          <strong>{month(months[hover]!)}</strong>
          <br />
          Revenue <span className="num">{money(revenue[hover] ?? 0, currency)}</span>
          <br />
          Cost <span className="num">{money(cost[hover] ?? 0, currency)}</span>
        </div>
      )}
      </div>
    </div>
  );
}

/** A column with 4px rounded top corners, square at the baseline. */
function roundedTop(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
