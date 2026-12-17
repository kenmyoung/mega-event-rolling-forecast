# Reference cases

Each folder is one case for the engine's parity tests:

- `input.json`: the workbook's inputs in the engine's `ProgramInput` shape
- `expected.json`: the workbook's calculated values, except those listed under its `recalculated` key

| Case | What it covers |
|---|---|
| `v3-baseline` | The v3 workbook as received (Excel-calculated). Lump-sum lines, commitments, POs, risk, contingency, phasing, bridge. Its quantity sheets are empty. |
| `v3-scenario` | v3 plus synthetic supplier rates (signed, quoted, split by an assignment, expired), a recipe, a mix profile, Agreed / Draft client rates, print / labor / equipment rows across all tiers, bad rows and an over-invoiced PO. Recalculated by LibreOffice. |
| `v3-scenario-preview` | The same, in preview mode (Active + Proposed assumptions and client rates). |

LibreOffice was checked as an oracle: recalculating the unmodified v3 workbook in LibreOffice reproduces Excel's saved values with zero differences.

## Line maturity

The app departs from the workbook on purpose in how a line's revenue matures (`docs/CALCULATIONS.md`, "Line maturity"), so each case is converted after it is extracted:

- `input.json`: quantity rows lose their own tier and each line gets one (the tier of its first row in the workbook, with Actual read as Approved and a blank as Estimate; one line is put at Submitted by hand, since the workbook has no Submitted). A Fixed line with a fixed contract has the contract plus approved change orders as its amount and is Approved. Every other line is at Allowance. Client commitments other than invoices are dropped, and so are the revenue lump-sum bands.
- `expected.json`: every workbook value the engine still reproduces on the converted input is kept as the workbook has it. A value the new rules change is replaced by the engine's, and its path is listed under `recalculated`, so the file says which figures are still the workbook's and which are not. Fields the model no longer has are removed and its new ones are added (and listed).

The recalculated figures are therefore checked by the engine's own hand-worked tests (`packages/engine/test/maturity.test.ts`), not by the workbook.

## Supplier assignment

The app also departs from the workbook in who a row's cost is taken from (`docs/CALCULATIONS.md`, "Supplier assignment"): a quote no longer carries a volume share, and a supplier assignment says who does the work. Each case is converted the way the database upgrade converts stored quotes:

- `input.json`: an item with several live quotes gets one assignment for the whole program (`supplierAssignments`) that splits it between the suppliers whose quote carried a share, by those shares, and `share` comes off every quote. The scenario cases have one such item, split 60 / 40.
- `expected.json`: not changed. The blend is the same arithmetic on the same numbers, so every item, line and dashboard value is still the one the file had. The tool checks that and refuses to write a case where a value would move.

The new rules the workbook has no case for (the closest assignment by place and cover, the dearest quote, an assigned supplier with no quote) are checked by the engine's own hand-worked tests (`packages/engine/test/suppliers.test.ts`).

## Rebuilding

```bash
python3 -I tools/reference/extract.py v3.xlsx test-data/reference/v3-baseline

python3 -I tools/reference/make_scenario.py v3.xlsx /tmp/scenario.xlsx            # add --preview for the preview case
python3    tools/reference/recalc.py /tmp/scenario.xlsx                             # needs LibreOffice + python3-uno
python3 -I tools/reference/extract.py /tmp/scenario.xlsx test-data/reference/v3-scenario

# then bring each extracted case to the line maturity model (running it twice changes nothing)
pnpm --filter @rolling-forecast/api exec tsx ../../tools/reference/line-maturity.ts ../../test-data/reference/v3-baseline ../../test-data/reference/v3-scenario ../../test-data/reference/v3-scenario-preview

# and then to supplier assignments (running it twice changes nothing)
pnpm --filter @rolling-forecast/api exec tsx ../../tools/reference/supplier-assignment.ts ../../test-data/reference/v3-baseline ../../test-data/reference/v3-scenario ../../test-data/reference/v3-scenario-preview
```

These files contain commercially sensitive rates. Keep the repository private.
