// Small chart helpers: a linear scale and "nice" axis ticks.

export function linear(domain: [number, number], range: [number, number]) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  return (v: number) => r0 + (v - d0) * k;
}

/** About `count` round ticks covering [lo, hi], always including zero when in range. */
export function ticks(lo: number, hi: number, count = 4): number[] {
  if (hi <= lo) return [lo];
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).reduce((best, s) => (Math.abs(s - raw) < Math.abs(best - raw) ? s : best));
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
  return out;
}

/** The GP range strip: positions (0–1) for downside, expected and upside, with padding either side. */
export function rangePositions(down: number, expected: number, up: number) {
  const lo = Math.min(down, expected, up);
  const hi = Math.max(down, expected, up);
  const pad = (hi - lo || Math.abs(expected) || 1) * 0.15;
  const s = linear([lo - pad, hi + pad], [0, 1]);
  return { down: s(down), expected: s(expected), up: s(up) };
}
