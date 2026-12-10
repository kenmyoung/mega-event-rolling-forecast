// Waterfall layout for the gross-profit bridge: a starting total, one step
// per workstream (largest movement first), and the closing total.

export interface BridgeData {
  priorGrossProfit: number;
  steps: Record<string, { revenue: number; cost: number; gp: number }>;
  currentGrossProfit: number;
}

export interface WaterfallBar {
  label: string;
  kind: 'total' | 'up' | 'down';
  start: number;
  end: number;
  value: number;
  revenue?: number;
  cost?: number;
}

/** Steps smaller than `minStep` (absolute) are left out of the bars but still counted in the totals. */
export function waterfall(b: BridgeData, labels: { from: string; to: string }, minStep = 0.5): { bars: WaterfallBar[]; lo: number; hi: number; hidden: number } {
  const steps = Object.entries(b.steps).sort(([ka, a], [kb, c]) => Math.abs(c.gp) - Math.abs(a.gp) || ka.localeCompare(kb));
  const bars: WaterfallBar[] = [{ label: labels.from, kind: 'total', start: 0, end: b.priorGrossProfit, value: b.priorGrossProfit }];
  let run = b.priorGrossProfit;
  let hidden = 0;
  for (const [label, s] of steps) {
    if (Math.abs(s.gp) < minStep) {
      run += s.gp;
      hidden++;
      continue;
    }
    bars.push({ label, kind: s.gp >= 0 ? 'up' : 'down', start: run, end: run + s.gp, value: s.gp, revenue: s.revenue, cost: s.cost });
    run += s.gp;
  }
  bars.push({ label: labels.to, kind: 'total', start: 0, end: b.currentGrossProfit, value: b.currentGrossProfit });
  // The axis spans the totals and every step end, not zero: from zero the steps
  // would be too thin to read next to the totals.
  const all = bars.flatMap((x) => (x.kind === 'total' ? [x.end] : [x.start, x.end]));
  return { bars, lo: Math.min(...all), hi: Math.max(...all), hidden };
}
