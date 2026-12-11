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

## Venue details and windows

Program setup creates a venue and names its **Venue Owner**. Everything else about
the venue is kept on its Venue plan page:

| Card | Holds | Who edits |
| --- | --- | --- |
| Venue details | Address (two lines, city, region, postal code, country), venue contact (name, phone, email), Install Manager, cluster | The venue's Venue Owner, or anyone with `venues.manage` |
| Windows | Labelled date windows (label, start, end) in the team's order | The same |

- The right to edit comes from being named Venue Owner on that venue, whatever the person's role
  (`canEditVenueDetails` in `packages/domain`). Everyone who can see the venue reads both cards.
- People with only venue roles see the venues where they are Venue Owner or Install Manager.
- Window labels are required, at most 60 characters and unique within the venue (ignoring case).
  End may not be before start. Windows may overlap or leave gaps.
- Windows stay editable after client sign-off; the plan flags windows changed since sign-off.
- API: `PUT /programs/:id/venues/:venueId/details` and `PUT /programs/:id/venues/:venueId/windows`
  (the whole list, in order; each carries `version`).

## Timeline

The timeline runs from the earliest window start to the latest window end, with one lane per
window in the team's order. Labor rows are placed on it by name: each row starts on the first
day of the window whose label matches its `phase` field and runs for its number of days; days
beyond the window's end are reported as overflow. Rows whose phase matches no window are listed
under the timeline. Quantities are stored as crew × days, not per day; day-level entry is a later step.
