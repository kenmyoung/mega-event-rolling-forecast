# Calculation notes

The engine started as an exact reproduction of the v3 workbook, and still reproduces it wherever the app has not departed from it on purpose. The two large departures are how a line's revenue matures ([Line maturity](#line-maturity-departs-from-the-v3-workbook)) and how a row's supplier is chosen ([Supplier assignment](#supplier-assignment-departs-from-the-v3-workbook)); the reference cases in `test-data/reference` say which of their figures are still the workbook's. Building the engine surfaced places where the workbook and the requirements document (v0.1) differ, or where the workbook's behaviour is a choice worth confirming before the app relies on it. Each one is listed below, along with what the engine does today.

## Differences from the requirements document

1. **Lump-sum bands missing from the requirements.** The workbook applies bands that the requirements' default-band table leaves out. These are Fixed contract −2% / +2%, Budget approved −10% / +5% and PO issued (open PO cost) −2% / +5%. The requirements say only "Actual, Agreed and Invoiced carry 0%". *Engine: PO issued follows the workbook. The two revenue bands (Fixed contract, Budget approved) are no longer read: a line's revenue is ranged by the band of its tier (see Line maturity). All bands are program configuration.* → Add PO issued to the requirements' band table.

2. **"Downside GP %" is risk-adjusted.** The cockpit KPI labelled Downside GP % is the downside *risk-adjusted* GP %. That is downside gross profit, minus open risks at max × probability, minus management reserve, divided by downside revenue. In v3 this shows 4.8%, against 10.0% before risk. *Engine: `kpis.downsideGpPct` follows the workbook; the unadjusted figure is `atCompletion.downside.gpPct`.* → Confirm which one the KPI tile should show, and label it explicitly.

## Tier names

Tiers are system lists in the app: their names and order are fixed, and a program sets only the percentages (see [PROGRAM_SETUP.md](PROGRAM_SETUP.md#tiers)). Some names differ from the v3 workbook. The calculation is the same; only the words changed, and the reference cases in `test-data/reference` carry the app's names (`tools/reference/extract.py` renames them on extraction).

| List | App (least firm first) | v3 workbook name, where it differs |
| --- | --- | --- |
| Quantity | Allowance, Estimate, Submitted, Approved, Actual | Estimate was "Design estimate". Submitted is not in the workbook. |
| Client rate | Draft, Submitted, Agreed | Draft was "Proposed", which also named a rate version waiting to be adopted. |
| Supplier rate | Estimated, Quoted, Signed | Estimated was "Fallback". |
| Cost commitment | Margin assumption, PO issued, Invoiced | Margin assumption was "Target margin". Invoiced carries 0% and is not read by the engine. |

- **Submitted** sits between Estimate and Approved and is not in the workbook. A line is at Submitted while it is with the client: a venue plan moves its lines there when it goes to the client and to Approved on client sign-off, and a line with no venue plan takes the same two steps itself. Both moves are fixed.
- **The engine's `lumpSum` bands** are the cost commitment list. The workbook kept its revenue lump-sum tiers (Assumption, Budget approved, Fixed contract) in the same list; those are gone (see Line maturity). A program that set percentages for them before keeps the stored rows, which nothing reads.
- **A line always has a tier.** The workbook lets a quantity row have no tier and ranges it at 0%. A row no longer has a tier of its own, and a line with a missing or unknown tier is at Allowance.

## Catalog wording

The item field the v3 workbook calls the fallback margin is shown in the app as the **Estimated cost margin**, and the pricing model stored as `Unit` is shown as **Per unit**. Only the words changed: the calculation, the stored values and the engine's identifiers (`fallbackMarginId`, `itemsOnFallback`) are the same, and the reference cases in `test-data/reference` were not touched. The rate check that read "No supplier rate or fallback margin" now reads "No supplier rate or estimated cost margin". A catalog item's unit, discipline, estimated cost margin and variant parent are stored as links; the engine still receives the unit name and the assumption key in `ProgramInput`.

## Workbook behaviours to confirm

3. **Revenue basis precedence.** *Replaced; see Line maturity.* The workbook's rule was: the fixed contract (only when the model is Fixed and a contract exists), else rate-card revenue, else the approved budget, else the revenue assumption.

4. **One check per line.** Line checks stop at the first failure. The order is now: no revenue assumption (a line at Allowance), no amount (a Fixed line past Allowance), estimate has no priced quantities (a Rate card line past Allowance), missing margin assumption, PO cover above revenue EAC, bad phasing dates. "EAC above budget" is gone with client budgets. A line that fails two checks shows only the first. *Proposal for the app: show every failing check.*

5. **Certainty grids hold only rows the forecast counts.** The workbook's grids included quantity rows on an unknown line ID, so they could total more than rate-card revenue. The grids now take counted rows only (see Line maturity), each at its line's tier, so they total rate-card revenue and cost.

6. **Item side "Both" prices like "Sell".** Only "Cost" items (recipe components) are treated differently.

7. **Mix tiers take the weakest component.** A mix row's client-rate status and supplier basis are the lowest of its components. That matches the requirements.

8. **Unknown tiers adjust by 0%.** This still holds for a team position, which carries its own tier and is flagged "Missing quantity tier" without one. A quantity row has no tier of its own any more.

9. **Phasing window.** v3 phases 22 months from the phasing start month. Amounts outside the window show as "EAC not phased". *Engine: the window length is a program setting. The engine also returns `phasing.timeline`, the same spread over every month any line touches, which the cockpit chart shows; `phasing` itself still matches v3.*

10. **Lookups take the first match.** Where duplicate Active (or Proposed) versions exist, the first row wins, as with a spreadsheet lookup. The app prevents duplicates with a database constraint (ASM-02), so this only matters for imports. Imports must reject duplicates.

## Team plan (not in the v3 workbook)

The team plan is new in the app, so it has no workbook reference. Details are in [TEAM_PLAN.md](TEAM_PLAN.md).

- **Days.** Each headcount-week is the program's *days per week* of work, starting on the week's first day. Days fall in the month they land in, so a week that crosses a month end is split.
- **Cost.** An employee's day cost is annual salary × (1 + benefits) ÷ *working days per year*. A contractor uses their day cost. The end-of-project bonus is salary × bonus % × days on the program ÷ working days per year, paid in the bonus month (default: the month of the last day worked).
- **Estimated cost when pay is missing.** If a position has no salary (employee) or no day cost (contractor) but its charge-out role has a client rate, its day cost is estimated as the client rate × (1 − the role item's fallback margin). No bonus is added to an estimate. The estimate counts as Fallback cost, and the position's check reads "No salary, cost estimated" (or "No day cost, cost estimated"). Entering pay replaces the estimate. With no client rate either, cost stays zero and the check reads "No salary".
- **Revenue.** Charged days × the role's client day rate. Charged days = days × charged share, and 0 inside an uncharged window.
- **Cost is not derived from revenue.** Forecast lines cost uncommitted revenue at a margin. Team lines take cost directly from pay, so uncharged time still costs money and lowers GP.
- **Phasing.** Team lines are phased from their monthly amounts, not spread evenly between start and end months.
- **Confidence.** Revenue counts as rate-card revenue, Agreed or not by the role's client-rate status. Pay entered for a person counts as Signed cost. Budget pay (open seats, and people whose pay is not entered yet) counts as Quoted, an estimated cost as Estimated. Months with recorded actuals count as Actual cost and replace that month's planned cost. Ranges use the quantity band for the team's tier and the client- and supplier-rate bands; revenue from open seats uses the tier one step less firm (tiers are listed least firm first).

### Seats and people

The weekly headcount is the plan: how many seats a position needs each working day. People fill seats, each with their own start, optional end, and pay. On every working day each seat is either filled or open.

- **Working days.** Inside a planned week, the plan's own days count (*days per week* from the week's first day). Outside every planned week, Monday onwards for *days per week* days.
- **Billing follows people.** Billable headcount on a day is the people working, capped at the planned headcount. People beyond the plan (an early start, a stay past the plan's end, a handover overlap) cost money but are not billed; the check reads "People do not match the plan". Each run of such days is reported as *unplanned* (no planned headcount, such as a break left out of the plan) or *over* (more people than seats). Two ways to settle them: *Bill them* raises each week to cover the people and never lowers a week; *Record as not charged* adds only the empty weeks to the plan with an uncharged window over each unplanned run, so the days stay costed (salaried staff are paid through a break) but earn nothing and are no longer flagged.
- **Open seats.** A past open seat earns and costs nothing: it is a vacancy gap. A future open seat is forecast from its *expected start* at the budget day cost (or the estimate), and its revenue is shown as Unfilled.
- **Expected start.** Set by staffing for a position's open seats, when recruiting has a date. Otherwise a new seat is expected on its planned day. After a departure (any end reason except End of role) the seat is a gap for the program's *time to fill* (default 4 weeks). A seat still open on the last planned day before the as-of date is late: it stays a gap until the as-of date plus the time to fill.
- **Offers.** An accepted offer counts as filled.
- **Pay.** A person's day cost is their salary × (1 + their benefits, or the position's benefits assumption) ÷ working days per year, or their contractor day cost. A person with no pay entered is costed at the position's budget.
- **Bonus.** Each person's bonus is their salary (or the budget) × bonus % × their days ÷ working days per year, paid in the bonus month (default: the month of their last day). Resigned and Terminated forfeit it unless the person is marked to keep it; End of role and Moved keep it. Open seats carry a bonus at the budget salary on their forecast days.
- **Part time.** A person's *time* (share of full time, default 100%) scales everything about them: they count as that share of a seat on each working day, and their days, pay, bonus and billed days scale with it. A 0.5 headcount plan is filled by one person at 50%.
- **One-time costs.** Each rule (% of annual salary, or an amount per person, from an assumption) is charged once per new person: on their start month plus the rule's offset, spread evenly over its months. The salary is the person's own, else the position's budget salary, else the estimate's day cost × working days per year; contractors use day cost × working days per year. A person who moved from another position is skipped, and so are replacements (people with *Replaces* set) for rules that cover only a seat's first hire. Forecast open seats are counted as hires: each time more open seats are expected to be filled on a day, that many new hires start; when a person on record starts as such a seat ends, the forecast hire is cancelled (the person carries their own costs); when the plan dips and comes back, no new hire is forecast. A forecast hire after a departure is a replacement. A person's own amount replaces the rule's; an amount paid replaces both and counts as Actual cost in its month. Pay entered or a person's own amount counts as Signed cost, budget salary as Quoted, an estimate as Fallback. Amounts are not scaled by time, and are never billed.
- **Actuals.** A person's payroll actual replaces that person's planned cost for the month. A position-level actual still replaces the whole position's days and cost for its month (and supersedes person actuals in that month).
- **Revenue split.** Earned (billed days before the as-of date), Firm (filled days from the as-of date) and Unfilled (open seats from their expected start). Gap revenue is what the plan would have earned in gap seat-days.

This departs from the earlier team rule, where every planned seat earned revenue: a planned week before the as-of date with nobody in the seat now earns nothing.

### Team maturity and client invoices

Before, each team position carried its own tier, and nothing could be invoiced against a team. Now each workstream's team has one tier, like a forecast line, and client invoices can name a team. This changes the firmness split and the ranges of team lines, not team revenue or cost.

- **One tier per team.** The app gives the engine every position of a workstream at its team's tier (`TeamPosition.tier`), Allowance, Estimate, Submitted or Approved. Filled days are at that tier and open seats one step less firm, as before. At Allowance the team counts its planned positions in the Allowance range; there is no assumption to fall back to.
- **Client invoices.** `TeamPlan.invoiced` gives each workstream's invoiced amount. Revenue already at Actual (none today) stays; of the rest, the invoiced amount, capped at that rest, moves to `revActual`, and each other tier and the rate-card revenue scale down by the same share. The downside and upside scale the same way, so the invoiced part has no range. With nothing invoiced the results are exactly as before.
- **Revisions.** While a team's revision is open the app hands the engine what the client approved for each position (headcount, charge-out role, charged share, uncharged windows), and a position added in the revision with charged share 0, so the forecast keeps the approved revenue until the client approves the revision. Cost follows the people and pay as always. The engine has no notion of a revision.
- **Upgrading.** Each team takes the least firm tier among its positions, with Actual counted as Approved (a team is never put at Actual). A typed area is matched to the Workstreams list ignoring capitals and end spaces, so two spellings of one workstream become one team line. A team whose positions were at different tiers therefore moves some revenue to a less firm tier and widens its revenue and cost ranges, since both take the quantity band of the tier; a team whose positions shared a tier is unchanged. No team revenue or cost moves.

## Line maturity (departs from the v3 workbook)

The workbook gives a line several ways to hold revenue at once: an assumption, quantity rows each with their own tier, an approved client budget, a fixed contract and change orders, with a precedence rule to pick one. The app replaces all of that with one path per line. This is a deliberate change to the calculation, so the reference cases were converted with it (see `test-data/reference/README.md`).

- **One tier per line.** A line is at Allowance, Estimate, Submitted or Approved (`ForecastLine.tier`; a missing or unknown tier is Allowance). A quantity row has no tier: it is at its line's tier. Actual is not a tier a line is put at; it is what the client has been invoiced.
- **Revenue EAC.** At Allowance the line's revenue is its revenue assumption (basis `Assumption`), whatever rows or amount have been entered so far. Past Allowance a **Fixed** line's revenue is its amount (`ForecastLine.amount`, basis `Amount`) and a **Rate card** line's is its counted quantity rows at client rates (basis `Rate card`). There is no fallback between them: a Rate card line past Allowance with no priced rows has no revenue and is flagged.
- **Which rows count.** A row counts when its line is known, is a Rate card line, is past Allowance, and the row is not marked `pending`. Rows that do not count are still priced and reported (`uncountedRevenue`, `uncountedCost` on the line), so the screen can show what the estimate would be. Quantity rows on a Fixed line never count.
- **Revisions.** After approval a change is a revision. The app hands the engine the approved rows as the line's rows and the rows being revised as `pending`, and for a Fixed line the approved amount as `amount`, so the forecast keeps the approved figure until the client approves the revision. The engine itself has no notion of a revision beyond `pending`.
- **Client records.** The only client record is an invoice. Approved budgets, fixed contracts and change orders are not inputs any more: the client's approval is the line reaching Approved. The fields `budgetApproved`, `fixedContract` and `pendingCOs` are gone from the results.
- **Revenue by tier.** `revActual` is the invoiced amount, capped at revenue EAC; the rest of the line's revenue is at the line's tier (`revApproved`, `revSubmitted`, `revEstimate` or `revAllowance`). The five sum to revenue EAC. The program totals them as `revenueLadder`, which replaces the workbook's ladder of invoiced, fixed contract, rate card agreed and not agreed, budget approved and assumption. `revRateCard` is the part of the non-invoiced revenue that comes from quantity rows.
- **Cost.** Unchanged in form: purchase orders first, and the rest of the revenue costed at the margin of the counted rows, or at the margin assumption where the line has none (a line at Allowance, and every Fixed line).
- **Range.** Invoiced revenue does not move. For a Rate card line past Allowance the rest scales by its rows' downside and upside, where each row takes the quantity band of the line's tier times its own client rate band. For an amount or an assumption the rest takes the quantity band of the line's tier: a Fixed line approved at an amount is ranged by the Approved percentages, and any line at Allowance by the Allowance percentages. The revenue lump-sum bands are not read. Cost ranges are as before.
- **Certainty grids.** Counted rows only, each in the row of its line's tier.
- **Checks.** See item 4 above. `health.estimatesNotReady` counts Rate card lines at Allowance that already have quantity rows.
- **Team lines** follow their team's tier: see [Team maturity and client invoices](#team-maturity-and-client-invoices).

How the tier moves (who can mark an estimate ready, submit and record approval, and how a venue plan carries its lines) is application behaviour, described in [VENUE_PLANS.md](VENUE_PLANS.md) and [PROGRAM_SETUP.md](PROGRAM_SETUP.md). One known limit: while a revision is open the approved rows are priced at today's rates, since no approved charge is stored; changes that would reprice approved labor rows are refused instead.

**Upgrading.** A Fixed line with a fixed contract takes the contract plus approved change orders as its amount and is Approved. A Rate card line with quantity rows takes its venue plan's state (signed off = Approved, submitted = Submitted, otherwise Estimate); on the program-wide venue, which has no plan, it takes its least firm row's tier, and never less than Estimate, so rows that counted before still count. Every other line is at Allowance on its revenue assumption. That changes the revenue of a line that rested on an approved client budget, and of a Fixed line that had quantity rows and no contract; ranges change where a line's rows were at different tiers.

## Supplier assignment (departs from the v3 workbook)

In the workbook a supplier quote carries a volume share, and an item's supplier rate is its live quotes blended by share, the same for every row in the program. That cannot say that one supplier does a venue's print and another does the rest. The app takes the share off the quote. A quote says only what a supplier charges; a **supplier assignment** (`ProgramInput.supplierAssignments`) says who does the work. This is a deliberate change to how cost is worked out, so the reference cases were converted with it (see `test-data/reference/README.md`).

- **What an assignment is.** Where it applies: one forecast line (`lineId`), one venue (`venue`), or neither for the whole program. What it covers: one catalog item (`itemCode`), every item of one discipline (`discipline`), or neither for everything. Who gets it: one supplier, or several with a share each.
- **The closest assignment wins.** A quantity row is costed from the assignment closest to it. Place comes first: one on the row's line wins over one for its venue, which wins over one for the whole program. At the same place, one for the item wins over one for its discipline, which wins over one for everything. So an assignment for a discipline at a venue wins over an assignment for the item made for the whole program.
- **The row's cost.** The supplier rate is the assigned supplier's live quote for the item, or, for a split, the quotes blended by the assignment's shares. That is the workbook's arithmetic, with the shares read from the assignment instead of the quotes. Day-type prices and rental hire costs blend the same way. The basis is Signed when every quote used is Signed, otherwise Quoted.
- **Recipes.** A recipe component is costed from the assignment that reaches the row, looked up by the row's item and its discipline, unless an assignment at the same place names the component item itself.
- **No assignment reaches the row.** An item with one live quote is costed from that quote and needs no assignment. An item with several live quotes is costed at its dearest one and flagged "Several quotes, no supplier assigned", so the forecast errs on the careful side until someone assigns it. Dearest compares the base rate, or the one-day price for a rental item; of two quotes at the same rate the first is kept.
- **The assigned supplier has no quote.** A supplier in a split with no live quote for the item is left out and the rest are weighted between themselves. Where no assigned supplier has a quote, the item is costed from its estimated cost margin, as an item with no quote is. Both are flagged "Assigned supplier has no quote".
- **Shares that do not add up to 100%.** The app refuses them on a new or changed assignment. Ones carried from earlier data are blended by weight, as the workbook blended quotes, and flagged "Assignment shares ≠ 100%" (the workbook's flag read "Supplier shares ≠ 100%").
- **Where the result is reported.** Every resolved item, mix and priced row carries `supply`: the suppliers it is costed from, how that was decided (`line`, `venue`, `program`, `quote`, `dearest`, `none`, or `several` for a mix whose components differ) and the flag, if any. `RateBook.items` and `RateBook.mixes` show each item as the whole program's assignments have it; `itemAt` and `mixAt` give it for a row's line and venue. An item's `check` shows the shares flag first, then a missing client rate, then a missing supplier rate and margin, then the other two supply flags. `supplierShare` is the total share of the quotes used: 1 for a single quote or a full split, 0 where none is used.
- **Health.** `health.suppliersUnassigned` and `health.suppliersWithoutQuote` list the item codes on rows that carry a quantity or a cost and one of the two flags, a mix row counting its components.
- **Unchanged.** An Expired quote is never used. A purchase order's supplier does not have to match the assignment: committed cost is what was ordered, and the mismatch is a note on the line in the app, not a check in the engine. Team positions are costed from pay, not from quotes.

**Upgrading.** Each item with more than one live quote gets one assignment for the whole program that splits it between the suppliers whose quote carried a share, with the shares as stored. The blend is the same arithmetic on the same numbers, so no cost moves. Two edge cases do differ, both of them quotes the old rule ignored: a quote stored with a share of 0 is now used where it is its item's only live quote (the item was on its estimated cost margin before), and an item whose live quotes all had a share of 0 is costed at the dearest of them and flagged. A single quote with a share below 100% no longer shows the shares flag; its rate is the same.

## Program stage (not in the v3 workbook)

A program has a stage: Pursuit, Awarded or Contracted (Program settings). Programs created before the setting existed are Contracted.

- **Pursuit.** Nothing has been awarded yet, so the cockpit's revenue firmness puts all revenue (program total, venue and workstream rows) under Assumption, whatever the rate status, tier or commitment behind it.
- **Awarded and Contracted.** Firmness follows the normal revenue ladder.
- **Display only.** The stage regroups firmness for display. It does not change the engine's EAC, ranges, downside or upside, so it needs no reference case.

## Expense lines (not in the v3 workbook)

A forecast line can use the commercial model **Expense** for costs that don't come from a rate card, such as travel, software licences or office costs.

- **Cost rows.** Each row is quantity × unit cost. The unit cost is typed, or taken from an assumption, so it previews and adopts with assumptions. Each row has a basis (Estimate, Quoted or Signed) and an optional month.
- **Cost EAC.** Planned = the sum of row costs. Cost EAC = committed (POs, or invoices where higher) + max(0, planned − committed). When commitments pass the plan the line shows the check "Committed above plan".
- **Phasing.** A row with a month falls in that month. Rows without one spread evenly over the line's months. The profile is scaled to the cost EAC.
- **Range.** Downside and upside use the supplier rate band for each row's basis (Estimated, Quoted or Signed); cost already on a PO uses the PO issued band.
- **No revenue.** Expense lines are not billed to the client, so revenue is 0 and GP is −cost EAC.
- **Venue.** An expense line can sit on a venue or, by default, on the program's shared "Program-wide" venue, which is created when first needed. Venue-scoped roles don't see expense lines, and venue plans leave them out.

Existing reference cases have no expense lines, so their results don't change.

In the GP bridge, expense lines move under their own step, **Expenses**, and team lines' one-time costs under **One-time team costs** (see SNAPSHOTS.md). Needs attention counts expense lines with no cost rows or committed above plan, people's one-time costs set to more than double the rule's amount, and one-time costs with nothing paid recorded 3 months after the person started.

## Cockpit Needs attention

- **Items on a fallback margin.** The engine still reports v3's count of every rate-card item costed on a fallback margin (`health.itemsOnFallback`), used or not. The cockpit shows `health.fallbackItemsInUse` instead: the distinct items that forecast quantity rows use whose cost rests on a fallback margin, with a mix row counting its fallback components. Team positions are left out, because their cost comes from pay; positions with no pay have their own check.
- **Suppliers.** The cockpit lists `health.suppliersUnassigned` (items in use with several quotes and nobody assigned, costed at the dearest) and `health.suppliersWithoutQuote` (items in use whose assigned supplier has no quote), each linking to the Assignments tab. See Supplier assignment.
- **EAC outside the phasing period.** `health.unphasedEac` (revenue plus cost not inside the program's phasing window, including lines with no months) is unchanged. The cockpit now names the window (`health.phasingPeriod`) so the figure can be traced, and links to the setting.

## Day-type labor rates

Labor can price differently on some days (for example weekends and public holidays) and on some shifts. This is not in the v3 workbook, which prices every crew-day at one rate.

- **Day types** are program data (`ProgramInput.dayRates`): a list of types, each covering days of the week and/or the program's holiday list. A day of the week belongs to one day type at most, and one day type at most covers holidays, so there is no order to set: **a holiday always prices as a holiday**, whatever day of the week it falls on. Dates no type covers are the base day. The engine still takes the first type in the list that covers a date; the API hands it the holiday day type first, which is all the rule needs. A retired day type covers nothing and is not handed over.
- **Shifts** are program data too (`dayRates.shifts`). One is the standard shift, which prices at each day's own price. A row on any other shift takes, on each day, the higher of that day's price and the shift's price. Every program starts with a standard shift and one other; a program can add more. A row on a retired shift keeps pricing on it.
- **Prices.** A client or supplier rate can carry prices by day type and by shift (`dayPrices`, keyed by the day type's or shift's id). Where it has none, the program's uplift assumption for that day type or shift and side applies to the rate's base price; with no uplift, the base price applies. Where an assignment splits an item between suppliers, their prices are blended by its shares per day type, as the base is. Items costed on a fallback margin use the client day price less the margin. Recipe costs have no day types. Only items priced as Labor take these prices.
- **Labor rows** split their crew-days across day types in proportion to their days (entered, or the assumed spread from the window the row is placed on: the API finds that window by the row's link to it, no longer by comparing the row's phase with window names, and a row placed on no window has no assumed days and prices at the base rate). Revenue and cost are the sum of crew-days × the day type's price. The row's client and cost rate are the averages, so quantity × rate still gives the amount, and `dayMix` lists each day type.
- **Per-row uplift** is retired once a program has day types: the engine ignores it, and saving day types clears it on existing rows with a note. It is no longer entered anywhere: the engine keeps the field for the reference cases and for rows that had one before, and the app only offers to clear it.
- **Confidence.** A day price carries the status of the rate it belongs to (client agreement, supplier basis).
- **Approval.** Once the client has approved a line (with its venue plan's sign-off, or on the line itself) a labor row's days can move only while its client charge (money) stays as approved, since moving a day to a premium day changes the charge with the same crew-days. The same holds for the calendar: a change to day types or holidays that would reprice a billable labor row of an approved line is refused until a new plan version, or a revision of the line, is started.

With no day types and no day prices, every crew-day prices at the base rate, so the reference cases are unchanged.

## Pricing models and rental hires

Each catalog item has a pricing model: **Labor** (day-type prices, above), **Rental** (hire periods and charges) or **Unit** (one price per unit). Volume-tier pricing is not built yet. This departs from the v3 workbook, which decides whether equipment is charged by the day from its unit: only the unit `machine-day` was.

- **Which rows use it.** The engine is unchanged: it still prices labor rows as labor, print rows per unit, equipment rows on a Rental item as hires and other equipment rows once per unit. An item with no pricing model (as in the reference cases) is Rental when its unit is `machine-day`, else Unit, so the v3 behaviour and the reference cases are unchanged.
- **Rows in the app have no type.** A stored quantity row is for one catalog item or mix, and the API hands it to the engine by the item's pricing model: a row on a Labor item as a labor row, a row on a Rental item as an equipment row, and a row on an item priced per unit, or on a mix, as a print row (quantity × rate, which is also what the engine charges per-unit equipment). So equipment priced per unit is a plain quantity with no days. This is where rows are stored and how they are passed in, not a change to any formula: a reference case loaded through the API keeps each row's engine type and gives the same figures.
- **Rental terms.** A client rate or supplier quote for a Rental item has its one-day price (the rate; it may be 0 where the card has no day price) and optional `rental` terms: any number of longer periods (name, length in days, price), a drop-off and a pick-up charge per unit, and a minimum hire that overrides the item's for that side. The headline rate shown for the item is the one-day price, or the lowest price per day among its periods where there is none.
- **Hires.** A row is split into hires. With days by date, each unit is a layer: the first unit is on hire for every day with at least one unit, the second for every day with at least two, and so on (a part unit counts in proportion). Without days by date, each of the row's units is on hire for its days. Each hire is raised to the side's minimum hire.
- **Cheapest mix.** Each hire is priced at the cheapest combination of the side's periods that covers its length, allowing a longer period to cover a shorter hire when that is cheaper (six days at a week's price). A part day is charged pro rata at the one-day price, or rounded up to a whole day when there is no one-day price. Drop-off and pick-up are added once per unit hired.
- **Client and supplier separately.** Revenue is the client side. Cost is the assigned supplier's hire cost, blended by the assignment's shares where it is a split; items with no quote use the client hire price less the fallback margin; recipe items use the recipe cost per unit-day. The row's quantity is the unit-days charged after the minimum hire, and its client and cost rates are the averages per unit-day, so quantity × rate still gives the amount. The trace (`rental`) lists the periods used on each side.
- **Approval.** Once the client has approved a line, a rental row's days can move only while its client charge (money) stays as approved, since the hire periods depend on how long each unit stays.
- **Upgrading.** Existing items become Rental where the unit is `machine-day`, Labor where they are used on labor rows or team positions or have day prices, and Unit otherwise. A rental row's numbers change only where its days by date were entered and a minimum hire applies, because the minimum now applies to each unit's own hire rather than to the row's average days.

## Precision

The engine computes in double precision, like Excel. Reference tests compare amounts to within half a cent, and ratios to within 1e-7. Rounding to 2 decimals for amounts and 4 for rates (NFR-08) happens at storage and display, never mid-calculation.
