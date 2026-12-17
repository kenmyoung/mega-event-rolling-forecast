# Importing purchase orders, supplier invoices and client invoices

Finance records reach the forecast in two ways: entered by hand (`/commitments`,
`/purchase-orders`, `/purchase-orders/:id/invoices`), or imported from a
finance-system export. Both need `commitments.manage` (Program Director,
Finance lead) and `costs.view`. Venue roles never see these records or the
line figures they drive. The fields and their rules are in
[PROGRAM_SETUP.md](PROGRAM_SETUP.md#purchase-orders-invoices-risks-and-drawdowns).

## How an import runs

The import uses the same upload → preview → commit flow as rate cards
([RATE_CARD_IMPORT.md](RATE_CARD_IMPORT.md)). It accepts any column layout,
because a mapping says which column holds which field.

1. **Upload.** Send `POST /programs/:id/imports/records?kind=<kind>&fileName=<name>` with the file as the body.
   - The kind is `purchase_orders`, `supplier_invoices` or `client_commitments`, or one of the two kinds below.
   - The file can be `.xlsx` (Content-Type `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`) or `.csv` (`text/csv`). A CSV file appears as one sheet named `CSV`.
   - The response lists the sheets with their headings and sample rows, the fields this kind understands, and a suggested mapping, which is the last committed mapping for this kind if its sheet is present.
2. **Preview.** Send `POST /imports/:importId/preview` with a mapping. It returns:
   - every record that would be created or updated;
   - the changed fields, with their old and new values;
   - a load log.
   Nothing is written yet.
3. **Commit.** Send `POST /imports/:importId/commit` with `{ version }`.
   - Commit plans the import again. If the result differs from the preview, it returns 409. This happens when someone has changed a record the file touches, or a value the preview showed.
   - If the load log has any errors, commit returns 422.
   - The commit is written as one audit event (`record_import`). It holds the file's hash, the summary, the load log, the ids it wrote and the suppliers it added; each supplier added also has its own audit entry.

## Mapping

```json
{
  "sheet": "CSV",
  "headerRow": 1,
  "columns": { "poNumber": "A", "supplier": "B", "description": "C", "line": "D", "amount": "E", "status": "F" },
  "defaults": { "status": "Open" },
  "note": "Weekly PO export"
}
```

`columns` maps each field to a column letter. Use `defaults` for a field that has no column in the file.

The first field listed for each kind is the record's number. The import uses it to match rows to records that already exist.

| Kind | Fields (required in bold) |
|---|---|
| purchase_orders | **poNumber**, **line** (forecast line code), **amount**, supplier (a supplier's name; needed on a new order), description (at most 120 characters), status (Open, Closed, Cancelled; default Open), sellValueCovered (shown as Revenue covered), issuedOn, note |
| supplier_invoices | **invoiceNumber**, **poNumber** (must exist), **amount**, invoicedOn, note |
| client_commitments | **reference** (the invoice number), line (a Rate card or Fixed line) or workstream (a workstream with a team on the team plan), one of the two on each row, **amount**, date, note. These are client invoices: the only client record, shown as Client invoices. There is no type; a `type` column or default in a layout saved earlier is ignored |

## Rules

- **Matching.** Each row is matched by its number, ignoring capitals and end spaces; a record keeps the spelling it has. A supplier invoice is matched by its invoice number within its PO. Line codes are matched the same way, and a workstream by its name ignoring capitals.
  - A new number creates a record.
  - An existing number with different values updates the record. Only the fields the mapping supplies are changed, so a note added by hand stays.
  - Identical rows are counted as unchanged.
- **Records missing from the file are not touched.** An export does not have to contain every record. To remove a record, delete it by hand, with a reason.
- **Amounts** can be written as `1250`, `1,250.50`, `$1,250` or `(300)` (negative).
- **Dates** must be ISO (`2030-04-01`) or Excel date cells. Ambiguous forms such as `04/05/2030` are refused rather than guessed.
- **Status** values are matched without regard to case.
- **Suppliers.** A supplier is matched by name, ignoring capitals and end spaces. A name that is not in Suppliers is listed in the preview, in the load log and above the changes, and loading adds it as a supplier, when the person loading may maintain the catalog (`catalog.manage`). Otherwise those rows are held back with a warning and the rest of the file loads; they load once someone adds the supplier. An empty supplier on a row for an order that exists leaves that order's supplier alone. A retired supplier is refused, except on an order that already has it.
- **Revenue covered** is loaded as the file gives it. A new order with no figure starts at zero: the suggestion on the form is not applied by an import.
- **Errors** block commit:
  - an unknown forecast line or PO;
  - a new purchase order with no supplier, or a supplier that is retired;
  - a supplier invoice number that the same supplier already has on another order;
  - a client invoice on an Expense line;
  - a value that is not a number, date or allowed choice;
  - an empty required field;
  - the same number twice in one file.
- **Warnings** do not block commit:
  - a PO invoiced beyond its value, counting invoices already stored;
  - an invoice against a cancelled PO.

## Expense-line cost rows and one-time team costs

The same flow loads two more kinds, with their own permissions:

- **`expense_rows`**: cost rows on expense lines. Needs `lines.manage` and `costs.view`
  (Program Director, Finance lead, area managers). Fields: `line` (an expense line's code),
  `description`, `quantity` (default 1), `unit` (a name in the program's Units list, ignoring
  capitals; blank = no unit; any other name is refused, so add it on Program setup first),
  `unitCost`, `basis` (`Estimate`, `Quoted` or
  `Signed`), `month` (`YYYY-MM`, blank = spread over the line) and `note`. A row is matched
  by its line and description. A typed unit cost replaces an assumption the row used. The
  line must already exist and be an expense line.
- **`one_time_costs`**: people's one-time team costs. Needs `team.staff` and `pay.view`
  (Program Director, Finance lead, HR). Fields: `person` (their name on the team plan),
  `position` (their position's code, such as P-004; needed only when the name is on more
  than one position, as after a Move), `rule` (the one-time cost's name), `override` (the
  person's own amount; blank = the rule's), `actual` (the amount paid), `actualMonth`
  (`YYYY-MM`) and `note`. A row is matched by person, position and rule. Two people with
  the same name on the same position can't be told apart, so such a row is refused until
  one is renamed.

Months can be written `2030-04`, or as a date or Excel date cell in that month.

## How the records reach the forecast

- A PO's invoiced amount is the sum of its live invoices.
- The engine works out committed cost from the PO and its invoices:
  - an Open PO commits the greater of its value and the amount invoiced;
  - a Closed PO commits what was invoiced;
  - a Cancelled PO commits nothing.
- Client invoices are actuals. They do not set a line's revenue: the invoiced part of it shows as Actual, and the rest stays at the line's tier. Client budgets, fixed contracts and change orders are no longer recorded; the client's approval is the line reaching Approved (see [VENUE_PLANS.md](VENUE_PLANS.md#line-maturity)).
- The full parity test (`apps/api/test/commitments.test.ts`) stores the v3 reference cases entirely through the database, including commitments and POs. It checks that every line result matches the reference case.

When the finance system's export format is known, write a mapping for it. No code change is needed.
