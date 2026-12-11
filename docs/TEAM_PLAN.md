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
| Annual salary | Employees only. Seen only by roles with `pay.view` |
| Day cost | Contractors only. Seen only by roles with `pay.view` |
| Benefits, bonus | Assumption keys (fractions of salary), so changes can be previewed and adopted |
| Bonus month | When the bonus is paid. Blank = the month of the last day worked |
| Charged share | 0–100% of worked days charged to the client |
| Uncharged windows | Date ranges with no charge, for example before the client contract starts |
| Weekly headcount | Headcount for each week, keyed by the week's first day |

Program settings for the team: **days per week** (a headcount-week's working
days) and **working days per year** (turns annual pay into a day cost).

## How it reaches the forecast

The calculation is in [CALCULATIONS.md](CALCULATIONS.md#team-plan-not-in-the-v3-workbook).
Each area's positions become one line, under the venue "Program team", in the
cockpit totals, breakdowns, phasing, snapshots and the GP bridge. Unlike a
forecast line, its cost comes straight from pay, so uncharged time lowers GP.

A position with no salary (or no contractor day cost) has its cost estimated
from its charge-out role: the client day rate less the item's fallback margin.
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
estimated from its charge-out role's client rate at that item's fallback margin.

## Actuals

Pay or timesheet actuals are recorded per position and month (days and cost).
A month with an actual uses it instead of the planned cost.

## Who can do what

| Capability | Roles | Allows |
| --- | --- | --- |
| `costs.view` | cost roles | See the plan: headcount, days, charge rules, revenue, team total cost |
| `pay.view` | Program Director, Finance lead | See salaries, day costs, bonus and cost per position and area |
| `team.manage` | Program Director, Finance lead | Add and change positions, settings and actuals |
