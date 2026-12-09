# Reference cases

Each folder is one case for the engine's parity tests:

- `input.json`: the workbook's inputs in the engine's `ProgramInput` shape
- `expected.json`: the workbook's calculated values

| Case | What it covers |
|---|---|
| `v3-baseline` | The v3 workbook as received (Excel-calculated). Lump-sum lines, commitments, POs, risk, contingency, phasing, bridge. Its quantity sheets are empty. |
| `v3-scenario` | v3 plus synthetic supplier rates (signed, quoted, split, expired), a recipe, a mix profile, Agreed / Proposed client rates, print / labor / equipment rows across all tiers, bad rows and an over-invoiced PO. Recalculated by LibreOffice. |
| `v3-scenario-preview` | The same, in preview mode (Active + Proposed assumptions and client rates). |

LibreOffice was checked as an oracle: recalculating the unmodified v3 workbook in LibreOffice reproduces Excel's saved values with zero differences.

## Rebuilding

```bash
python3 -I tools/reference/extract.py v3.xlsx test-data/reference/v3-baseline

python3 -I tools/reference/make_scenario.py v3.xlsx /tmp/scenario.xlsx            # add --preview for the preview case
python3    tools/reference/recalc.py /tmp/scenario.xlsx                             # needs LibreOffice + python3-uno
python3 -I tools/reference/extract.py /tmp/scenario.xlsx test-data/reference/v3-scenario
```

These files contain commercially sensitive rates. Keep the repository private.
