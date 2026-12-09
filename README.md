# Mega-event rolling forecast

A rolling forecast and planning system for multi-venue event programs. It replaces spreadsheet forecasts with one application that always answers two questions: **where the forecast stands, and how confident we are in it.**

The app is generic. Each event is a *program*, configured entirely through data: venues, workstreams, confidence bands, target margins, rate cards and approval thresholds. No event-specific values live in code.

## Status

| Part | State |
|---|---|
| `packages/engine` | Calculation engine (requirements §5). Matches the v3 reference workbook on every line, item and dashboard figure. |
| `apps/web` | Not started. The interaction prototype is the design reference. |
| API, database, auth | Not started. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). |

## Getting started

```bash
pnpm install
pnpm test        # engine parity, invariant and performance tests
pnpm typecheck
```

## Repository layout

```
packages/engine/       pure TypeScript calculation engine, no I/O
  src/rates.ts         §5.1 item rates (client, supplier, recipes, fallback, mixes)
  src/quantities.ts    §5.2 print, labor and equipment rows, row ranges
  src/lines.ts         §5.3–5.6 line revenue, cost, confidence splits, ranges
  src/program.ts       §6 KPIs, ladders, grids, breakdowns, phasing, bridge, health
test-data/reference/   reference cases: input.json + the workbook's expected.json
tools/reference/       scripts that build reference cases from a workbook
docs/                  architecture plan and calculation notes
```

## Reference tests (acceptance test CAL-00)

The engine must reproduce the v3 workbook's results on the same inputs. See [test-data/reference/README.md](test-data/reference/README.md) for how the cases are made. Source workbooks are never committed (`*.xlsx` is git-ignored), but the extracted cases contain real submitted rates, so **this repository must stay private**.
