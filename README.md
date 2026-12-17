# Mega-event rolling forecast

A rolling forecast and planning system for multi-venue event programs. It replaces spreadsheet forecasts with one application that always answers two questions: **where the forecast stands, and how confident we are in it.**

The app is generic. Each event is a *program*, configured entirely through data: venues, workstreams, confidence bands, target margins, rate cards and approval thresholds. No event-specific values live in code.

## Status

| Part | State |
|---|---|
| `packages/engine` | Calculation engine (requirements §5). Matches the v3 reference workbook on every line, item and dashboard figure. |
| `packages/domain` | Roles, permissions and input schemas shared by API and web. |
| `apps/api` | Milestone 1: PostgreSQL schema, developer sign-in, roles, audit trail, programs, venues, reference lists. Milestone 2a: catalog, versioned client rates (propose, adopt, mark Agreed), supplier rates, recipes, mixes, fallback margins, costs resolved live by the engine. Milestone 2b: Excel rate-card import with mapping, preview, load log and commit ([docs/RATE_CARD_IMPORT.md](docs/RATE_CARD_IMPORT.md)). Milestone 3: assumption versions (propose, adopt, discard) and forecast preview (Active vs Active + Proposed). Milestone 4: forecast lines with labor, rental and per-unit quantities (a row takes its shape from its catalog item), priced live; venue roles limited to their venues at client rates. Milestone 5: purchase orders, supplier invoices and client invoices, entered by hand or imported from Excel or CSV with a column mapping ([docs/FINANCE_IMPORT.md](docs/FINANCE_IMPORT.md)), feeding committed cost and revenue basis live. Milestone 6: cockpit endpoint (KPIs, firmness, GP range, breakdowns, phasing, needs attention). |
| `apps/web` | React web app following the interaction prototype. Milestone 6: sign-in, cockpit (headline KPIs, how firm revenue and cost are, GP range, by venue and workstream, monthly phasing, needs attention), forecast lines, and line detail with certainty grid and trace. Assumptions: open proposals with their effect on revenue, GP and downside (each alone, and the ticked ones together), propose, adopt and reject, with version history. Preview mode works throughout. Venue plans, risk and snapshots follow. |

## Local development

Everything runs on your own machine; no cloud account is needed until the app is deployed.

**You need:** Node 22, pnpm (`corepack enable`), and Docker Desktop (running).

```bash
pnpm install
pnpm setup       # starts PostgreSQL in Docker, creates the tables, loads demo data
pnpm dev         # web app on http://localhost:5173, API on http://127.0.0.1:3001
```

Open http://localhost:5173 and pick a demo user. Each user shows the app as their role sees it; a venue cluster manager, for example, sees only their venues' lines, at client rates.

Try it:

```bash
curl http://127.0.0.1:3001/health
curl http://127.0.0.1:3001/auth/dev-users      # demo users, one per role
```

To call the API directly, sign in by posting a user's id to `/auth/dev-login`. The session is a cookie, so use `curl -c cookies -b cookies …`.

**Demo data** (`apps/api/seed/demo.json`) is fictional: one program, four venues, and a user for every role, so you can see what each role is allowed to see.

**Sign-in.** `AUTH_MODE=dev` (the default) lets you pick any demo user. It's for local use only, and the API refuses to start with it when `NODE_ENV=production`. Microsoft 365 sign-in (`AUTH_MODE=entra`) needs a free app registration in your Entra ID tenant and arrives in a later milestone. Sessions and permissions work the same in both modes.

Settings live in `apps/api/.env` (copy `.env.example`). The defaults match `docker-compose.yml`, so you don't need to change anything to start.

| Command | What it does |
|---|---|
| `pnpm test` | Engine parity tests, domain tests and API tests (API tests use an in-memory Postgres, no Docker needed) |
| `pnpm typecheck` | Type-checks every package |
| `pnpm build` | Production build of the web app |
| `pnpm db:up` / `pnpm db:down` | Start / stop the local database |
| `pnpm db:migrate` | Apply database migrations |
| `pnpm db:seed` | Load the demo data (safe to repeat) |
| `pnpm db:reset` | Back up, then start again from a blank database with one system admin and no demo data (`--email`, `--name`) |
| `pnpm db:check` | List what the database cannot check itself, such as a live record linking to a removed one (expect 0; see [docs/RELEASES.md](docs/RELEASES.md#the-integrity-check)) |
| `pnpm db:dictionary` | Rewrite [docs/DATA_DICTIONARY.md](docs/DATA_DICTIONARY.md) from the database definition |
| `pnpm backup` / `pnpm restore` | Back up the database, or list and restore backups ([docs/RELEASES.md](docs/RELEASES.md)) |

`pnpm dev` brings the database up to date before it starts, and backs it up first when there are database changes, so updates keep your data. Never run `docker compose down -v` on a database with real work in it. Updating, backups and releases are covered in [docs/RELEASES.md](docs/RELEASES.md); what changed in each release is in [CHANGELOG.md](CHANGELOG.md).

## Repository layout

```
packages/engine/       pure TypeScript calculation engine, no I/O
  src/rates.ts         §5.1 item rates (client, supplier, recipes, fallback, mixes)
  src/quantities.ts    §5.2 print, labor and equipment rows, row ranges
  src/lines.ts         §5.3–5.6 line revenue, cost, confidence splits, ranges
  src/program.ts       §6 KPIs, ladders, grids, breakdowns, phasing, bridge, health
test-data/reference/   reference cases: input.json + the workbook's expected.json
tools/reference/       scripts that build reference cases from a workbook
packages/domain/       roles, capabilities, zod input schemas
apps/api/              Fastify API, Drizzle schema + migrations, demo seed
docs/                  architecture plan and calculation notes
```

## Reference tests (acceptance test CAL-00)

The engine must reproduce the v3 workbook's results on the same inputs. See [test-data/reference/README.md](test-data/reference/README.md) for how the cases are made. Source workbooks are never committed (`*.xlsx` is git-ignored), but the extracted cases contain real submitted rates, so **this repository must stay private**.
