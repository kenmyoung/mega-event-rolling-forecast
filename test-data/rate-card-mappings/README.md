# Rate-card import mappings

Program-specific mappings for the rate-card importer (`POST /programs/:id/imports/:importId/preview`).
The source workbooks are **not** committed (they hold submitted prices).

## look-signage.json

Maps the Look (Appendix B) and Signage (Appendix E) client rate cards, version 2026-11-24.
Upload the Look file first, then add the Signage file to the same import, so the file names
`look.xlsx` and `signage.xlsx` match by upload order (or edit the `file` values).

It reproduces the loading rules recorded in the v3 workbook's Rate Card Notes:
variant items (`-RENT`, `-ECO`, `-ECO-RENT`, `-INST`, `-DEL`, `-SUN`, `-NGT`), Look staffing
values winning over Signage, vehicles and tools from the Signage card, surcharges skipped
(recorded as assumptions instead), prices rounded to 4 decimals, and duplicate codes loaded
with a `-B` suffix.

Trial run against the v3 baseline (2026-12-10): 504 coded rows read; 435 prices unchanged,
216 changed prices loaded as Proposed versions, 54 new items (mostly KOP install prices now
on the card). Load log: duplicate LOK-PEI-003 loaded as LOK-PEI-003-B; no bids on
LOK-BOI-003, LOK-BOI-006, SIG-MAT-60; 145 items with volume tiers (first tier loaded).
ADD-WH-CREW and ADD-VCM come from the Additional Costs tab and are maintained by hand.

## look-signage-day-types.json

The same mapping, except that the staffing sheets' **Sunday and public holiday** and **Overnight**
columns load as day prices on the main item instead of `-SUN` and `-NGT` variant items.
Set up these day types in Program setup › Day types first (codes must match):

| Code | Name | Covers |
| --- | --- | --- |
| `hol` | Public holiday | the holiday list |
| `sun` | Sunday | Sunday |

The card has no Saturday column, so Saturday bills at the business-day price.
