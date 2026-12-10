// Comparing two forecasts (snapshots or live) line by line: grouped
// differences and the gross-profit bridge. Pure and deterministic.

export interface ComparableLine {
  id: string;
  venue: string;
  workstream: string;
  revenueEac: number;
  costEac: number;
}

export type CompareLevel = 'program' | 'venue' | 'workstream' | 'line';

export interface CompareRow {
  key: string;
  from: { revenue: number; cost: number; gp: number };
  to: { revenue: number; cost: number; gp: number };
  delta: { revenue: number; cost: number; gp: number };
  /** Present in only one side. */
  status: 'both' | 'added' | 'removed';
}

const keyOf = (l: ComparableLine, level: CompareLevel) => (level === 'program' ? 'Program' : level === 'venue' ? l.venue : level === 'workstream' ? l.workstream : l.id);

function sums(lines: readonly ComparableLine[], level: CompareLevel) {
  const out = new Map<string, { revenue: number; cost: number }>();
  for (const l of lines) {
    const k = keyOf(l, level);
    const s = out.get(k) ?? { revenue: 0, cost: 0 };
    out.set(k, { revenue: s.revenue + l.revenueEac, cost: s.cost + l.costEac });
  }
  return out;
}

/** Differences between two forecasts at a level, ordered by largest GP movement. */
export function compareForecasts(from: readonly ComparableLine[], to: readonly ComparableLine[], level: CompareLevel): CompareRow[] {
  const a = sums(from, level);
  const b = sums(to, level);
  const keys = [...new Set([...a.keys(), ...b.keys()])];
  return keys
    .map((key) => {
      const f = a.get(key) ?? { revenue: 0, cost: 0 };
      const t = b.get(key) ?? { revenue: 0, cost: 0 };
      const fr = { ...f, gp: f.revenue - f.cost };
      const tr = { ...t, gp: t.revenue - t.cost };
      return {
        key,
        from: fr,
        to: tr,
        delta: { revenue: tr.revenue - fr.revenue, cost: tr.cost - fr.cost, gp: tr.gp - fr.gp },
        status: (a.has(key) ? (b.has(key) ? 'both' : 'removed') : 'added') as CompareRow['status'],
      };
    })
    .sort((x, y) => Math.abs(y.delta.gp) - Math.abs(x.delta.gp) || x.key.localeCompare(y.key));
}

export interface GpBridge {
  priorGrossProfit: number;
  /** Per workstream: revenue change, cost change as its GP effect (cost up = negative), and the GP change. */
  steps: Record<string, { revenue: number; cost: number; gp: number }>;
  currentGrossProfit: number;
}

/** Gross-profit bridge by workstream. prior + Σ steps = current, exactly. */
type BridgeLine = Pick<ComparableLine, 'workstream' | 'revenueEac' | 'costEac'>;

export function gpBridge(prior: readonly BridgeLine[], current: readonly BridgeLine[]): GpBridge {
  const priorGrossProfit = prior.reduce((s, l) => s + l.revenueEac - l.costEac, 0);
  const workstreams = [...new Set([...current.map((l) => l.workstream), ...prior.map((l) => l.workstream)])];
  const steps: GpBridge['steps'] = {};
  for (const w of workstreams) {
    const cur = current.filter((l) => l.workstream === w);
    const old = prior.filter((l) => l.workstream === w);
    const dRev = cur.reduce((s, l) => s + l.revenueEac, 0) - old.reduce((s, l) => s + l.revenueEac, 0);
    const dCost = -(cur.reduce((s, l) => s + l.costEac, 0) - old.reduce((s, l) => s + l.costEac, 0));
    steps[w] = { revenue: dRev, cost: dCost, gp: dRev + dCost };
  }
  return { priorGrossProfit, steps, currentGrossProfit: priorGrossProfit + Object.values(steps).reduce((s, x) => s + x.gp, 0) };
}
