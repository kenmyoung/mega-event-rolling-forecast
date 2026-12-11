# Snapshots and the gross-profit bridge

## Snapshots (SNP-01)

- A snapshot stores the engine **input** (everything needed to recalculate) and the
  engine **result** (minus the rate book, which is rebuilt from the input), including
  every priced row with its quantity, client rate and cost rate. That is what a later
  price / volume split (SNP-03) needs.
- Snapshots are immutable: a database trigger refuses `UPDATE` and `DELETE` on `snapshots`.
- **On demand:** `POST /programs/:id/snapshots { label }`, capability `snapshots.take`
  (Program Director and Finance lead, provisional).
- **Month end:** the API checks at start-up and hourly. For each program created before
  the current month began, it takes one `month_end` snapshot for the month just closed
  (`period` = YYYY-MM), labelled "Month end Mon YYYY". A unique index keeps it to one.
  The snapshot is the forecast as it stands when the check runs, normally within an hour
  of the month ending.
- Snapshots are taken from the Active forecast, never from preview.

## Comparing (SNP-02, RPT-06)

`GET /programs/:id/snapshots/compare?from=&to=&level=` where `from` and `to` are snapshot
ids or `live`, and `level` is `program`, `venue`, `workstream` or `line`. Every route
needs `costs.view`.

- Rows are grouped at the level and sorted by the size of the GP change. Keys found on
  one side only are marked `added` or `removed`.
- The bridge is by workstream: `prior GP + Σ(revenue change − cost change) = current GP`,
  exactly (`gpBridge` in the engine; also used for the cockpit).
- Two steps are drivers rather than workstreams. **Expenses** holds every expense line,
  whatever its workstream. **One-time team costs** holds the team lines' one-time costs
  (onboarding, equipment), taken out of their area's step, so hiring changes explain
  their own movement. Snapshots taken before these steps existed don't record them:
  compared with such a snapshot, its expense lines sit in their workstream and its
  one-time costs in their area, so those steps show the whole amount as new.
- The cockpit shows the bridge from the latest snapshot to the live (or preview) forecast.
