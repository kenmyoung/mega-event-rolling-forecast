# Venue plans

A venue plan is one venue's Rate card lines and their quantity rows, shown at client rates to every role. The plan is how those lines go to the client: a line at a venue is submitted and approved with its venue's plan, never on its own.

## Workflow

| Status | Action | Effect on the venue's Rate card lines |
| --- | --- | --- |
| Draft | Submit to client | Lines at **Estimate** move to **Submitted**. A line being revised goes to the client as a revision |
| Submitted to client | Record client sign-off | Lines at **Submitted** move to **Approved**. A revision with the client becomes the approved figure |
| Client signed off | Start a new plan version | Plan version +1, back to Draft. Every Approved line opens a revision: the forecast keeps what the client approved until they sign off the new version |

- **A tier belongs to the line, not the row.** Every row of a line is at the line's tier (see [Line maturity](#line-maturity)).
- **Only ready estimates go to the client.** A plan cannot be submitted while one of its lines has quantity rows and is still at Allowance: the plan lists those lines, and someone who can change lines marks each estimate ready (there is a button on the plan for them). A line with no rows yet stays at Allowance and is left out of the submission.
- While a plan is signed off, the rows of its lines cannot be added, changed or deleted (409). A submitted plan can still be edited.
- **A new plan version keeps the approved figures.** When a version is started, each approved line's rows are kept as they were approved, and the forecast counts those. The rows on the plan are the working copy; they show beside each the value the client approved, and count once the client signs off the new version.
- The moves are fixed and the same in every program (`PLAN_TIERS` in `packages/domain/src/tiers.ts`); there is no setting.
- Submitting, and starting a new plan version, need the right **Submit to client** (`plan.submit`). Recording the sign-off needs **Record client approval** (`plan.approve`). A role limited to assigned venues can do this only on its own venues.
- Each step writes an audit event (`plan_submit`, `plan_sign_off`, `plan_reopen`) that says how many lines moved.
- **The Program-wide venue has no plan.** Its lines, and every Fixed line wherever it is, go to the client on the line itself.
- A venue cannot change kind (ordinary or Program-wide) while its plan is with the client or signed off, or while one of its Rate card lines is Submitted or Approved.

## Line maturity

Every line that earns revenue matures along one ladder: **Allowance, Estimate, Submitted, Approved**, and then **Actual** as the client is invoiced. The commercial model sets the path.

| Tier | Rate card line | Fixed line | The forecast counts |
| --- | --- | --- | --- |
| Allowance | Quantity rows are being entered | The amount is being worked out | The line's revenue assumption. Rows and an amount entered so far are shown but not counted |
| Estimate | The estimate is marked ready | Optional: the estimate is marked ready | The quantity rows at client rates, or the amount |
| Submitted | With the client, by the venue plan or the line | With the client | The same |
| Approved | The client signed off the plan, or approved the line | The client approved the amount | The same, and it is held: a change is a revision |
| Actual | Client invoices loaded from finance | Client invoices loaded from finance | The invoiced part shows as Actual, the rest at the line's tier |

- **Mark estimate ready** needs the right to create and change lines (`lines.manage`), and the line needs at least one quantity row, or an amount on a Fixed line. It can be taken back until the line or its venue plan is submitted.
- **A Fixed line** has an **Amount** and no quantity rows. It can go from Allowance straight to Submitted. Its cost comes from its margin assumption until purchase orders cover it.
- **A line with no venue plan** (a Fixed line, or a Rate card line on the Program-wide venue) has its own steps on its page: **Submit to client** (`plan.submit`) and **Record client approval** (`plan.approve`), the same two rights as a venue plan.
- **After approval a change is a revision.** Start a revision on the line (or a new version of its venue plan). The line stays Approved and the forecast keeps the approved rows or amount while the revision is edited and while it is with the client; the revised figure replaces it when the client approves.
- **What holds a line.** The commercial model can change only at Allowance, and a line can become Fixed or Expense only once it has no quantity rows. A line that is Submitted or Approved cannot be deleted or moved to another venue. An approved line with no revision open cannot be edited.
- **Client budgets, contracts and change orders are not entered.** The client's approval is the line reaching Approved, and a later change is a revision. Client invoices are the only client record (see [FINANCE_IMPORT.md](FINANCE_IMPORT.md)).
- Each step writes an audit event (`line_ready`, `line_unready`, `line_submit`, `line_approve`, `line_revise`).
- API: `POST /programs/:id/lines/:lineId/steps/:step` with `{ version }`, where the step is `ready`, `unready`, `submit`, `approve` or `revise`. A line's detail lists the steps the caller can take now (`steps`), and why it cannot be marked ready (`readyProblem`). The shared rules are in `packages/domain/src/maturity.ts`.

How the tier enters the figures is in [CALCULATIONS.md](CALCULATIONS.md#line-maturity-departs-from-the-v3-workbook).

## Venue details and windows

Program setup creates a venue and names its **Venue Owner**. Everything else about
the venue is kept on its Venue plan page:

| Card | Holds | Who edits |
| --- | --- | --- |
| Venue details | Address (two lines, city, region, postal code, country), venue contact (name, phone, email), Install Manager, cluster (picked from the Clusters list) | The venue's Venue Owner, or anyone with `venues.manage` |
| Windows | Named date windows (name, phase, start, end) in the team's order | The same |

- The right to edit comes from being named Venue Owner on that venue, whatever the person's role
  (`canEditVenueDetails` in `packages/domain`). Everyone who can see the venue reads both cards.
- People with only venue roles see the venues where they are Venue Owner or Install Manager.

### Windows

A window is a named stretch of dates at a venue. Each is its own record (`venue_windows`), linked
to its venue.

- **Name.** Required, at most 60 characters, different from the venue's other windows ignoring
  capitals and end spaces. The name is the window's own: it is not a phase name.
- **Phase.** Optional, picked from the program's Phases list and stored as a link. A venue can
  have **several windows of the same phase** (three install windows, two derig windows). A window
  with **no phase is information only**: it shows on the calendar in a lighter style, holds no
  rows and never prices anything.
- **Dates.** Start and end are real calendar dates and the end may not be before the start.
  Windows may overlap or leave gaps; the card notes which windows overlap.
- **Order** is the team's own, with a **Sort by start date** button.
- **Labor rows are placed on a window.** A labor row picks one window at its line's venue from
  those that have a phase, and takes that window's phase. The picker is on the line page, in the
  add-row form and on the venue plan's rows. A row with no window keeps a phase of its own, shows
  "days not set", and is moved onto a window once one exists. Only labor rows have a window.
- **A window with rows on it is held.** Its phase cannot be changed or cleared and it cannot be
  removed until its rows are moved to another window. Its name and dates can change. A line cannot
  move to another venue while its labor rows are on a window.
- **A date change can reprice rows.** A labor row with no days entered starts on its window's
  first day, and days decide day-type prices. Saving windows first counts the labor rows whose
  days would land on different day types and asks before going ahead (**Save and reprice**). If
  any of them is a billable row of a line the client has approved, the save is refused until
  a new plan version, or a revision of the line, is started.
- Windows stay editable after client sign-off within that rule; the plan flags windows changed
  since sign-off.
- A phase that is renamed on the Lists screen shows under its new name on every window through
  the link. The window's own name does not change.
- API: `PUT /programs/:id/venues/:venueId/details` (`clusterId`), `POST
  /programs/:id/venues/:venueId/windows/preview` (the same body as a save; answers
  `{ rows, signedOff }`: the labor rows that would be repriced, and how many of them are billable rows on a signed-off plan) and `PUT /programs/:id/venues/:venueId/windows` (the whole list, in
  order, each `{ id?, label, phaseId, start, end }`; carries `version`). A quantity row carries
  `windowId`.

## Plan by day

Labor rows and rental rows are planned day by day: one number per calendar day (people for labor,
units for a rental). A row takes its shape from the pricing model of its catalog item, so these
are the rows on Labor items and on Rental items. A row on an item priced per unit, or on a mix,
keeps a single quantity and is not on the plan by day. The Quantities card groups rows the same
way: Labor, Rental, Per unit.

- **Chart.** The Plan by day card shows the venue's windows on top, then every labor row and every
  rental row on the same calendar, then two bar strips: **Crew on site** (people per day, all
  labor rows added) and **Rented units on site** (units per day, kept apart from crew). Weekends are
  shaded. **Weeks** shows crew-days and unit-days per week, with the busiest day of each week in
  the bars.
- **Entry.** **Edit days** turns the tiles into cells (Venue Owner, venue roles on their own venue,
  and the Program Director, while the plan can be edited). Drag or Shift-click to select days and
  type once to set them all; paste a run of numbers copied from a spreadsheet into a day; arrow keys
  move between cells. Fill tools for the row in use: fill a window on weekdays, Mon to Sat or every
  day; ramp across the selected days; copy another row times a scale; shift the row by ± days;
  clear the selected days. A row saves when you leave it. Days are only edited here; the line page
  shows the row's total and "planned by day".
- **How days are priced.** The calculation engine is unchanged; the API turns the days into the
  row's crew and days. Labor and rental rows: days = days with a quantity, crew (or
  units) = total ÷ those days, so the charge is the total crew-days or unit-days. Rental items are
  priced per unit hire from the days (see Pricing models in CALCULATIONS.md), with the minimum hire
  applied to each unit.
- **Rows with no days yet** (including rows from before this change) show an **assumed spread**
  with dashed tiles. A labor row's crew starts on the first day of the window it is placed on, for
  its number of days; a labor row placed on no window shows "days not set". A rental row
  starts on the first day of the venue's earliest window that has a phase. Entering days replaces
  the assumed spread.
- **Sign-off.** The client signs off the cost of the plan, not the spread. After sign-off, days can
  still move, but each row's charge must stay as approved. For a billable labor row that is its
  client charge in money, priced by day type: moving a weekday to a Sunday changes it even with the
  same crew-days. The API refuses a change (`409`, naming the signed-off and new amounts). In a
  program with no day types the charge is the crew-days, so the chart marks a changed labor total
  in amber and does not save it. Equipment keeps its unit check. To change a charge, start a new plan version (or, for a line with no venue plan, a revision of the line).
- **Day types.** Holidays from Program setup › Day types are marked on the calendar (the tooltip
  names the holiday and the day type that prices it). Labor rows on a shift other than the standard one name it.
- API: `PUT /programs/:id/venues/:venueId/plan/rows/:rowId/days` with `{ daily: { "YYYY-MM-DD": n },
  version }`. Rows in the plan carry `byDay`, `spreadAssumed` and `chargedOnPeak`. The forecast line
  API refuses crew, units or days changes on a row planned by day.
