// Monthly revenue and cost phasing: two series as thin paired columns, a
// recessive grid, one axis, a legend, and a hover tooltip per month.
//
// Each month gets a fixed column width, so a long timeline scrolls sideways
// inside the card while the money axis stays pinned on the left. Months
// outside the program's configured phasing period sit on a light band.

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { money, month } from '../format';
import { linear, ticks } from '../scale';

const H = 220;
const M = { top: 10, bottom: 26 };
const AXIS_W = 56;
const COL = 44;
const SERIES = [
  { key: 'revenue', name: 'Revenue', fill: '#1D3A8A' },
  { key: 'cost', name: 'Cost', fill: '#9EA3AD' },
] as const;

export function PhasingChart({
  months,
  revenue,
  cost,
  currency,
  period,
}: {
  months: string[];
  revenue: number[];
  cost: number[];
  currency: string;
  /** The program's configured phasing period, first and last month, shaded as context. */
  period?: { start: string; end: string };
}) {
  const [hover, setHover] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(0);
  const [scrollX, setScrollX] = useState(0);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setAvail(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { y, yTicks, hasData } = useMemo(() => {
    const max = Math.max(0, ...revenue, ...cost);
    if (max <= 0) return { y: linear([0, 1], [H - M.bottom, M.top]), yTicks: [0], hasData: false };
    const t = ticks(0, max, 4);
    const top = Math.max(max, t[t.length - 1] ?? max);
    // Drop ticks that would print the same label as the one below (tiny ranges).
    const seen = new Set<string>();
    const distinct = t.filter((v) => {
      const label = money(v, currency);
      if (seen.has(label)) return false;
      seen.add(label);
      return true;
    });
    return { y: linear([0, top], [H - M.bottom, M.top]), yTicks: distinct, hasData: true };
  }, [revenue, cost, currency]);

  const width = Math.max(avail, months.length * COL);
  const band = months.length ? width / months.length : 0;
  const overflowing = months.length * COL > avail + 1;

  // Start the view at the first month that holds any amount, once per timeline.
  const placed = useRef('');
  useLayoutEffect(() => {
    const el = scroller.current;
    const key = months.join(',');
    if (!el || !avail || placed.current === key) return;
    placed.current = key;
    const first = months.findIndex((_, i) => (revenue[i] ?? 0) > 0 || (cost[i] ?? 0) > 0);
    el.scrollLeft = first > 0 ? Math.max(0, (first - 1) * band) : 0;
    setScrollX(el.scrollLeft);
  });

  if (!months.length) return <p className="small">No phasing period is set for this program.</p>;
  const barW = Math.max(1, Math.min(10, (band - 6) / 2));
  const labelEvery = band >= COL ? 1 : Math.ceil(COL / band);

  return (
    <div className="chart">
      <div className="legend" style={{ marginBottom: 8 }}>
        {SERIES.map((s) => (
          <span key={s.key}>
            <span className="swatch" style={{ background: s.fill }} aria-hidden="true" />
            {s.name}
          </span>
        ))}
        {period && (
          <span>
            <span className="swatch" style={{ background: '#F4F4F0', outline: '1px solid #E4E4DE' }} aria-hidden="true" />
            Outside phasing period
          </span>
        )}
        {overflowing && (
          <span className="muted" style={{ marginLeft: 'auto' }}>
            {month(months[0]!, true)} to {month(months[months.length - 1]!, true)} · scroll sideways for all {months.length} months
          </span>
        )}
      </div>
      <div style={{ display: 'flex', position: 'relative' }}>
        <svg width={AXIS_W} height={H} style={{ flex: 'none', width: AXIS_W }} aria-hidden="true">
          {yTicks.map((t) => (
            <text key={t} x={AXIS_W - 8} y={y(t)} textAnchor="end" dominantBaseline="middle">
              {money(t, currency)}
            </text>
          ))}
        </svg>
        <div ref={scroller} className="chart-scroll" onScroll={(e) => setScrollX(e.currentTarget.scrollLeft)} style={{ flex: 1, minWidth: 0, overflowX: 'auto', overflowY: 'hidden' }}>
          {avail > 0 && (
            <svg width={width} height={H} style={{ width, height: H }} role="img" aria-label="Monthly revenue and cost phasing">
              {period &&
                months.map((m, i) =>
                  m < period.start || m > period.end ? <rect key={`p${m}`} x={i * band} y={M.top} width={band} height={H - M.top - M.bottom} fill="#F4F4F0" /> : null,
                )}
              {yTicks.map((t) => (
                <line key={t} x1={0} x2={width} y1={y(t)} y2={y(t)} stroke="#EFEFEA" />
              ))}
              {months.map((m, i) => {
                const x0 = i * band + band / 2;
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
                    <rect x={i * band} y={M.top} width={band} height={H - M.top - M.bottom} fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
                  </g>
                );
              })}
              <line x1={0} x2={width} y1={y(0)} y2={y(0)} stroke="#C9CAC4" />
              {!hasData && (
                <text x={Math.min(width, avail) / 2} y={(H - M.bottom) / 2} textAnchor="middle">
                  No revenue or cost is phased into these months yet.
                </text>
              )}
            </svg>
          )}
        </div>
        {hover !== null && (
          <div className="tooltip" style={{ left: AXIS_W + hover * band + band / 2 - scrollX, top: y(Math.max(revenue[hover] ?? 0, cost[hover] ?? 0)) + 8 }}>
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
