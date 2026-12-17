// Brings a reference case to the app's supplier assignment model, which
// departs from the v3 workbook on purpose (docs/CALCULATIONS.md, "Supplier
// assignment").
//
// Usage, from the repository root, after extract.py and line-maturity.ts:
//   pnpm --filter @rolling-forecast/api exec tsx ../../tools/reference/supplier-assignment.ts ../../test-data/reference/<case> [...]
//
// In the workbook a supplier quote carries a volume share, and an item's cost
// is its live quotes blended by share. In the app a quote says only what a
// supplier charges, and a supplier assignment says who does the work. This
// converts input.json the way the database upgrade converts stored quotes:
// - an item with several live quotes gets one assignment for the whole
//   program, splitting the item between the suppliers whose quote carried a
//   share, by the shares the quotes had;
// - the share comes off every quote.
// The blend is the same arithmetic on the same numbers, so expected.json is
// not changed: every item, line and dashboard value is still the one the file
// had. The tool checks that and refuses to write a case where one moves.
// Running it on a case that is already converted changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { calculateProgram, type ProgramInput } from '../../packages/engine/src/index.js';

type Json = Record<string, unknown>;
type OldQuote = { supplier: string; itemCode: string; status: string; share?: number };

function convert(input: Json): boolean {
  const quotes = input.supplierRates as OldQuote[];
  if (!quotes.some((q) => 'share' in q)) return false;
  const live = new Map<string, OldQuote[]>();
  for (const q of quotes) {
    if (q.status === 'Expired') continue;
    live.set(q.itemCode, [...(live.get(q.itemCode) ?? []), q]);
  }
  const assignments = [...live.entries()]
    .map(([itemCode, qs]) => ({ itemCode, n: qs.length, suppliers: qs.filter((q) => (q.share ?? 0) > 0).map((q) => ({ supplier: q.supplier, share: q.share! })) }))
    .filter((a) => a.n > 1 && a.suppliers.length)
    .map(({ itemCode, suppliers }) => ({ itemCode, suppliers }));
  for (const q of quotes) delete q.share;
  // Keep the key beside the quotes it replaces a field of.
  const out: Json = {};
  for (const [k, v] of Object.entries(input)) {
    out[k] = v;
    if (k === 'supplierRates') out.supplierAssignments = assignments;
  }
  for (const k of Object.keys(input)) delete input[k];
  Object.assign(input, out);
  return true;
}

const close = (a: unknown, e: unknown) => (typeof e === 'number' && typeof a === 'number' ? Math.abs(a - e) <= (Math.abs(e) < 2 ? 1e-7 : 0.005) : JSON.stringify(a) === JSON.stringify(e));

for (const dir of process.argv.slice(2)) {
  const inputPath = join(dir, 'input.json');
  const input = JSON.parse(readFileSync(inputPath, 'utf8')) as Json;
  if (!convert(input)) {
    console.log(`${dir}: already converted`);
    continue;
  }
  const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as { items: Json[]; lines: Json[] };
  const result = calculateProgram(input as unknown as ProgramInput);
  const moved: string[] = [];
  for (const e of expected.items) {
    const a = result.rates.items.get(e.code as string) as unknown as Json | undefined;
    for (const k of ['supplierRate', 'supplierShare', 'supplierRank', 'recipeCost', 'costRank', 'cost', 'costBasis', 'check']) if (!close(a?.[k], e[k])) moved.push(`${e.code}.${k}`);
  }
  const lines = new Map(result.lines.map((l) => [l.id, l as unknown as Json]));
  for (const e of expected.lines) for (const [k, v] of Object.entries(e)) if (!close(lines.get(e.id as string)?.[k], v)) moved.push(`${e.id}.${k}`);
  if (moved.length) throw new Error(`${dir}: ${moved.length} values would move, starting with ${moved.slice(0, 5).join(', ')}`);
  writeFileSync(inputPath, JSON.stringify(input, null, 1) + '\n');
  const n = (input.supplierAssignments as unknown[]).length;
  console.log(`${dir}: ${n} assignment${n === 1 ? '' : 's'} from shares, no expected value moved`);
}
