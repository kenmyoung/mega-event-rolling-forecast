# Program setup

A program is configured entirely through data (CLAUDE.md). Setting one up:

1. **New program** (system admin, from the program list or the menu): name, short code, client, currency, as-of date and phasing window. Currency and the phasing window must be given; the as-of date starts as today; stage starts as Pursuit; contingency budget, management reserve and the drawdown approval limit start at 0. Every new program has its tiers and roles in place from the first moment:
   - the tier lists with the starter percentages (see [Tiers](#tiers));
   - the starter roles with their rights (see [Roles & Rights](#roles--rights));
   - the starter units in its Units list (see [Lists](#lists)).

   It can instead copy parts of another program's setup:
   - roles and their rights (never the people);
   - tier percentages;
   - lists: the names in each list and their order, without retired values (instead of the starter units);
   - assumptions that are not retired, at their adopted values. The person creating the program becomes their owner.
   - day types and holidays: its day types, holidays and shifts, without retired ones. Their uplifts come across only when assumptions are copied too.

   Venues, team, rate cards, lines, purchase orders, invoices and risks are never copied. The creator is put in charge: they get the first role that can manage both roles and members.
2. **Program setup** screen, tab by tab. Each tab shows only to people with the right to change it:
   - **Venues** (`venues.manage`): code, name, kind and the Venue Owner (anyone on the program team, or Nobody yet). The Venue Owner keeps the rest of the venue on its Venue plan page (see [VENUE_PLANS.md](VENUE_PLANS.md)). The rules are under [Venues](#venues) below.
   - **Lists** (`reference.manage`): the program's values for each of the seven lists. See [Lists](#lists).
   - **Team** (`members.manage`): add people by name and work email, and give them one or more of the program's roles. People are matched by email when Microsoft sign-in arrives. Until then, the developer sign-in lists them in development.
   - **Roles & Rights** (`roles.manage`): the program's roles and what each may do. See below.
   - **Tiers and phasing** (`program.manage`): the low and high percentages of every tier, the phasing window and currency. Tier names and order cannot be changed.
   - **Day types** (`catalog.manage`): the days and shifts that price labor differently, the holiday list, and the uplift assumptions used where a client card or supplier quote has no price for a day type or shift. See [Day types, holidays and shifts](#day-types-holidays-and-shifts).
3. **Program settings**: name, short code (can be changed; everything the program holds is linked by a hidden id, not the code), client, stage, as-of date, contingency budget, management reserve and drawdown approval limit.
4. **Imports**: rate cards, then purchase orders, supplier invoices and client invoices as they arrive.

API: `POST /programs` (with optional `copyFrom: { programId, parts }`), `GET/POST /users`, the venue routes, the list routes (below), `PATCH /programs/:id` (settings, code, and `bands` for tier percentages), `GET/POST /programs/:id/roles`, `PATCH/DELETE /programs/:id/roles/:roleId`, `GET/POST /programs/:id/members`, `DELETE /programs/:id/members/:userId/:roleId`, and `GET/PUT /programs/:id/day-rates`.

## Roles & Rights

Access has two parts, and only one of them is fixed.

- **Rights are a system list.** They are the things the application can allow, 25 in all (`RIGHTS` in `packages/domain/src/roles.ts`, with the wording shown on screen in `RIGHT_LABELS`). A right exists because code checks it, so rights are added by a release, never by a program.
- **Roles are program data.** A role is a name the program chooses, the rights it holds, and which venues those rights reach (all venues, or only venues the person is assigned to as Venue Owner or Install Manager). Roles live in the `roles` and `role_rights` tables. A membership links a person to a role by id (`program_members.role_id`), and the database only accepts a role of the same program.

Nothing in the application refers to a role by name. Renaming "Program Director" changes nothing about what its holders can do. The starter roles (`STARTER_ROLES`) are only what a new program is seeded with: Steering Committee, Program Director, Finance / Commercial lead, Production / Install / Logistics manager, Venue Owner, Install Manager, Executive viewer and HR. From then on they are the program's own rows and can be renamed, changed or deleted.

Rules:

- A person can hold several roles. Their rights add up. Their venue access is the widest among their roles that can see the forecast; a role that cannot see the forecast never widens it.
- Without the right **See the forecast** a person gets no forecast lines or venue plans, whatever else they hold.
- Role names are unique within a program, ignoring capitals. A role cannot be deleted while someone holds it.
- A change to a role's rights applies on the holder's next request, and is recorded in the audit log with the rights before and after.
- **Lock-out protection.** A program must always have at least one member whose roles let them both manage roles and rights and add and remove team members. Removing a membership, or taking a right off a role, is refused when it would break that.
- The system admin sits outside roles: they can do everything in every program, and are the only ones who create programs.
- On the Rate cards screen the item form is split by right. **Maintain the catalog…** opens an item's details, its supplier quotes and the Suppliers tab; **Propose, adopt and agree client rates** opens its client prices and status. Someone with one of them sees the other part read only. See [Catalog, rates and suppliers](#catalog-rates-and-suppliers).

## Tiers

Tiers say how firm a figure is. They are system lists: the names and their order are the same in every program and cannot be changed, because stored rows, rates and the calculation refer to them. A program sets only the low and high percentages, and the low can never be above the high.

| List | Tiers, least firm first | Starter low / high % | Used by |
| --- | --- | --- | --- |
| Quantity | Allowance, Estimate, Submitted, Approved, Actual | −30/+25, −15/+15, −10/+10, −5/+5, 0/0 | Forecast lines (a line's rows are at its tier; a Fixed line's amount is ranged by it), workstream teams on the team plan |
| Client rate | Draft, Submitted, Agreed | −10/0, −5/0, 0/0 | Client rates |
| Supplier rate | Estimated, Quoted, Signed | −10/+25, −5/+10, 0/+2 | Supplier cost basis, expense rows |
| Cost commitment | Margin assumption, PO issued, Invoiced | −15/+30, −2/+5, 0/0 | Cost outside the rate cards |

Percentages are stored one row per tier in `tier_bands`. The database refuses a tier that is not in its list, and every field that holds a tier (`forecast_lines.tier`, `team_workstreams.tier`, `client_rates.agreement`, `expense_rows.basis`) refuses any other value, as does `programs.stage` (Pursuit, Awarded, Contracted). A supplier quote's own state (Quoted, Signed, Expired) is not a tier list: Expired quotes are simply ignored when the cost basis is worked out. There is no revenue commitment list any more: every line matures through the quantity tiers (see [VENUE_PLANS.md](VENUE_PLANS.md#line-maturity)). Percentages a program set for it before are kept in `tier_bands` and read by nothing.

## Lists

A program list is a fixed list whose values are the program's own. The application has seven (`REFERENCE_LISTS` in `packages/domain/src/lists.ts`); a program cannot add a list, only values.

| List | What it holds | Used by |
|---|---|---|
| Workstreams | The major bodies of work | Forecast lines, team positions, client invoices on a team |
| Revenue categories | The kind of revenue a line earns | Forecast lines (Category) |
| Expense categories | The kind of cost a line carries | Nothing yet: lines gain the field when they are reworked |
| Units | Units of measure | Catalog items, mix profiles and assumptions (Per), all true links; expense rows |
| Phases | Periods of work at a venue | Venue windows (a true link); labor quantity rows (by name, and through the window a row is placed on) |
| Disciplines | The trade a catalog item belongs to | Catalog items (a true link) |
| Clusters | Groupings of venues | Venues (a true link) |

Rules, all enforced by the API and the database:

- **The name is the only visible key.** A value also has a hidden generated id. Names are trimmed, and must be different within a list ignoring capitals and end spaces ("Each" and "each " are the same name). The same name may be in two lists.
- **Starter values.** Every new program starts with the Units in `STARTER_LIST_VALUES`. The other lists start empty. Copying lists from another program takes that program's names and order instead.
- **Add** one value, or paste several, one per line. Names already in the list are skipped and reported.
- **Rename** changes the name everywhere it is used, in the same step.
- **Order** is the program's: move a value up or down. Pickers show the list in that order.
- **Retire** takes a value out of the pickers. Records that have it keep it, and it can be restored. A retired value cannot be put on a record that does not already have it.
- **Delete** only works while nothing uses the value. The screen shows where each value is used and offers Delete only when that is nowhere; the API refuses otherwise and says what uses it.
- Every change is recorded in the audit log.

There is no Subcategories list and no Subcategory field.

Every field that holds a list value holds it as a true link (a stored id with a database foreign key), so a rename needs no carrying and the in-use check counts the links. A workstream that team positions use is retired, not removed.

A rate-card import that names a unit or discipline the lists do not have shows it in the preview and adds it on commit (see [RATE_CARD_IMPORT.md](RATE_CARD_IMPORT.md)).

API: `GET /programs/:id/reference` (`?list=` for one list, `?usage=1` to include where each value is used), `POST /programs/:id/reference`, `POST /programs/:id/reference/bulk`, `PUT /programs/:id/reference/order`, `PATCH /programs/:id/reference/:itemId` (`value`, `retired`) and `DELETE /programs/:id/reference/:itemId`.

## Venues

A venue is one record (`venues`). Its windows are records of their own (`venue_windows`, see [VENUE_PLANS.md](VENUE_PLANS.md#venue-details-and-windows)). The shared rules live in `packages/domain/src/venues.ts`.

| Field | Kind | Notes |
|---|---|---|
| Code | Typed by you | Required, at most 32 characters, different from every other venue in the program ignoring capitals and end spaces. Can be changed: lines, plans and windows link to the venue by its hidden id |
| Name | Typed by you | Required, at most 200 characters, different from every other venue the same way |
| Kind | System list | **Venue** or **Program-wide**. A program has one Program-wide venue at most; it holds the lines that belong to no single venue. The app creates it the first time such a line is added, and its code and name can be changed |
| Venue Owner, Install Manager | Links to team members | Picked from the program team |
| Cluster | Link to the Clusters list | Picked on the venue's page. A retired cluster stays on the venues that have it; a cluster can be deleted only while no venue has it |
| Plan status | System list | Draft, Submitted, Signed off, checked by the database |
| Status | Active or Retired | See below |

- **Paste several.** Program setup › Venues › Paste several takes one venue per line: code, name and, optionally, cluster (tab or comma between them, so a block copied from a spreadsheet works). Every line is checked and shown before anything is added: a code or name that is taken or repeated in the paste, a field that is too long, or a cluster that is not in the Clusters list stops the whole paste. Owners, details and windows are added afterwards on each venue.
- **Remove or retire.** A venue can be removed only while it has no forecast lines. One with lines is **retired** instead: it keeps its lines, plan and history and its lines stay in the forecast, it is not offered for new lines or for moving a line to it, and the Venue plans list leaves it out unless **Show retired** is ticked. Restoring brings it back. The Program-wide venue cannot be retired.
- **Team.** A person cannot be taken off the program team while a venue names them as Venue Owner or Install Manager. The refusal lists the venues; give those venues someone else first. Taking away one of several roles is not affected.
- **Never copied.** Venues are not copied into a new program.
- **Audit.** One entry per venue added, changed, retired, restored or removed, and one per window added, changed or removed.

API: `GET/POST /programs/:id/venues`, `POST /programs/:id/venues/paste` (`{ venues: [{ code, name, cluster }] }` with the cluster by name, all or nothing), `PATCH/DELETE /programs/:id/venues/:venueId`, `POST /programs/:id/venues/:venueId/retire` (`{ retired, version }`).

## Assumptions

An assumption is a named figure other records point at: a revenue estimate, a margin, an uplift, a rate or a unit cost. It is one record (`assumption_defs`) with the versions of its value beneath it (`assumptions`). The rules live in `packages/domain/src/assumptions.ts`.

| Field | Kind | Rule |
|---|---|---|
| Key | Generated | The app gives the next one in the program: A-001, A-002 and so on. It never changes and is never handed out again. Assumptions loaded before keys were generated keep the key they had |
| Description | Typed | Required. It is what people read |
| Purpose | System list | Revenue estimate, Margin, Labor uplift, Team cost rate, Unit cost, Other. Decides which fields offer the assumption and how its value reads |
| Value type | System list | Percentage, Money, Number. Set by the purpose; chosen only for Other. A percentage is typed as 25 and stored as 0.25. Money is always in the program's currency |
| Per | Link to the Units list | Optional, for Money and Number only |
| Owner | Link to a person | Required, someone on the program team; whoever adds the assumption by default. A person who leaves the team stays shown as the owner, marked as no longer on the team |
| Status (of a version) | System list | Active, Proposed, Superseded, Retired |
| Version number | Generated | 1, 2, 3 within the assumption |

Which field takes which purpose (`ASSUMPTION_USES`):

| Purpose | Value | Fields that offer it |
|---|---|---|
| Revenue estimate | Money | A forecast line's Revenue assumption |
| Margin | Percentage | A forecast line's Margin assumption; a catalog item's Estimated cost margin |
| Labor uplift | Percentage | Day type and shift uplifts |
| Team cost rate | Percentage | A team position's Benefits and Bonus; a one-time team cost based on salary |
| Unit cost | Money | An expense row's unit cost; a one-time team cost per person |
| Other | Percentage, Money or Number | Nowhere. A figure kept on record |

Rules, enforced by the API and the database:

- **A field takes only its purpose.** Every picker lists the live assumptions with the purpose its field takes, and the API refuses any other. A value already on a record can be saved as it is.
- **Value limits.** A margin is below 100%. A revenue estimate, unit cost, labor uplift and team cost rate are zero or more. Other takes any number.
- **A value changes by a proposal that is then adopted** (`assumptions.propose`, `assumptions.adopt`, both with `costs.view`). Someone who may adopt adds a new assumption Active; someone who may only propose adds it Proposed. An assumption with only a proposal can be picked; it counts as zero until adopted and the picker says so.
- **Description, owner and Per** are changed directly by someone who may adopt, and the change is kept in the assumption's history.
- **Purpose and value type** can change only while nothing uses the assumption, and only to a purpose its values fit.
- **Retire, never delete.** Retiring is refused while anything uses the assumption (lines, catalog items, day types and shifts, team positions, one-time team costs, expense rows) or a proposal is open. A retired assumption can be restored with its value.
- **Paste several** on the Assumptions page: one per line as description, purpose, value. The rows are read and shown first, and nothing is added until every row is right. The person pasting owns them.
- A new program starts with no assumptions. Copying them from another program takes every assumption that is not retired, at its adopted value, as version 1 with the same key, description and purpose; the person making the copy owns them.

Every field that picks an assumption stores a link to it, and the in-use check counts the links.

API: `GET /programs/:id/assumptions` (`?include=retired`), `POST /programs/:id/assumptions`, `POST /programs/:id/assumptions/bulk`, `POST /programs/:id/assumptions/proposals`, `/adopt`, `/discard`, `PATCH /programs/:id/assumptions/:key`, `POST /programs/:id/assumptions/:key/retire`, `/reactivate`, and `GET /programs/:id/assumptions/:key/history`, `/events`.

## Day types, holidays and shifts

Program setup › **Day types** holds three sets of records. Each is the program's own, each has a hidden id that everything links to, and every change is one entry in the audit log per day type, holiday or shift.

- **Day types.** A name (unique in the program, ignoring capitals), the days of the week it covers, whether it covers the holiday list, and an optional client and supplier uplift. There is no code and no order: a day of the week belongs to one day type at most, one day type at most covers holidays, and a holiday always prices as a holiday. A program can have up to eight. Days no day type covers use each rate's base price.
- **Holidays.** One record per date, with an optional name. Type them or paste two columns (date, name).
- **Shifts.** The list a labor row's Shift is picked from. Every program starts with the two in `STARTER_SHIFTS`: the first is the **standard shift**, which prices at each day's own price and takes no uplift; the other prices at the higher of the day's price and its own. A program can add shifts, each with its own uplifts and its own price column on rates. The standard shift can be renamed, not retired or removed.
- **Uplifts** are picked from the live assumptions with the purpose Labor uplift and stored as links.

Rules, enforced by the API and the database:

- **Renaming is free**: rates and rows hold the id, so the new name shows everywhere.
- **Changing what a day type covers, or the holiday list, reprices labor rows.** Saving first shows how many rows in the forecast would change and asks before it goes ahead. If any of them belongs to a line the client has approved, the save is refused until a new plan version, or a revision of the line, is started, so an approved charge never moves.
- **Removing.** A day type can be removed only while no client rate or supplier quote holds a price for it. Otherwise it is **retired**: it covers no days (they go back to the base price or another day type), its prices are kept, and restoring it brings them back. A shift can be removed only while no labor row is on it and no rate holds a price for it; otherwise it is retired: it is no longer offered for new rows, and rows already on it keep it and its price.
- **Prices** by day type or shift live on Rate cards, per item and per supplier quote, or come from the importer. A price is accepted only on an item priced as Labor and only for a live day type or shift of the same program. A price already held for a retired one is carried through later versions as it is.
- A new program starts with no day types and no holidays. Copying **Day types and holidays** from another program takes its day types, holidays and shifts, without the retired ones; their uplifts come across only when assumptions are copied too.
- Saving a program's first day type retires the per-row labor uplift. See [CALCULATIONS.md](CALCULATIONS.md#day-type-labor-rates).

API: `GET /programs/:id/day-rates`, `POST /programs/:id/day-rates/preview` (how many rows a set would reprice), `PUT /programs/:id/day-rates` (the whole set with the program version; a day type or shift with an `id` is an existing one, one without is new, one left out is removed).

## Catalog, rates and suppliers

The Rate cards screen holds the program's catalog items, their client rates, supplier quotes, supplier assignments and the suppliers themselves. Nothing here is copied from another program, and every record's change is one entry in the audit log.

- **Items.** The **code** is typed (it is the rate card's code) and must be different from every other item and mix in the program, ignoring capitals and end spaces. A code can be changed; quantity rows, team positions and mix or recipe links hold the item itself, so nothing needs carrying. **Description** and **Unit** are required. **Unit** and **Discipline** are picked from the program's lists and stored as links, so a rename on the Lists screen shows on every item, and a retired value stays on the items that have it. **Side** (`ITEM_SIDES`: sell, cost only, both) and **Pricing model** (`PRICING_MODELS`: labor, rental, per unit) are fixed lists the database checks. **Estimated cost margin** is picked from the live Margin assumptions and stored as a link; it costs the item while it has no supplier quote. **Variant of** links a variant to its parent item.
- **What an item can stop being.** The pricing model changes only while no quantity row or team position uses the item, because each takes its shape from it. An item cannot become cost only while it has a client rate, is in a mix or is on a quantity row, and cannot stop having a cost side while it is a component in a recipe. A parent cannot be deleted while it has variants.
- **Delete or retire.** An item is deleted only while nothing uses it (no client rate, supplier quote, supplier assignment, recipe, mix, variant, quantity row or team position). Otherwise it is **retired**: it leaves the pickers, stays on the records that have it and keeps pricing them, and can be restored. Mixes work the same way against quantity rows.
- **Suppliers** are records of their own with a name, a description and an address, kept on the **Suppliers** tab. The name must be different from the others, ignoring capitals and end spaces. Renaming is free: quotes link to the supplier, so the new name shows everywhere. A supplier is deleted only while it has no quotes, no assignments and no purchase orders; otherwise it is retired, which stops it being offered for new quotes, new assignments and new purchase orders and keeps the ones it has. The Suppliers tab shows how many of each a supplier has.
- **Supplier quotes.** Status is one of `SUPPLIER_RATE_STATUSES`. A supplier has **one live quote per item**: a second is refused unless it replaces the first, which then becomes Expired. A quote says only what the supplier charges: it carries no share of volume.
- **Supplier assignments** say who does the work. Each has a place (the whole program, one venue, or one Rate card line), a cover (one catalog item, every item of one discipline, or everything) and its suppliers: one, or several with a share each that add up to 100%. There is one assignment for each place and cover. A quantity row is costed from the assignment closest to it: its line's, then its venue's, then the program's; at the same place the item's, then its discipline's, then the one for everything. With none, an item with one quote is costed from it, and an item with several is costed at its dearest quote and listed under Needs attention until someone assigns it. Where the assigned supplier has no quote for the item, the row falls back to the item's estimated cost margin and is listed too. Program-wide assignments are kept on the **Assignments** tab of Rate cards, which also lists the ones made on venues and lines; a venue's are on the **Suppliers** card of its page and a line's on the **Suppliers** card of the line. Only who gets the work can be changed afterwards; for another place or cover, remove the assignment and add another. Removing takes a reason. A line's own assignments go with the line when it is deleted or stops being a Rate card line, and a venue's go with the venue. A purchase order does not have to be with the assigned supplier: where it is not, the line's Suppliers card says so. The rule itself is in [CALCULATIONS.md](CALCULATIONS.md#supplier-assignment-departs-from-the-v3-workbook).
- **Client rates** move through `RATE_LIFECYCLES` (proposed, active, superseded); the database checks the value.
- **Recipes and mixes.** A recipe component must have a cost side, cannot be retired when added, and cannot lead back to its own item. A mix's description, unit and components can be changed, its code too; its shares total 100%.
- **Rights.** `catalog.manage` covers item details, supplier quotes, supplier assignments (on the tab, a venue or a line) and suppliers; reading assignments needs `costs.view`. `client_rates.manage` covers client prices and their status. The API checks each on its own.

API: `GET/POST /programs/:id/catalog`, `PATCH/DELETE /programs/:id/catalog/:itemId`, `POST /programs/:id/catalog/:itemId/retire` (`{ retired, version }`); `GET/POST /programs/:id/suppliers`, `PATCH/DELETE /programs/:id/suppliers/:supplierId`, `POST …/retire`; `POST /programs/:id/supplier-rates` (`replace: true` to expire the supplier's live quote for the item); `GET/POST /programs/:id/supplier-assignments` (`venueId` or `lineId` or neither, `itemId` or `disciplineId` or neither, `suppliers: [{ supplierId, share }]` with shares as fractions), `PATCH …/:assignmentId` (`suppliers`, `version`), `DELETE …/:assignmentId` (`reason`, `version`); `GET/POST /programs/:id/mixes`, `PATCH/DELETE /programs/:id/mixes/:mixId`, `POST …/retire`. Items are written with `unitId`, `disciplineId` and `parentId`; reads give the names beside the ids.

## Forecast lines, quantity rows and cost rows

Lines are added on the Forecast lines page (`lines.manage`), not on Program setup, but they are built from what Program setup holds. The shared rules live in `packages/domain/src/lines.ts`.

| Field on a line | Kind | Notes |
|---|---|---|
| Code | Given by the app | `L-001`, `L-002` and so on, the next number after the highest the program has had (a deleted line's number is not used again). Never typed and never changes. Lines from before this rule keep the codes they had |
| Description | Typed by you | Optional, at most 120 characters, shown beside the code |
| Venue | Link to a venue | Required, except on a new Expense line, which goes to the Program-wide venue when none is picked |
| Workstream | Link to the Workstreams list | Required |
| Revenue category | Link to the Revenue categories list | Required on Rate card and Fixed lines. An Expense line has none; a line that becomes an Expense line gives it up |
| Expense category | Link to the Expense categories list | Required on Expense lines, optional on the others |
| Commercial model | System list | Rate card, Fixed or Expense, checked by the database. It can change only while the line is at Allowance, and a line can become Fixed or Expense only once it has no quantity rows |
| Tier | System list, moved by steps | Allowance, Estimate, Submitted or Approved. Never typed: it moves with **Mark estimate ready**, and with the venue plan's or the line's own Submit and Approve (see [VENUE_PLANS.md](VENUE_PLANS.md#line-maturity)). An Expense line has none |
| Amount | Typed by you | Fixed lines only: what is submitted to the client and approved. Until the line leaves Allowance the forecast counts the revenue assumption |
| Owner | Link to a person | Someone on the program team, or nobody. Starts as whoever adds the line when they are on the team. A person who leaves the team stays shown as the owner, marked as having left; Forecast lines can list those lines |
| Revenue assumption, Margin assumption | Links to assumptions | Offered by purpose. An Expense line takes no revenue assumption |

- **Paste several.** Forecast lines › Paste several takes one line per row, in the order description, venue code, workstream, commercial model, revenue category, expense category, start month, end month (tab or comma between them). The venue is matched by its code and the workstream and categories by their names, ignoring capitals; an empty commercial model means Rate card; months are `YYYY-MM` and can be left off. Every row is checked and shown before anything is added, and one wrong row holds the whole paste back. At most `LINE_PASTE_MAX` rows at a time. Each new line gets the next code and the person pasting as its owner. There is no paste for quantity rows.
- **Delete.** A line can be deleted only while no purchase order, supplier invoice, client invoice, risk or contingency drawdown points at it, and never while it is Submitted or Approved. The refusal says what holds it. A line with client invoices cannot become an Expense line.
- **Move.** A line cannot move to another venue while its labor rows are on a window, or while it is Submitted or Approved.

**Quantity rows** have no type of their own. A row is for one catalog item or one mix, and the item's pricing model gives the row its shape:

| The item is priced as | The row takes | Also on the row |
|---|---|---|
| Labor | Crew and days | Shift (starts on the standard shift), a window at the line's venue or a phase, billable (starts ticked) |
| Rental | Units and days | Nothing else |
| Per unit, or a mix | A quantity in the item's unit | Nothing else: no days, and not on the plan by day |

- A row can be for an item that is live and has a client price side, or for a live mix. A retired item stays on the rows that have it.
- A row's item can change only to one with the same pricing model, so the row keeps its shape.
- A row has no tier of its own: it is at its line's tier. Rows on a line still at Allowance are priced and shown but not counted until the estimate is marked ready. A Fixed line takes no quantity rows.
- A labor row on a window has no phase of its own: it shows its window's. A labor row with no window can pick a phase from the Phases list; taking a row off a window leaves it with that window's phase.
- An uplift typed on a row is no longer entered. A row that has one from before keeps it until someone clears it, in the row's trace on the line page.
- A row from before rows were linked whose code matched no item is kept with that code, shows **Not in the catalog** and is not priced until it is given an item of its shape.

**Cost rows** on an Expense line: Unit is a link to the Units list (optional), the unit cost assumption is a link offered by purpose, and Basis is a system list.

API: `POST /programs/:id/lines` (no code in the body; `workstreamId`, `revenueCategoryId`, `expenseCategoryId`, `ownerId`, and the assumption keys), `POST /programs/:id/lines/paste` (`{ lines: [{ description, venue, workstream, model, revenueCategory, expenseCategory, startMonth, endMonth }] }`, answers the ids and codes added), `PATCH/DELETE /programs/:id/lines/:lineId`; rows are written with `itemId` or `mixId`, and reads give `shape`, the item's code, pricing model and discipline, and `inCatalog`; cost rows are written with `unitId`.

## Purchase orders, invoices, risks and drawdowns

These records are entered on **POs & invoices** and **Risk & contingency**, or loaded through Imports ([FINANCE_IMPORT.md](FINANCE_IMPORT.md)). None is copied from another program.

| Record | Field | Kind | Rule |
|---|---|---|---|
| Purchase order | PO number | Typed by you | Finance's number. Different from every other order in the program, ignoring capitals and end spaces. Can be corrected |
| | Supplier | Link to a supplier | Required. Picked from the suppliers that are not retired; an order keeps a supplier that is retired later |
| | Description | Typed by you | Optional, at most 120 characters, shown under the PO number |
| | Line | Link to a forecast line | Required, any line |
| | Status | System list | Open, Closed or Cancelled (`PO_STATUSES`), checked by the database |
| | Revenue covered | Typed by you, suggested by the form | The part of the line's revenue this order's cost pays for. Not asked for on an Expense line |
| Supplier invoice | Invoice number | Typed by you | Different from every other invoice of the same supplier, ignoring capitals and end spaces, so one supplier's invoice cannot be entered twice on two orders |
| Client invoice | Invoice number | Typed by you | Different from every other client invoice in the program, ignoring capitals and end spaces. It is not changed afterwards: remove the invoice and enter it again |
| | Line | Link to a forecast line | A line that earns revenue (Rate card or Fixed) |
| Risk | Code | Given by the app | R-001, R-002 and so on. Never typed, never changed, never used again after a delete |
| | Status | System list | Open, Occurred or Closed (`RISK_STATUSES`), checked by the database |
| | Owner | Link to a person | Someone on the program team, or nobody. Starts as whoever adds the risk when they are on the team. A person who leaves the team stays shown, marked as having left |
| | Line | Link to a forecast line | Optional |
| Drawdown | Number | Given by the app | D-001 and up, in the order drawdowns are logged |
| | Status | System list | Pending, Approved or Rejected (`DRAWDOWN_STATUSES`), checked by the database |

- **Revenue covered.** The forecast estimates a line's cost from its margin. An order replaces that estimate for the revenue it covers: the forecast stops estimating cost for the covered part and counts the order instead. At zero, the order's cost is added on top of the line's estimated cost. The form on POs & invoices suggests the order's value divided by one minus the margin the forecast applies to the line's uncovered revenue, and never more than the line's revenue. A 6,000 order on a line at 40% margin suggests 10,000. The figure is filled in on the form and can be overtyped; nothing in the calculation fills it in, so an order created through the API or an import with no figure starts at zero.
- **Supplier.** A new order cannot pick a retired supplier. A supplier that has orders is retired, not deleted. An order can be moved to another supplier unless one of its invoice numbers is already on that supplier.
- **Delete.** An order that has supplier invoices is not deleted: cancel or close it, or remove its invoices first.
- **Over-invoicing** an order stays allowed and is flagged on the order and in the cockpit.
- **Client invoiced above revenue.** Client invoices on a line can add up to more than the line's revenue. The line then shows the check **Client invoiced above revenue** (where the forecast's own check is OK), its page says so, and the cockpit counts it under Needs attention. The forecast still counts the line's revenue, not the extra. This flag is raised by the application around the engine's results; the calculation is unchanged.
- **Paste several risks.** Risk & contingency › Paste several takes one risk per row, in the order title, probability, minimum, most likely, maximum, line code, owner (tab or comma between them). The probability is a percentage from 0 to 100, with or without the sign. The line code and the owner can be left off; the owner is matched to a team member's name, and an empty one is the person pasting. Every row is checked and shown before anything is added, nothing is added while a row is wrong, and a paste adds at most 200 risks. Pasted risks start Open.
- **Rights.** `commitments.manage` now reads **Record purchase orders and invoices**. Who holds what is unchanged.

API: `POST /programs/:id/purchase-orders` (`poNumber`, `supplierId`, `description`, `lineId`, `amount`, `sellValueCovered`, `status`, `issuedOn`, `note`), `PATCH/DELETE /programs/:id/purchase-orders/:id`, `POST /programs/:id/purchase-orders/:id/invoices`; `GET/POST /programs/:id/commitments` for client invoices (the route, the import kind `client_commitments`, the right `commitments.manage` and the field `sellValueCovered` keep their names so saved import layouts and callers keep working; people read Client invoices and Revenue covered); `POST /programs/:id/risks` (no code in the body; `ownerId`), `POST /programs/:id/risks/paste` (`{ risks: [{ title, probability, min, mostLikely, max, lineCode, owner }] }`), `POST /programs/:id/drawdowns` (answers the number).

## Team plan

The team plan's records and their rules are in [TEAM_PLAN.md](TEAM_PLAN.md).

| Record | Field | Kind | Rule |
|---|---|---|---|
| Position | Code | Given by the app | P-001 and up. Never typed, never changed, never used again after a delete |
| | Workstream | Link to the Workstreams list | Required; a retired workstream is not offered. Can change unless either team is with the client or approved |
| | Charge-out role | Link to a catalog item | Optional; an item priced as Labor that is not retired (a retired one stays where it is) |
| | Employment | System list | Employee or Contractor, checked by the database. Cannot change while the position has people or payroll actuals |
| | Benefits, Bonus | Links to assumptions | Optional; Team cost rate assumptions |
| Person | Status | System list | Confirmed or Offer |
| | End reason | System list | Resigned, Terminated, Moved or End of role |
| | Replaces | Link to a person | Someone on the same position with a last day; replaced at most once |
| | Moved from | Link to a person | Set by Move |
| One-time cost | Name | Typed by you | Different from every other rule, ignoring capitals and end spaces |
| | Worked out as, Applies to | System lists | % of salary or Per person; Employees, Contractors, All or Picked positions |
| | Assumption | Link to an assumption | Team cost rate for % of salary, Unit cost for per person |
| | Picked positions | Links to positions | A deleted position comes off; refused while it is the only one picked |
| Workstream team | Tier | System list | Allowance, Estimate, Submitted, Approved; moved by ready, submit, approve and revise |
| Payroll actual | Person | Link to a person | Someone on that position |

- **Delete.** A position with people or payroll actuals cannot be deleted; nor can a position in an approved team with no revision open, or one the client approved while a revision is open. A person whom someone replaces or was moved from cannot be deleted.
- **Item code changes** need nothing carried to positions, and an item used as a charge-out role is retired, not deleted.

API: `POST /programs/:id/team/positions` (no code in the body; `workstreamId`, `roleItemId`, assumption keys), `POST /programs/:id/team/positions/bulk` (each with `workstreamId` or a `workstream` name), `POST /programs/:id/team/teams/:teamId/steps/(ready|unready|submit|approve|revise)` (`{ version }`), `POST /programs/:id/team/people/bulk` (`{ people: [{ positionCode, name, startDate, endDate, status, fte, annualSalary, dayCost }] }`), `POST /programs/:id/team/people/:personId/move` (`{ positionId, startDate, version }`); client invoices take `lineId` or `teamId`.

## Starting from a blank database

`pnpm db:reset` backs the database up, drops every table, rebuilds them empty with no demo data, and adds one system admin so someone can sign in and create the first program:

```
pnpm db:reset --email you@example.com --name "Your Name"
```

Without the options the admin is `admin@example.com`. `pnpm db:migrate` on its own never removes data: updating an existing database keeps every member's rights and every tier's percentages (see CHANGELOG).
