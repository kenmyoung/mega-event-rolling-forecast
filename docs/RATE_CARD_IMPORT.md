# Rate-card import

Client and supplier rate cards arrive as Excel workbooks laid out by whoever issued them. The importer
reads them through a **mapping** (which sheet, which row holds the headings, which column is what), shows a
**preview with a load log**, and writes nothing until someone **commits**.

## Flow

| Step | Endpoint | What happens |
|---|---|---|
| Upload | `POST /programs/:id/imports/rate-card?fileName=…` (body: the .xlsx) | Reads every sheet's values. Returns headings, sample rows and a suggested header row per sheet, plus the last committed mapping if the sheets match. |
| Add a file | `POST /programs/:id/imports/:importId/files?fileName=…` | For cards that must be checked against each other (the same code priced on two cards). |
| Preview | `POST /programs/:id/imports/:importId/preview` (body: mapping) | Plans the import against the current catalog and rates. Returns the summary, the load log and every change. |
| Commit | `POST /programs/:id/imports/:importId/commit` `{ version }` | Re-plans against current data. If anything changed since the preview it refuses (409); if the log has errors it refuses (422). Otherwise writes one recorded `import` change, audited. |
| Discard | `POST /programs/:id/imports/:importId/discard` | |

Needs `rates.manage`.

## What a commit writes

- **New items** for codes not in the catalog, with the mapping's defaults (discipline, unit, side, fallback margin), overridable by code-pattern rules and per price column.
- **Client rates**: an item with no Active rate gets an Active version with the mapping's agreement status (e.g. Submitted). A different price for an item that has one becomes a **Proposed** version, so nothing changes in the forecast until it is adopted. Equal prices are left alone.
- **Supplier rates** (supplier sheets): a new row per changed price; the supplier's previous rows for that item are marked Expired.

## Mapping options

Per file: `agreement`, `onDuplicate` (`suffix` loads a repeated code with different values as `CODE-B`, `first` keeps the first), `roundTo` (decimal places), `note`.

Per sheet:

- `sheet`, `file` (when several files hold a sheet of that name), `label` (shown in the log), `headerRow`, `kind` (`client` or `supplier`; supplier sheets need `supplier` and `supplierStatus`).
- `columns`: `code`, `description` (one or more columns, joined with " – "), `unit`, `discipline`, `share` (supplier volume share), `tier` (quantity band, used in the log).
- `rates`: one or more price columns. Each extra column is a linked variant item, coded with its `suffix` (e.g. `-RENT`) and named by `variant`. Options: `unit`, `fallbackMarginKey`, `onlyIfDifferent` (skip where equal to the row's main price), `orColumn` (use another column where this one is empty).
- `codePattern`: only matching text in the code column counts as an item; anything else is a heading.
- `exclude`: matching codes are skipped and noted.
- `rules`: `{ match, discipline?, unit?, side?, fallbackMarginKey? }` for new items whose code matches.
- `zeroMeansNotOffered` (default true).

### Day-type price columns

A price column with `dayTypes` loads as the main item's price on those days instead of as a variant
item, for example `{ "column": "G", "dayTypes": ["sun", "hol"] }` for a "Sunday and public holiday"
column, or `["overnight"]` for an overnight column. Codes are the program's day types (Program setup ›
Day types) plus `overnight`; an unknown code is an error in the load log and that column is not
loaded. Such a column takes no `suffix`. `onlyIfDifferent` skips a day price equal to the base price.
A day type with no column keeps the base price (or the program's uplift). Supplier cards work the
same way. A mapping with no day-type columns leaves items' day prices as they are. The preview counts
rates loaded with day prices and lists them beside each rate.

### Rental period and charge columns

For Rental items (vehicles, plant, equipment), a price column with `period` loads as one of the main
item's hire periods, and one with `charge` as its drop-off or pick-up charge per unit, instead of as a
variant item. For example, a card with daily, weekly and four-week prices and delivery and collection
charges:

```json
"rates": [
  { "column": "C" },
  { "column": "D", "period": { "name": "Week", "days": 7 } },
  { "column": "E", "period": { "name": "4 weeks", "days": 28 } },
  { "column": "F", "charge": "dropOff" },
  { "column": "G", "charge": "pickUp" }
]
```

The main column is the one-day price. Where a card has no one-day price for a row, its periods still
load with no day price. Name and size the periods as each card does; two period columns on one sheet
cannot have the same length. Such columns take no `suffix`. Supplier quotes work the same way. A
mapping with no period or charge columns leaves items' rental terms as they are. New items are priced
as Rental when the sheet maps periods or charges, as Labor when it maps day types, else as Unit; set
`defaults.pricing` or a rule's `pricing` to choose. The preview counts rates loaded with rental
periods and lists them beside each rate.

## Reading rules

- Formulas give their cached values; merged cells count once (top-left).
- Prices may be numbers or text such as `$1,320.00`.
- Empty, `N/A`, `-` and `none` mean "does not apply" and are skipped silently. Any other text (`No Bid`, `TBC`, a date) is a **no bid**: logged, not loaded.
- Rows with no code under a coded row are **volume tiers** of that item. The first priced tier is loaded and the tiers are listed in the log, since a rate is one price per item today.

## Load log entries

| Type | Level | Meaning |
|---|---|---|
| `no_bid` | warning | Price cell holds text, not a price. Not loaded. |
| `duplicate_code` | warning | Same code twice on a sheet with different values. Loaded with a suffix, or skipped. |
| `duplicate_identical` | info | Same code twice with the same values. Loaded once. |
| `conflict` | warning | Two client sheets price a code differently. The earlier sheet in the mapping wins. |
| `same_on_cards` | info | Two client sheets agree. Loaded once. |
| `tiers` | info | Volume tiers found. First tier loaded. |
| `excluded` | info | Skipped by the `exclude` pattern. |
| `unknown_item` | warning | Supplier price for a code not in the catalog. |
| `cost_item` | error | Client price for a cost-only component. |
| `invalid` | error | Negative price. |
| `missing_sheet` | error | Mapped sheet not in the uploaded files. |
