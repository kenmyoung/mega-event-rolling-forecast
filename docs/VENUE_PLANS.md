# Venue plans

A venue plan is one venue's quantity rows, shown at client rates to every role.

## Workflow

| Status | Action | Effect on the venue's quantity rows |
| --- | --- | --- |
| Draft | Submit to client | Rows below **Submitted** move up to it |
| Submitted to client | Record client sign-off | Rows below **Approved** move up to it |
| Client signed off | Start a new plan version | Plan version +1, back to Draft; tiers are kept |

- Rows only ever move to a firmer tier; nothing is moved down.
- While a plan is signed off, rows at that venue cannot be added, changed or deleted (409).
- The two moves are fixed and the same in every program (`PLAN_TIERS` in `packages/domain/src/tiers.ts`); there is no setting.
- Submitting, and starting a new plan version, need the right **Submit to client** (`plan.submit`). Recording the sign-off needs **Record client approval** (`plan.approve`). A role limited to assigned venues can do this only on its own venues.
- Each step writes an audit event (`plan_submit`, `plan_sign_off`, `plan_reopen`).

## Venue details and windows

Program setup creates a venue and names its **Venue Owner**. Everything else about
the venue is kept on its Venue plan page:

| Card | Holds | Who edits |
| --- | --- | --- |
| Venue details | Address (two lines, city, region, postal code, country), venue contact (name, phone, email), Install Manager, cluster | The venue's Venue Owner, or anyone with `venues.manage` |
| Windows | Labelled date windows (label, start, end) in the team's order | The same |

- The right to edit comes from being named Venue Owner on that venue, whatever the person's role
  (`canEditVenueDetails` in `packages/domain`). Everyone who can see the venue reads both cards.
- People with only venue roles see the venues where they are Venue Owner or Install Manager.
- Window labels are required, at most 60 characters and unique within the venue (ignoring case).
  End may not be before start. Windows may overlap or leave gaps.
- Windows stay editable after client sign-off; the plan flags windows changed since sign-off.
- API: `PUT /programs/:id/venues/:venueId/details` and `PUT /programs/:id/venues/:venueId/windows`
  (the whole list, in order; each carries `version`).

## Plan by day

Labor and equipment rows are planned day by day: one number per calendar day (people for labor,
units for equipment). Print rows keep a single quantity.

- **Chart.** The Plan by day card shows the venue's windows on top, then every labor row and every
  equipment row on the same calendar, then two bar strips: **Crew on site** (people per day, all
  labor rows added) and **Equipment on site** (units per day, kept apart from crew). Weekends are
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
  row's crew and days. Labor and Rental equipment: days = days with a quantity, crew (or
  units) = total ÷ those days, so the charge is the total crew-days or unit-days. Rental items are
  priced per unit hire from the days (see Pricing models in CALCULATIONS.md), with the minimum hire
  applied to each unit. Equipment priced per unit is charged on the most units on site at once.
- **Rows with no days yet** (including rows from before this change) show an **assumed spread**
  with dashed tiles: their crew from the first day of the window named in their phase, for their
  number of days. Entering days replaces it. A labor row whose phase matches no window shows
  "days not set".
- **Sign-off.** The client signs off the cost of the plan, not the spread. After sign-off, days can
  still move, but each row's charge must stay as approved. For a billable labor row that is its
  client charge in money, priced by day type: moving a weekday to a Sunday changes it even with the
  same crew-days. The API refuses a change (`409`, naming the signed-off and new amounts). In a
  program with no day types the charge is the crew-days, so the chart marks a changed labor total
  in amber and does not save it. Equipment keeps its unit check. To change a charge, start a new plan version.
- **Day types.** Holidays from Program setup › Day types are marked on the calendar (the tooltip
  names the holiday and the day type that prices it). Labor rows on a shift other than the standard one name it.
- API: `PUT /programs/:id/venues/:venueId/plan/rows/:rowId/days` with `{ daily: { "YYYY-MM-DD": n },
  version }`. Rows in the plan carry `byDay`, `spreadAssumed` and `chargedOnPeak`. The forecast line
  API refuses crew, units or days changes on a row planned by day.
