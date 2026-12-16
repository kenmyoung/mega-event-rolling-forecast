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
| Code, title | How the position is named in the plan |
| Area | The workstream the cost and revenue report under |
| Employment | Employee (costed from salary) or Contractor (costed from a day cost) |
| Charge-out role | A catalog item; its client rate is the day rate charged to the client. Blank = no charge-out rate |
| Tier | Quantity tier, for confidence and ranges like any other quantity |
| Annual salary | Employees only: the budget salary for open seats and people whose pay isn't entered. Seen only by roles with `pay.view` |
| Day cost | Contractors only: the budget day cost, as above. Seen only by roles with `pay.view` |
| Benefits, bonus | Assumptions whose purpose is Team cost rate (a share of salary), so changes can be previewed and adopted |
| Bonus month | When the bonus is paid. Blank = the month of the last day worked |
| Charged share | 0–100% of worked days charged to the client |
| Uncharged windows | Date ranges with no charge, for example before the client contract starts |
| Weekly headcount | Headcount for each week, keyed by the week's first day. The number of seats, and the cap on what is billed |
| Expected start for open seats | Optional. When recruiting has a date for the open seats. Set by staffing |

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
| Name | Who it is |
| Status | Confirmed, or Offer (accepted, start not confirmed). Both count as filled |
| Start, end | First and last day. No end = to the end of the plan |
| Annual salary or day cost | Their own pay. Blank = the position's budget until known |
| Benefits % | Optional override of the position's benefits assumption |
| End reason | Resigned, Terminated, Moved or End of role, recorded with **Record departure** |
| Bonus | Kept or forfeited. By default Resigned and Terminated forfeit it |
| Replaces | The person they replaced, set by **Replace** |
| Time | Share of full time, 100% by default. A part-time person fills that share of a seat: their days, pay and billing scale with it |
| Moved from another position | Already onboarded, so one-time costs don't apply |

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
| Worked out as | % of annual salary, or an amount per person |
| Value | An assumption, so changes can be previewed and adopted: a Team cost rate for a share of salary, a Unit cost for an amount per person |
| Months from start, spread | When the cost falls: 0 = the start month, −1 = the month before; spread evenly over that many months |
| Applies to | Employees, contractors, everyone, or picked positions |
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

## How it reaches the forecast

The calculation is in [CALCULATIONS.md](CALCULATIONS.md#team-plan-not-in-the-v3-workbook).
Each area's positions become one line, under the venue "Program team", in the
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

- one row per position, with an area column (carried down when blank) and a position column;
- one column per week, headed by the week's first date;
- optional rate and days columns, shown for comparison.

Totals rows are skipped. Rows below a cell reading "Excluded" are shown but left
unticked. Each sheet in a workbook can be picked, so different versions of the
plan can be loaded into different programs or compared. Charge-out roles are
matched to catalog items by name and can be changed before adding. Pay is not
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
| `team.manage` | Program Director, Finance lead | Add and change positions, settings and one-time cost rules, and update the plan to match people |
| `team.staff` | Program Director, Finance lead, HR | Add people, set their pay and dates, record departures, set expected starts, record payroll actuals, set a person's one-time amounts and what was paid |
| `team.people.view` | Program Director, Finance lead, area managers, HR | See who is in each seat (names and dates). Pay still needs `pay.view` |

HR has `team.staff`, `team.people.view` and `pay.view`, but not `costs.view`: it
sees positions, headcount, budget and actual pay, but no client rates, revenue,
margin or forecast lines.
