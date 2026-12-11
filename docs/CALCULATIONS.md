# Calculation notes

The engine reproduces the v3 workbook exactly (see `test-data/reference`). Building it surfaced places where the workbook and the requirements document (v0.1) differ, or where the workbook's behaviour is a choice worth confirming before the app relies on it. Each one is listed below, along with what the engine does today.

## Differences from the requirements document

1. **Lump-sum bands missing from the requirements.** The workbook applies bands that the requirements' default-band table leaves out. These are Fixed contract −2% / +2%, Budget approved −10% / +5% and PO issued (open PO cost) −2% / +5%. The requirements say only "Actual, Agreed and Invoiced carry 0%". *Engine: follows the workbook. All bands are program configuration.* → Add these to the requirements' band table.

2. **"Downside GP %" is risk-adjusted.** The cockpit KPI labelled Downside GP % is the downside *risk-adjusted* GP %. That is downside gross profit, minus open risks at max × probability, minus management reserve, divided by downside revenue. In v3 this shows 4.8%, against 10.0% before risk. *Engine: `kpis.downsideGpPct` follows the workbook; the unadjusted figure is `atCompletion.downside.gpPct`.* → Confirm which one the KPI tile should show, and label it explicitly.

## Workbook behaviours to confirm

3. **Revenue basis precedence.** A line's revenue EAC is: the fixed contract (only when its model is Fixed and a contract exists), else rate-card revenue, else the approved budget, else the revenue assumption. A Rate-card line with a signed fixed contract ignores the contract, and a Fixed line with quantities but no contract uses its rate-card revenue.

4. **One check per line.** Line checks stop at the first failure, in this order: no revenue source, no margin source, PO cover above EAC, EAC above budget, bad phasing dates. A line that fails two checks shows only the first. *Proposal for the app: show every failing check.*

5. **Certainty grids include rows the forecast rejects.** Quantity rows on an unknown line ID still count in the certainty grids, but in no forecast line. So the grids can total more than rate-card revenue. *Proposal for the app: exclude rejected rows from the grids, and list them in model health instead.*

6. **Item side "Both" prices like "Sell".** Only "Cost" items (recipe components) are treated differently.

7. **Mix tiers take the weakest component.** A mix row's client-rate status and supplier basis are the lowest of its components. That matches the requirements.

8. **Unknown tiers adjust by 0%.** A row with a missing or unrecognised quantity tier gets no band. It is flagged "Missing quantity tier" and adds no uncertainty to the range.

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
- **Confidence.** Revenue counts as rate-card revenue, Agreed or not by the role's client-rate status. Employee pay counts as Signed cost, contractor day cost as Quoted, an estimated cost as Fallback. Months with recorded actuals count as Actual cost and replace that month's planned cost. Ranges use the quantity band for the position's tier and the client- and supplier-rate bands.

## Program stage (not in the v3 workbook)

A program has a stage: Pursuit, Awarded or Contracted (Program settings). Programs created before the setting existed are Contracted.

- **Pursuit.** Nothing has been awarded yet, so the cockpit's revenue firmness puts all revenue (program total, venue and workstream rows) under Assumption, whatever the rate status, tier or commitment behind it.
- **Awarded and Contracted.** Firmness follows the normal revenue ladder.
- **Display only.** The stage regroups firmness for display. It does not change the engine's EAC, ranges, downside or upside, so it needs no reference case.

## Precision

The engine computes in double precision, like Excel. Reference tests compare amounts to within half a cent, and ratios to within 1e-7. Rounding to 2 decimals for amounts and 4 for rates (NFR-08) happens at storage and display, never mid-calculation.
