# Changelog

Each release has a version number (shown at the bottom of the app's menu and
by `/health`) and a short note of what changed. How releases are made, and how
to update without losing data, is in [docs/RELEASES.md](docs/RELEASES.md).

Versions follow `MAJOR.MINOR.PATCH`. Before 1.0, MINOR goes up for new screens
or behaviour and PATCH for fixes.

## Unreleased

- Fix: **Mark submitted** and **Mark agreed** on a client rate no longer drop its day prices. Updating repairs rates already affected: each Submitted or Agreed version gets back the day prices of the version before it.
- Rate cards: a new client rate is entered in one form, with the base price and every day price together. **Save and use now** adopts it at once; **Save as proposal** keeps the current rate in the forecast until it is adopted. A waiting proposal now shows beside the rate in use (amber), with an Adopt button right there, so day prices no longer seem to revert. Each rate version in the history lists its day prices.
- Rate cards: an item's **Code** can now be changed from Edit on the item. The new code carries over to every forecast line quantity row and Team plan position that uses the item, so nothing needs re-entering and totals don't change. Snapshots keep the old code. A code already used by another item or mix is refused.
- Venues: Program setup now only creates a venue (code, name, shared flag) and names its **Venue Owner**, who can be anyone on the team. Everything else about the venue is kept on its page in Venue plans by its Venue Owner (or the Program Director): a **Venue details** card with the address, a venue contact (name, phone, email, with call and email links), the **Install Manager** and the cluster, and a **Windows** card.
- Venue windows: any number of labelled date windows per venue, listed together in the order the team sets (drag, Move up and Move down, or Sort by start date). Windows may overlap; an overlap shows as a note, not an error. Labels must be unique within the venue. Windows replace the six fixed phase dates: the Venue plan timeline shows one lane per window on a shared calendar, and labor rows still start on the first day of the window named in their phase. Windows stay editable after a client sign-off, and the plan says when they changed since.
- **Plan by day:** labor and equipment quantities are now set per day on the Venue plan. The Plan by day chart shows the venue's windows, then every labor and equipment row on one calendar, then Crew on site and Equipment on site bars; a Weeks view rolls it up. Edit days lets you select and type, paste from a spreadsheet, and fill a window, ramp, copy or shift a row. The days set each row's crew-days or unit-days, so the price follows them. After a client sign-off, days can move but each row's charged total must stay as signed off.
- **Check after updating:** existing labor and equipment rows have no days yet. They show an assumed spread from the first day of their window (dashed tiles) and keep their current price until days are entered.
- Roles: Venue Cluster Manager is now called **Venue Owner** and Installation Manager is **Install Manager**. Permissions are unchanged.
- Needs attention: counts venues with no Venue Owner, linking to Program setup.
- **Check after updating:** each venue's phase dates become windows with the same dates, named Exclusive use, Install, Competition, Transition and Derig. Its Cluster manager becomes its Venue Owner and its Installation manager its Install Manager. Rename the windows if your labor phases use other names.

## 0.2.0 (2026-12-11)

- Cockpit Needs attention: "items costed on a fallback target margin" now counts only rate-card items the forecast actually uses, so team roles (costed from pay) and unused items no longer appear. It links to Rate cards showing just those items. The "not phased into months" item now says it is revenue and cost outside the phasing period, names the period, and links to Program setup's Tiers and phasing.
- Program setup: create a program (blank or copying another's tiers, lists and assumptions), then manage its venues and phase dates, lists, team and roles, and tiers.
- Rate cards screen: catalog with client-rate proposals, adoption and agreement status, costs and checks, supplier rates, change history.
- Commitments and POs screen: enter client commitments and purchase orders by hand, with invoices against each PO.
- Team plan (calculation and API): positions with a weekly headcount, salary + benefits + end-of-project bonus or a contractor day cost, and a charged share or uncharged dates. Each workstream's team becomes a forecast line phased month by month. Only the Program Director and Finance lead see individual pay. Pay or timesheet actuals per position and month replace the plan.
- Team plan screen: positions by workstream with a monthly headcount strip, weekly headcount editor with range fill, charge rules, pay (Program Director and Finance lead only), actuals, and import of a staffing sheet laid out as a weekly grid. The cockpit's Program team row opens it.
- Rate cards: an adopted rate the client has not seen yet now shows as "Not submitted" instead of "Proposed", which read as if adopting had not worked. An item's detail can mark its active rate submitted or agreed directly.
- Assumptions: a "New assumption" button adds a new key. The Program Director, Finance lead and Steering Committee add it active at once; area managers add it as a proposal that waits for adoption. A new program starting blank can now get its first assumptions.
- Assumptions: the New assumption form's Unit is a proper dropdown (percentage, the program's currency, a plain number, or any unit the program already uses), Confidence picks 25%, 50%, 75% or 100%, and Owner picks someone on the program's team, starting with whoever is entering it. Driver type is no longer asked for; existing driver types still show.
- Team plan: a position with no salary (or no contractor day cost) now has its cost estimated from its charge-out role's client rate at that item's fallback margin, instead of costing nothing. Estimated costs are marked "Est." on Team plan, which also says how much team cost is estimated, and the cockpit's Needs attention card counts positions with revenue but no salary. Entering pay replaces the estimate.
- Program settings: a Stage setting (Pursuit, Awarded, Contracted). While a program is in Pursuit, the cockpit shows all revenue as Assumption, the lightest blue, whatever the rate status, with a note pointing to Program settings. At Awarded or Contracted the usual firmness rules apply. Existing programs start as Contracted, so nothing changes until the stage is set.
- Team plan: people fill a position's seats, each with their own start and end dates, pay and status (Offer or Confirmed). Revenue now comes from people actually working, capped at the planned headcount: a past week with an empty seat earns nothing, and future open seats are forecast as Unfilled (one quantity tier less firm) from their expected start. Record departure (Resigned, Terminated, Moved, End of role) opens a gap in revenue and cost for the program's time to fill (new setting, default 4 weeks), and Replace adds the next person. Resignations and terminations forfeit the bonus unless kept. Payroll actuals are recorded per person. People working outside the plan are flagged, with Update plan to match people. A People and open seats tab lists the recruiting queue and everyone in a seat. New HR role: staffs the plan and sees pay, but no rates, revenue, margin or forecast lines. Area managers see names and dates, not pay. **Check after updating:** planned team weeks before the as-of date with nobody entered now earn no revenue; add the people who worked them.
- Team plan: when people are paid on days the plan has no seat for, the position now lists those dates, split into weeks with no planned headcount and more people than seats. **Record as not charged** settles a break the client doesn't pay for, such as a holiday shutdown: it adds the empty weeks to the plan with uncharged dates, so the days stay costed, earn nothing and are no longer flagged. **Bill them** still raises the plan.
- Unsaved changes: every edit form now warns before its changes are lost. An "Unsaved changes" marker shows beside Save, and leaving with changes (another screen, a tab, reload, closing the browser), opening another row, or closing the form's panel asks **Keep editing** or **Discard changes** first. Cancel still discards without asking. This covers Team plan positions, people and settings, assumptions, forecast lines and rows, venues, lists, team members, tiers, program settings, commitments, POs and invoices, risks and drawdowns, rate cards, supplier rates, import mappings and snapshots.
- Team plan: the positions table fits the screen without scrolling sideways. A position's charge rule and any alert (such as "Seat open past its expected start") now sit under its name, so the link to open it and what needs attention are together on the left; the separate Charge and Check columns are gone. Days and engaged dates share one column, and an estimated cost is marked "estimated" under the amount. On a narrow window the position column stays pinned while the rest scrolls, and an opened position stays in view.
- Cockpit: the By venue table breaks the Program team row out into its workstreams, indented beneath it with their own revenue, cost, GP % and firmness. The arrow beside Program team hides or shows them; the total still counts the team once.
- Assumptions: each assumption shows its Confidence and Owner, and the Program Director, Finance lead and Steering Committee can change them (and the description) with **Edit details**. These labels change no figure, so they apply at once with the same version; the change shows in the history with who made it and why. **Retire assumption** takes an assumption out of the forecast, with a reason. It is refused while a line, catalog item or team position still uses it, or while a proposal is open, and says which. Retired assumptions move to a Retired tab, where they can be reactivated with their last value.
- Team plan: **One-time costs** for each new person in a seat, such as onboarding (recruiting fees, visas, relocation) at a % of salary or IT equipment at an amount per person, both held in assumptions. Every person picks them up on their start date and every open seat on its expected start (at the budget salary), replacements included unless a rule covers only a seat's first hire; people who moved from another position don't. They can fall before the start and spread over months. A person's amount can be set (more for a visa, nothing for a local hire) and what was paid recorded, which counts as an actual. A new One-time costs tab lists the rules with totals by month. They are not billed, so they lower GP.
- Forecast lines: a new **Expense** commercial model for costs that don't come from a rate card, such as travel, licences or office costs. An expense line holds cost rows (quantity × unit cost, typed or from an assumption, with a basis of Estimate, Quoted or Signed and an optional month) and is not billed, so it lowers GP. Its cost EAC is what is committed plus whatever of the plan is still uncommitted. It sits on a venue or on the program's shared "Program-wide" venue; venue roles don't see it.
- GP bridge: expense lines and the team's one-time costs have steps of their own, **Expenses** and **One-time team costs**, instead of sitting in their workstream.
- Needs attention: expense lines committed above plan or with no cost rows, one-time team costs set to more than double the rule, and one-time costs with nothing paid recorded 3 months after the person started.
- Imports: two new kinds. **Expense line cost rows** (Program Director, Finance lead, area managers) creates and updates cost rows on existing expense lines. **One-time team costs** (Program Director, Finance lead, HR) loads per-person amounts and amounts paid, matched by person name and rule name. Area managers now see the Imports page, for cost rows only.
- Team plan: a person can work part time. **Time (%)** on a person (100% by default) scales their days, pay and billing, so someone at 50% fills a 0.5 seat. Weekly headcount cells now accept typing 0.5 (the box used to clear on "0.").

## 0.1.0 (2026-12-10)

The first numbered release: everything built so far.

**Safe updates**
- Updating keeps your data. `pnpm dev` backs up the database before it applies a database update, and stops without changing anything if the backup fails.
- `pnpm backup [label]` and `pnpm restore [file]`. A restore backs up the current state first and runs as one step, so a failed restore changes nothing.
- An upgrade test loads each release's database and checks that later updates keep every row.

**Screens**
- Cockpit: KPIs, firmness ladder, breakdowns, GP bridge since the last snapshot.
- Forecast lines and line detail, with editing of lines and quantity rows.
- Assumptions: propose, preview, adopt and reject.
- Venue plans: draft → submitted → signed off, which firms up quantity tiers. Includes a crew timeline.
- Snapshots: on demand and at month end, with comparisons at program, venue or line level.
- Risk and contingency: risk register, drawdowns, and approval above a limit.
- Imports: rate cards and PO, invoice and commitment files, with mapping, a load log and a preview before commit.
- Program settings: name, as-of date, contingency budget, management reserve, drawdown approval limit.

**Underneath**
- A calculation engine that matches the v3 workbook on every reference line.
- Roles and permissions, an append-only audit log, and version checks on every edit.
