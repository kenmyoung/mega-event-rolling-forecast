# Team plan

Each program can plan its own team: the people engaged on the program over a
period, often starting long before exclusive use. Most are employees with a
salary, benefits and an end-of-project bonus. Some time may be charged to the
client in full, in part or not at all.

Everything here is program data. Positions, rates, benefit and bonus
percentages and charge rules are entered per program.

## Positions

| Field | Meaning |
| --- | --- |
| Code | Given by the app: P-001, P-002 and so on. Never typed or changed, and not used again after a delete |
| Title | How the position is named in the plan |
| Workstream | Picked from the Workstreams list and stored as a link, so a rename shows here. Required; a retired workstream is not offered |
| Employment | Employee (costed from salary) or Contractor (costed from a day cost), a fixed list the database checks. Cannot change while the position has people or payroll actuals |
| Charge-out role | A catalog item priced as Labor, stored as a link; its client rate is the day rate charged to the client. Blank = no charge-out rate. A retired item is not offered and stays on positions that have it |
| Annual salary | Employees only: the budget salary for open seats and people whose pay isn't entered. Seen only by roles with `pay.view` |
| Day cost | Contractors only: the budget day cost, as above. Seen only by roles with `pay.view` |
| Benefits, bonus | Links to assumptions whose purpose is Team cost rate (a share of salary), so changes can be previewed and adopted. Optional |
| Bonus month | When the bonus is paid. Blank = the month of the last day worked |
| Charged share | 0–100% of worked days charged to the client |
| Uncharged windows | Date ranges with no charge, for example before the client contract starts |
| Weekly headcount | Headcount for each week, keyed by the week's first day. The number of seats, and the cap on what is billed |
| Expected start for open seats | Optional. When recruiting has a date for the open seats. Set by staffing |

A position has no tier of its own: it is at its workstream team's tier (below).

Program settings for the team: **days per week** (a headcount-week's working
days), **working days per year** (turns annual pay into a day cost) and **time
to fill** (weeks a seat stays empty after a departure, or once it is late;
default 4).

## People

Each position's seats are filled by people. A position with three seats can
hold three people, each with their own pay, and over time more as people leave
and are replaced.

| Field | Meaning |
| --- | --- |
| Name | Who it is, typed. The same name with the same start day twice on one position is refused |
| Status | Confirmed, or Offer (accepted, start not confirmed), a fixed list the database checks. Both count as filled |
| Start, end | First and last day. No end = to the end of the plan |
| Annual salary or day cost | Their own pay. Blank = the position's budget until known |
| Benefits % | Optional override of the position's benefits assumption |
| End reason | Resigned, Terminated, Moved or End of role (a fixed list), recorded with **Record departure** |
| Bonus | Kept or forfeited. By default Resigned and Terminated forfeit it |
| Replaces | A link to the person they replaced, set by **Replace**: someone on the same position with a last day. A person is replaced at most once |
| Time | Share of full time, 100% by default. A part-time person fills that share of a seat: their days, pay and billing scale with it |
| Moved from | A link to their record on the position they came from, set by **Move**. One-time costs don't apply |
| Already onboarded elsewhere | A tick for someone who joins from outside this program already onboarded, so one-time costs don't apply. A move within the program uses **Move** instead |

**Move** (on a person in a seat) moves them to another position from a day: their
record here ends the day before with the reason Moved, and a new record on the
other position starts that day, linked back, with the same pay, time and status.
A person is moved from a record once.

**Paste several people** (People and open seats tab) takes one person per row, in
the order position code, name, start day, last day, status, share of full time,
then annual salary and day cost (tab or comma between them). Last day, status
(default Confirmed), share (default 100%) and pay can be left empty. The pay
columns are read only for someone who may see pay. Every row is checked and shown
before anything is added, nothing is added while a row is wrong, and a paste adds
at most 500 people.

A person cannot be removed while someone replaces them or was moved from them.

Each seat moves through four cost stages on its own: the fallback estimate
(no pay known), the budget salary, the person's own salary, then payroll
actuals. Revenue comes only from people working, capped at the planned
headcount; future open seats are forecast as *Unfilled* from their expected
start. A departure opens a gap in both revenue and cost until the replacement
starts. The rules are in [CALCULATIONS.md](CALCULATIONS.md#seats-and-people).

**People and open seats** (a tab on Team plan) lists the open seats by expected
start, as a recruiting queue, and everyone in a seat by position. HR's work is
done there. The Plan tab shows each position's seats today, and opening a
position shows its people with Fill seat, Record departure, Replace and Set
expected start. Where people are paid on days the plan has no seat for, the
position lists those dates and offers **Bill them** (raise the plan) or
**Record as not charged** (for a break the client doesn't pay for, such as a
holiday shutdown: the days stay costed and show as uncharged dates).

## One-time costs

Costs paid once for each new person in a seat, such as onboarding (recruiting
fees, visas, relocation) or IT equipment, are set as rules on the **One-time
costs** tab.

| Field | Meaning |
| --- | --- |
| Name | What the cost is |
| Worked out as | % of annual salary, or an amount per person (a fixed list) |
| Value | A link to an assumption, so changes can be previewed and adopted: a Team cost rate for a share of salary, a Unit cost for an amount per person |
| Months from start, spread | When the cost falls: 0 = the start month, −1 = the month before; spread evenly over that many months |
| Name | Different from every other rule, ignoring capitals and end spaces |
| Applies to | Employees, contractors, everyone, or picked positions. Picked positions are stored as links; a deleted position comes off the rules that pick it, and a position cannot be deleted while it is the only one such a rule picks |
| Every new person | On (default): replacements pick it up too. Off: only a seat's first hire |

Every person picks up each rule that applies on their start date, at their own
salary, or the position's budget until their pay is entered. Each open seat
forecast to be filled picks them up on its expected start at the budget salary;
when someone is added to that seat, their own amounts replace the forecast. A
person who moved from another position picks up none. The amounts are not
scaled by part-time share and are never billed, so they lower GP.

On a person, **One-time costs** shows each rule's amount and takes an amount for
that person (more for a visa and relocation, nothing for a local hire) and the
amount actually paid, with its month. A paid amount counts as an actual and
replaces the forecast. The tab totals the costs by rule and month, for all
workstreams or one.

## Team maturity

Each workstream's team has one **tier**, shown on the **Workstream teams** card of
the Plan tab: Allowance, Estimate, Submitted, Approved. It moves with the same
four steps as a forecast line:

| Step | Right | What happens |
| --- | --- | --- |
| Mark ready (and back) | `team.manage` | Allowance to Estimate, and back while not submitted |
| Submit to client | `plan.submit` | Estimate to Submitted; also sends a draft revision to the client |
| Record client approval | `plan.approve` | Submitted to Approved; also approves a submitted revision |
| Start a revision, submit it | `plan.submit` | Opens a revision on an Approved team, then sends it to the client |

At Allowance the team counts its planned positions in the Allowance range. Open
seats stay one step less firm than their team, as before.

**Locked while approved.** While a team is Approved with no revision open, its
positions' weekly headcount, charge-out role, charged share and uncharged
windows cannot change, no position can be added or removed, and Match people is
refused. Filling seats, departures, pay and payroll actuals are never locked.

**Revisions.** Starting a revision keeps a copy of what the client approved for
each position. While the revision is open the forecast counts the approved
copy, and positions can be changed. A position added during the revision shows
as **New in revision** and earns nothing until approval; a position the client
approved cannot be removed during a revision (set its headcount to zero). When
the client approves, the changed values count.

**Moving a position.** A position can move to another workstream unless either
team is Submitted, or Approved with no draft revision open.

**Client invoices on a team.** A client invoice (POs & invoices › Client
invoices) can name a workstream's team instead of a forecast line. The invoiced
part of the team's revenue is Actual, and the rest scales down. Invoicing above
the team's revenue is flagged on the card and in the cockpit.

## How it reaches the forecast

The calculation is in [CALCULATIONS.md](CALCULATIONS.md#team-plan-not-in-the-v3-workbook).
Each workstream's positions become one line, under the venue "Program team", in the
cockpit totals, breakdowns, phasing, snapshots and the GP bridge. Unlike a
forecast line, its cost comes straight from pay, so uncharged time lowers GP.

A position with no salary (or no contractor day cost) has its cost estimated
from its charge-out role: the client day rate less the item's estimated cost margin.
Team plan shows such costs marked "Est." with a note of how much team cost is
estimated, and the cockpit's Needs attention card counts positions that have
revenue but no salary. Entering pay replaces the estimate.

Venue-delivery staff (for example installation managers at each venue) stay on
that venue's forecast lines, not on the team plan.

## Importing a staffing sheet

Team plan → Import a sheet reads an .xlsx or .csv laid out as a weekly grid:

- one row per position, with a workstream column (carried down when blank) and a position column;
- one column per week, headed by the week's first date;
- optional rate and days columns, shown for comparison.

Totals rows are skipped. Rows below a cell reading "Excluded" are shown but left
unticked. Each sheet in a workbook can be picked, so different versions of the
plan can be loaded into different programs or compared. Each workstream the
sheet names is matched to the Workstreams list, ignoring capitals, and shown in
a table before adding: a name with no match is picked from the list, or added to
it when the person loading may manage lists (`reference.manage`). Charge-out
roles are matched to Labor catalog items by name and can be changed before
adding. Pay is not
on such sheets: add salaries after importing. Until then, each position's cost is
estimated from its charge-out role's client rate at that item's estimated cost margin.

## Actuals

Payroll actuals are recorded per person and month: the figure replaces that
person's planned cost. A figure for a whole position and month (days and cost)
is still accepted and replaces the position's planned days and cost.

## Who can do what

| Capability | Roles | Allows |
| --- | --- | --- |
| `costs.view` | cost roles | See the plan: headcount, days, charge rules, revenue, team total cost |
| `pay.view` | Program Director, Finance lead | See salaries, day costs, bonus and cost per position and area |
| `team.manage` | Program Director, Finance lead | Add and change positions, settings and one-time cost rules, update the plan to match people, mark a team's estimate ready |
| `plan.submit`, `plan.approve` | as set in Roles & Rights | Submit a team to the client, start a revision; record the client's approval |
| `team.staff` | Program Director, Finance lead, HR | Add, paste and move people, set their pay and dates, record departures, set expected starts, record payroll actuals, set a person's one-time amounts and what was paid |
| `team.people.view` | Program Director, Finance lead, area managers, HR | See who is in each seat (names and dates). Pay still needs `pay.view` |

HR has `team.staff`, `team.people.view` and `pay.view`, but not `costs.view`: it
sees positions, headcount, budget and actual pay, but no client rates, revenue,
margin or forecast lines.
