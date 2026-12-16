# Architecture and delivery plan

Status: proposal for review. Decisions marked **(decide)** need sign-off before the work that depends on them starts.

## Principles

1. **Generic product, per-program data.** Every event-specific value (venues, workstreams, categories, phases, tier bands, margins, rate cards, approval thresholds) is program configuration. Copying a program (PRG-05) copies configuration and catalog, never code.
2. **One calculation engine, everywhere.** `packages/engine` is pure TypeScript with no I/O. The API uses it for the live forecast, preview mode and snapshots; the web app can use the same code for instant what-if feedback. It is proven against the v3 workbook (CAL-00) and must stay green.
3. **Nothing is overwritten.** Commercial records are append-only versions with who / when; soft delete with reason (NFR-03, NFR-04).
4. **Security at the API, not the screen.** Venue roles never receive supplier rates, costs or margins in any response (NFR-01).

## System shape

```
apps/web  (React + TypeScript, Vite)
   │  HTTPS, JSON
apps/api  (Node + TypeScript, Fastify)
   ├── packages/engine     calculation (done)
   ├── packages/domain     schemas, validation, permissions (zod)
   ├── importers           Excel mapping → preview → load log → commit
   └── PostgreSQL          append-only versioned tables + audit log
Identity: Microsoft Entra ID (M365 single sign-on, OIDC)
```

### Data

- PostgreSQL, one schema, every row scoped by `program_id` (NFR-12).
- Versioned entities (assumptions, client rates, venue plans) keep every version; a partial unique index enforces one Active and at most one Proposed per key (ASM-02). An assumption is one record (`assumption_defs`: key, description, purpose, value type, owner) with its versions beneath (`assumptions`). Day types, holidays and shifts are records of their own (`day_types`, `holidays`, `shifts`); a rate's prices by day type or shift are rows in `rate_day_prices`, and a labor quantity row links to its shift. A venue's windows are records too (`venue_windows`, each linked to its venue and, optionally, to a Phases list value); a labor quantity row links to the window it is placed on, and a venue's cluster is a link to the Clusters list. A forecast line links to its workstream, its revenue and expense categories, its owner and its assumptions; a quantity row links to its catalog item or mix (which gives the row its shape) and, with no window, to its phase; a cost row links to its unit and its unit cost assumption.
- `audit_event` table records actor, entity, old and new value for every write (NFR-03).
- Snapshots store the frozen engine *inputs* plus the full engine *output* as JSON. That makes any two snapshots comparable at line level and enables the price / volume bridge later (SNP-03).
- Amounts are stored as `numeric(18,2)`, rates as `numeric(18,4)` (NFR-08). The engine computes in double precision, like the workbook; rounding happens only at storage and display.
- ORM: Drizzle (typed SQL, simple migrations). Tests run on PGlite (in-memory Postgres), so they need no database server.

### Calculation flow

1. Load the program's current inputs (Active versions) into a `ProgramInput`.
2. `calculateProgram(input)` returns lines, rows, KPIs, ladders, grids, breakdowns, phasing and health.
3. Preview mode is the same call with `assumptionSet: 'preview'`.
4. Results are cached per program per input version, and invalidated on any write.

The engine recalculates a full-size program (150 lines, 1,500 items, 20,000 rows) in about 80 ms, far inside the 5-second target (NFR-05), so no incremental engine is needed.

### Permissions

Rights are a fixed system list in `packages/domain` (`RIGHTS`). Roles are each program's own data: a name, the rights it holds and its venue access, kept in `roles` and `role_rights`. The roles from the requirements (Steering Committee, Program Director, Finance / Commercial lead, Production / Install / Logistics manager, Venue Owner, Install Manager, Executive viewer, HR) are only the starter rows a new program is given. No code refers to a role by name. The system admin sits outside roles. See [PROGRAM_SETUP.md](PROGRAM_SETUP.md#roles--rights).

- Right checks live in `packages/domain` and run on every API route.
- Responses are built from role-specific serializers. A venue-role serializer has no cost, supplier or margin fields, so they cannot leak by accident. Tests assert this for every venue-facing endpoint.
- Venue-level scoping: planners can only read and write their assigned venues (NFR-02).
- Who may adopt Proposed versions and mark rate cards Agreed is configuration (open question in §9.3 of the requirements).

### Web app

- React + TypeScript + Vite, TanStack Query for server state, TanStack Router.
- Grids: read-only tables are plain HTML tables. Glide Data Grid or AG Grid Community for large editable tables and the venue day-by-day grid. **(decide when venue planning starts)**
- Charts follow the prototype's visual language: one blue firmness scale (darker = firmer), amber reserved for preview mode, orange for risk / downside.
- Desktop-first; read-only dashboard usable on tablet (NFR-07).
- Unsaved changes are never lost silently (`apps/web/src/components/Unsaved.tsx`). Every edit form calls `useUnsavedChanges(values)`, which compares against what the form opened with and shows an "Unsaved changes" marker beside Save. While any form on screen has changes, leaving (another screen, a tab that is a URL change, reload or closing the browser) asks first. Inside a page, whatever closes a form (collapsing a row, opening another item, a filter that hides it) goes through `useDiscardGuard().guard(...)`, with the forms it closes wrapped in `<UnsavedScope>`, so it asks only about those forms. Moving on after a successful save passes `ignoreBlocker: true` to `navigate`, or runs through `useLeaveWithoutAsking()`. Cancel is an explicit choice and does not ask. Quantity steppers save on blur and need no guard.

### Integrations

- Excel import (rate cards, venue plans, POs, invoices) with mapping, preview, validation and load log before commit (INT-01). Library: ExcelJS.
- Excel / PDF export of any grid or report; client-facing exports drop internal costs (RPT-12).
- Finance / ERP connector later (INT-03); file import first.

### Hosting

US-hosted, encrypted in transit and at rest, daily backups with 30-day point-in-time restore (NFR-09, NFR-10). **Decided: Azure** (App Service or Container Apps + Azure Database for PostgreSQL), because it fits the Microsoft 365 identity choice.

**Decided: local-first development.** Until a hosted environment is needed, everything runs locally: PostgreSQL in Docker, the API and web app via `pnpm dev`, and a developer sign-in (`AUTH_MODE=dev`) that is refused in production. Moving to Azure later changes configuration (connection string, Entra app registration), not code.

## Delivery plan

Each milestone ends with something running on real program data.

| # | Milestone | Requirements | Exit check |
|---|---|---|---|
| 0 | **Calculation engine** (done) | §5, CAL-00, NFR-05, NFR-11 | Parity with v3 on all lines, items and dashboard figures |
| 1 | **Foundations** (done; Entra sign-in deferred until hosting): repo CI, database schema, Entra sign-in, roles, audit log, program + venues + reference lists | PRG-01–04, NFR-01–04, INT-04 | A user signs in and sees only their program and venues |
| 2 | **Catalog and rate cards** (done; import described in RATE_CARD_IMPORT.md): catalog, versioned client rates, Excel import with load log, supplier rates, estimated cost margins | RCT-01–05, RCT-07, INT-01 | The v3 rate cards load through the importer with the same load log |
| 3 | **Assumptions: versioning, preview, adopt** (done) | ASM-01–04, RPT-10 | Preview and adopt work end to end, as in the prototype |
| 4 | **Forecast lines and quantities** (done) | FCL-01–05 | One venue's labor, rental and per-unit rows priced live |
| 5 | **Commitments and POs by file import** (done; import described in FINANCE_IMPORT.md) | CMT-01–04 | Forecast matches the workbook for the same data |
| 6 | **Cockpit: KPIs, ladders, grids, breakdowns, model health** (web app, cockpit, lines, line detail and assumptions; screens built as the prototype shows them, to be refined after the app works end to end) | RPT-01–05, RPT-09 | The prototype's cockpit, on live data |
| 7 | **Snapshots and bridge** (done; see SNAPSHOTS.md) | SNP-01–02, RPT-06 | Month-on-month bridge reconciles to GP EAC |

Done after milestone 7: risk and contingency workflow with an approval threshold (RISKS.md), venue plans (VENUE_PLANS.md), an Imports screen for rate cards and finance records (upload, map columns, preview with load log, commit), and a Program settings page (name, as-of date, contingency budget, management reserve, drawdown approval limit), and a Rate cards screen (catalog with client-rate proposals, adoption and agreement status, costs and checks, supplier rates, change history). Team plan (TEAM_PLAN.md): program team positions costed from pay, feeding one line per workstream.

Later: delegation-of-authority matrix, venue planning roll-up, schedule-based phasing, price / volume bridge, finance connector.

## Open questions that block early milestones

From §9.3 of the requirements, these affect milestones 1–5:

1. Do client rates vary by region or venue? (affects the client-rate schema in milestone 2; for now one client rate per item per program)
2. Which finance / ERP system issues POs, and what export does it offer? (milestone 5 import format; **2026-12-10**: no export yet and the final format comes later, so the importer is driven by a column mapping and needs no code change when it arrives)
3. Who may adopt Proposed versions and mark rate cards Agreed? (The answers below are now the starter roles' rights; since Roles & Rights each program changes them on its own setup screen, and `rates.manage` is split into `catalog.manage` and `client_rates.manage`. **answered for assumptions, 2026-12-10**: `assumptions.propose` = Program Director, Finance lead, area managers; `assumptions.adopt` = Program Director, Finance lead, Steering Committee. Rate cards: `rates.manage` = Program Director, Finance lead. Commitments, POs and invoices (**confirmed 2026-12-10**): `commitments.manage` = Program Director, Finance lead)
4. Which rate applies where the two cards differ for the same code? (milestone 2 load rules)

Calculation questions found while building the engine are in [CALCULATIONS.md](CALCULATIONS.md).
