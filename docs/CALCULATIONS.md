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

9. **Phasing window.** v3 phases 22 months from the phasing start month. Amounts outside the window show as "EAC not phased". *Engine: the window length is a program setting.*

10. **Lookups take the first match.** Where duplicate Active (or Proposed) versions exist, the first row wins, as with a spreadsheet lookup. The app prevents duplicates with a database constraint (ASM-02), so this only matters for imports. Imports must reject duplicates.

## Precision

The engine computes in double precision, like Excel. Reference tests compare amounts to within half a cent, and ratios to within 1e-7. Rounding to 2 decimals for amounts and 4 for rates (NFR-08) happens at storage and display, never mid-calculation.
