# Rate-card import

Client and supplier rate cards arrive as Excel workbooks laid out by whoever issued them. The importer
reads them through a **mapping** (which sheet, which row holds the headings, which column is what), shows a
**preview with a load log**, and writes nothing until someone **commits**.

## Templates

Under **New import**, a rate-card manager can download a template for each pricing model:
`GET /programs/:id/imports/rate-card-template?model=labor|rental|unit`. Each holds the template sheet
(headings on row 5, **Supplier** and **Supplier status** on rows 2–3), an Instructions sheet and a hidden
Lists sheet with the program's units and disciplines for the dropdowns.
The dropdowns offer the program's Units and Disciplines lists in their own order, without retired
values, followed by any other unit or discipline its catalog items already use.

**Units and disciplines not in the lists.** A new item's unit and discipline, from the file or from
the mapping's defaults and rules (a saved layout included), are matched to the program's Units and
Disciplines lists ignoring capitals and end spaces; a retired value counts as being in the list. A
value the list lacks is shown in the preview under **Units and disciplines not in the lists**, each
with a picker:

- pick the list value it means (a misspelling, or a value renamed since the layout was saved): the
  new items take that value, and the pick is kept in the mapping (`listPicks`);
- or leave it to be **added to the list** on commit, at the end of the list, in the same recorded
  change. Adding needs the right to maintain the lists (`reference.manage`). For anyone else the load
  log has an error for each value until it is picked, so the import cannot be committed.

| Template | Headings |
|---|---|
| Labor | Code, Description, Unit, Discipline, Price, one column per program day type (its name), one per shift other than the standard one (its name) |
| Rental | Code, Description, Unit, Discipline, Day (1 day), Week (7 days), 4 weeks (28 days), Drop-off charge, Pick-up charge |
| Unit | Code, Description, Unit, Discipline, Price |

A sheet is read as a template when a row in its first ten starts with `Code` and every heading on it is
one of these (any period named `Name (N days)`). A blank Supplier means client prices. When the upload's
only coded sheets are templates, the upload is planned at once and opens on the preview.

## Column picker

Other cards are mapped on screen: each heading gets a dropdown saying what the column holds, suggested from
the heading words (`suggestColumns` in `packages/domain/src/rate-card-columns.ts`) and turned into the
mapping below (`sheetMappingFromPicks`). **New items from this import** sets `defaults.discipline` and
`defaults.fallbackMarginKey` on every loaded sheet; the margin list is the program's live assumptions whose
purpose is Margin. A mapping that names anything else loads its new items without an estimated cost margin and says so in the log. A stored mapping opens as picks; settings the picker does not show
(code pattern, exclusions, rules, defaults, `orColumn`, `onlyIfDifferent`) are kept as they are. The JSON
mapping below is what the screen sends and what the preview endpoint takes.

## Flow

| Step | Endpoint | What happens |
|---|---|---|
| Upload | `POST /programs/:id/imports/rate-card?fileName=…` (body: the .xlsx) | Reads every sheet's values. Returns headings, sample rows and a suggested header row per sheet, plus the last committed mapping if the sheets match. |
| Add a file | `POST /programs/:id/imports/:importId/files?fileName=…` | For cards that must be checked against each other (the same code priced on two cards). |
| Preview | `POST /programs/:id/imports/:importId/preview` (body: mapping) | Plans the import against the current catalog and rates. Returns the summary, the load log and every change. |
| Commit | `POST /programs/:id/imports/:importId/commit` `{ version }` | Re-plans against current data. If anything changed since the preview it refuses (409); if the log has errors it refuses (422). Otherwise writes one recorded `import` change, audited. |
| Discard | `POST /programs/:id/imports/:importId/discard` | |

Needs `catalog.manage`. A card with any client sheet also needs `client_rates.manage`, checked at upload (templates), preview and commit; a supplier sheet also needs `costs.view`. Someone with the catalog right alone can load supplier cards: the column picker reads every sheet as a supplier quote for them.

## What a commit writes

- **New items** for codes not in the catalog, with the mapping's defaults (discipline, unit, side, estimated cost margin), overridable by code-pattern rules and per price column. Codes are matched to the catalog ignoring capitals and end spaces. Unit and discipline are linked to the program's lists (a name the list lacks is picked in the preview, or added on commit by someone who may maintain the lists). A new item with no description takes its code as the description. A code that belongs to a mix is refused.
- **New suppliers** for supplier names the program lacks, each audited. Names are matched ignoring capitals and end spaces. A sheet for a retired supplier is an error: restore the supplier first.
- **Client rates**: an item with no Active rate gets an Active version with the mapping's agreement status (e.g. Submitted). A different price for an item that has one becomes a **Proposed** version, so nothing changes in the forecast until it is adopted. Equal prices are left alone.
- **Supplier rates** (supplier sheets): a new row per changed price; the supplier's previous live quote for that item is marked Expired, so a supplier never has two live quotes for one item.

## Mapping options

Per file: `agreement`, `onDuplicate` (`suffix` loads a repeated code with different values as `CODE-B`, `first` keeps the first), `roundTo` (decimal places), `note`.

Per sheet:

- `sheet`, `file` (when several files hold a sheet of that name), `label` (shown in the log), `headerRow`, `kind` (`client` or `supplier`; supplier sheets need `supplier` and `supplierStatus`).
- `columns`: `code`, `description` (one or more columns, joined with " – "), `unit`, `discipline`, `tier` (quantity band, used in the log). A `share` column in a mapping saved before supplier assignments is ignored: a quote carries no share, and who does the work is set under Rate cards › Assignments.
- `rates`: one or more price columns. Each extra column is a linked variant item, coded with its `suffix` (e.g. `-RENT`) and named by `variant`. Options: `unit`, `fallbackMarginKey`, `onlyIfDifferent` (skip where equal to the row's main price), `orColumn` (use another column where this one is empty).
- `codePattern`: only matching text in the code column counts as an item; anything else is a heading.
- `exclude`: matching codes are skipped and noted.
- `rules`: `{ match, discipline?, unit?, side?, fallbackMarginKey? }` for new items whose code matches.
- `zeroMeansNotOffered` (default true).

### Day-type price columns

A price column with `dayTypes` loads as the main item's price on those days or shifts instead of as
a variant item, for example a "Sunday and public holiday" column that names both day types, or a
column for the night shift. The mapping form lists the program's live day types and its shifts other
than the standard one (Program setup › Day types); a saved mapping remembers the day type or shift
itself, so renaming one does not break it (a mapping saved before day types were records is read
across by its old codes). In the stored mapping each entry of `dayTypes` is the id of a day type or
shift. One the program does not have, or a retired one, is an error in the load log and that column
is not loaded. Such a column takes no `suffix`. `onlyIfDifferent` skips a day price equal
to the base price. A day type with no column keeps the base price (or the program's uplift). Supplier
cards work the same way. A mapping with no day-type columns leaves items' day prices as they are.
Only items priced as Labor take these prices: for any other item the price is left out with a warning
in the log. The preview counts rates loaded with day prices and lists them beside each rate.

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
| `invalid` | error | Negative price, or a new item whose code is a mix's code. |
| `mapping` | error or warning | A sheet for a retired supplier (error); an estimated cost margin that is not a live Margin assumption (warning, new items load without one). |
| `missing_sheet` | error | Mapped sheet not in the uploaded files. |
