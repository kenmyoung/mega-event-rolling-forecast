# Venue plans

A venue plan is one venue's quantity rows, shown at client rates to every role.

## Workflow

| Status | Action | Effect on the venue's quantity rows |
| --- | --- | --- |
| Draft | Submit to client | Rows below the *submitted* tier move up to it |
| Submitted to client | Record client sign-off | Rows below the *signed-off* tier move up to it |
| Client signed off | Start a new plan version | Plan version +1, back to Draft; tiers are kept |

- Rows only ever move to a firmer tier; nothing is moved down.
- While a plan is signed off, rows at that venue cannot be added, changed or deleted (409).
- The tiers are program data: `programs.venue_plan_tiers` (`{ submitted, signedOff }`).
  When unset, the 2nd and 3rd entries of the program's quantity band list are used.
- Any role with `quantities.edit` can change the status; venue roles only for their own venues.
- Each step writes an audit event (`plan_submit`, `plan_sign_off`, `plan_reopen`).

## Timeline

Labor rows are placed on a day-by-day timeline built from the venue's phase dates.
Each row starts on the first day of the phase named in its `phase` field and runs for
its number of days; days beyond the phase end are reported as overflow. Rows whose
phase has no dates are listed under the timeline. Quantities are stored as crew × days,
not per day; day-level entry is a later step.
