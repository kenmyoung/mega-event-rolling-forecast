# Working rules for this repository

- This is a generic rolling-forecast product. A specific event (the first is LA28) is only a *program* configured through data. Never put event-specific names, venues, workstreams, rates, margins or thresholds in code, defaults, UI copy or tests outside `test-data/`.
- `packages/engine` stays pure: no I/O, no framework imports, deterministic. All program configuration arrives in `ProgramInput`.
- Any change to calculation behaviour must keep `pnpm test` green against `test-data/reference`. If a rule intentionally departs from the v3 workbook, record it in `docs/CALCULATIONS.md` and regenerate or adjust the reference case in the same change.
- Never commit `.xlsx` source workbooks.
