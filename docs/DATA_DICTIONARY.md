# Data dictionary (generated)

Generated from the database definition by `pnpm db:dictionary`. Do not edit it by hand: a test fails when it is out of date.
What each field means is in the data dictionary document; this file says what each column is and what it links to.

Kinds:

- **key**: the record’s own id.
- **link**: a foreign key to a record of the table named.
- **list**: a system list or rule the database checks; the values are given where the check names them.
- **value**: a number, date, flag or time, or text people type or the app works out.
- **exception**: kept as it is on purpose, for the reason given.

Records that can be removed are only marked (`deleted_at`); `pnpm db:check` finds live records that link to removed ones.

## Tables

[assumption_defs](#assumption_defs) · [assumptions](#assumptions) · [audit_events](#audit_events) · [catalog_items](#catalog_items) · [client_commitments](#client_commitments) · [client_rates](#client_rates) · [contingency_drawdowns](#contingency_drawdowns) · [day_types](#day_types) · [expense_rows](#expense_rows) · [forecast_lines](#forecast_lines) · [holidays](#holidays) · [imports](#imports) · [mix_components](#mix_components) · [mix_profiles](#mix_profiles) · [program_members](#program_members) · [programs](#programs) · [purchase_orders](#purchase_orders) · [quantity_rows](#quantity_rows) · [rate_changes](#rate_changes) · [rate_day_prices](#rate_day_prices) · [recipes](#recipes) · [reference_items](#reference_items) · [risks](#risks) · [role_rights](#role_rights) · [roles](#roles) · [shifts](#shifts) · [snapshots](#snapshots) · [supplier_assignment_shares](#supplier_assignment_shares) · [supplier_assignments](#supplier_assignments) · [supplier_invoices](#supplier_invoices) · [supplier_rates](#supplier_rates) · [suppliers](#suppliers) · [team_actuals](#team_actuals) · [team_one_time_entries](#team_one_time_entries) · [team_one_time_rule_positions](#team_one_time_rule_positions) · [team_one_time_rules](#team_one_time_rules) · [team_people](#team_people) · [team_positions](#team_positions) · [team_workstreams](#team_workstreams) · [tier_bands](#tier_bands) · [users](#users) · [venue_windows](#venue_windows) · [venues](#venues)

## assumption_defs

Key: id. Unique: assumption_defs_key. Checks: assumption_defs_per_fits, assumption_defs_purpose_listed, assumption_defs_value_type_fits, assumption_defs_value_type_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| key | text | yes | value |  |
| description | text | yes | value |  |
| purpose | text | yes | list | Revenue estimate, Margin, Labor uplift, Team cost rate, Unit cost, Other |
| value_type | text | yes | list | Percentage, Money, Number |
| per_unit_id | uuid |  | link | reference_items |
| owner_id | uuid |  | link | users |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## assumptions

Key: id. Unique: assumptions_one_active, assumptions_one_proposed, assumptions_version. Checks: assumptions_status_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| def_id | uuid | yes | link | assumption_defs |
| key | text | yes | link | assumption_defs |
| version_no | integer | yes | value |  |
| status | text | yes | list | Active, Proposed, Superseded, Retired |
| value | numeric | yes | value |  |
| note | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## audit_events

Key: id.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | bigserial | yes | key |  |
| program_id | uuid |  | link | programs |
| actor_id | uuid |  | link | users |
| at | timestamp with time zone | yes | value |  |
| entity | text | yes | exception | Audit trail: Names what changed; the trail outlives the records it names. |
| entity_id | text | yes | exception | Audit trail: The changed record’s id, of any table, so it is not a link. |
| action | text | yes | exception | Audit trail: What was done, as the app recorded it. |
| before | jsonb |  | exception | Audit trail: The record’s fields before the change. |
| after | jsonb |  | exception | Audit trail: The record’s fields after the change. |

## catalog_items

Key: id. Unique: catalog_code_live. Checks: catalog_items_not_own_parent, catalog_items_pricing_listed, catalog_items_side_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| code | text | yes | value |  |
| discipline_id | uuid |  | link | reference_items |
| description | text | yes | value |  |
| unit_id | uuid |  | link | reference_items |
| side | text | yes | list | Sell, Cost, Both |
| pricing | text | yes | list | Labor, Rental, Unit |
| min_hire_days | integer | yes | value |  |
| estimated_margin_id | uuid |  | link | assumption_defs |
| variant | text | yes | value |  |
| parent_id | uuid |  | link | catalog_items |
| retired_at | timestamp with time zone |  | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## client_commitments

Key: id. Unique: client_commitments_ref_live. Checks: client_commitments_invoice_only, client_commitments_one_target.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| reference | text | yes | value |  |
| line_id | uuid |  | link | forecast_lines |
| team_id | uuid |  | link | team_workstreams |
| type | text | yes | list | Invoice |
| amount | numeric | yes | value |  |
| date | date |  | value |  |
| note | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## client_rates

Key: id. Unique: client_rates_one_active, client_rates_one_proposed, client_rates_version. Checks: client_rates_agreement_listed, client_rates_lifecycle_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| item_id | uuid | yes | link | catalog_items |
| version_no | integer | yes | value |  |
| lifecycle | text | yes | list | Active, Proposed, Superseded |
| agreement | text | yes | list | Draft, Submitted, Agreed |
| rate | numeric | yes | value |  |
| rental | jsonb | yes | value |  |
| change_id | uuid |  | link | rate_changes |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## contingency_drawdowns

Key: id. Unique: drawdowns_number. Checks: drawdowns_status_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| number | text | yes | value |  |
| risk_id | uuid | yes | link | risks |
| line_id | uuid | yes | link | forecast_lines |
| amount | numeric(18, 2) | yes | value |  |
| date | date | yes | value |  |
| note | text | yes | value |  |
| status | text | yes | list | Pending, Approved, Rejected |
| decided_by | uuid |  | link | users |
| decided_at | timestamp with time zone |  | value |  |
| decision_note | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## day_types

Key: id. Unique: day_types_name_live. Checks: day_types_cover.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| name | text | yes | value |  |
| weekdays | jsonb | yes | value |  |
| holidays | boolean | yes | value |  |
| client_uplift_id | uuid |  | link | assumption_defs |
| supplier_uplift_id | uuid |  | link | assumption_defs |
| retired_at | timestamp with time zone |  | value |  |
| sort_order | integer | yes | value |  |
| legacy_code | text |  | exception | Codes kept from old data: The code a day type had before it was a record, so saved import layouts still find it. |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## expense_rows

Key: id. Checks: expense_rows_basis_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| line_id | uuid | yes | link | forecast_lines |
| description | text | yes | value |  |
| quantity | numeric | yes | value |  |
| unit_id | uuid |  | link | reference_items |
| unit_cost | numeric(18, 2) | yes | value |  |
| unit_cost_assumption_id | uuid |  | link | assumption_defs |
| basis | text | yes | list | Estimated, Quoted, Signed |
| month | text |  | value |  |
| note | text | yes | value |  |
| sort_order | integer | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## forecast_lines

Key: id. Unique: forecast_lines_code_live. Checks: forecast_lines_amount_fixed, forecast_lines_approved_amount_revision, forecast_lines_category_fits, forecast_lines_expense_no_tier, forecast_lines_model_listed, forecast_lines_revision_listed, forecast_lines_tier_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| code | text | yes | value |  |
| description | text | yes | value |  |
| venue_id | uuid | yes | link | venues |
| workstream_id | uuid | yes | link | reference_items |
| revenue_category_id | uuid |  | link | reference_items |
| expense_category_id | uuid |  | link | reference_items |
| owner_id | uuid |  | link | users |
| start_month | text |  | value |  |
| end_month | text |  | value |  |
| model | text | yes | list | Fixed, Rate card, Expense |
| revenue_assumption_id | uuid |  | link | assumption_defs |
| margin_assumption_id | uuid |  | link | assumption_defs |
| tier | text | yes | list | Allowance, Estimate, Submitted, Approved |
| revision | text |  | list | draft, submitted |
| tier_at | timestamp with time zone |  | value |  |
| tier_by | uuid |  | link | users |
| amount | numeric |  | value |  |
| approved_amount | numeric |  | value |  |
| note | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## holidays

Key: id. Unique: holidays_date_live.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| date | date | yes | value |  |
| name | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## imports

Key: id. Checks: imports_kind_listed, imports_status_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| kind | text | yes | list | rate_card, purchase_orders, supplier_invoices, client_commitments, expense_rows, one_time_costs |
| file_name | text | yes | value |  |
| sha256 | text | yes | value |  |
| status | text | yes | list | uploaded, previewed, committed, discarded |
| sheets | jsonb | yes | exception | Import file contents: The uploaded file’s cells, as read. |
| mapping | jsonb |  | exception | Import file contents: The column layout used to read the file; its names are matched at preview. |
| plan | jsonb |  | exception | Import file contents: The previewed changes and the load log. |
| change_id | uuid |  | link | rate_changes |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |

## mix_components

Key: id. Unique: mix_components_pair.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| mix_id | uuid | yes | link | mix_profiles |
| item_id | uuid | yes | link | catalog_items |
| share | numeric | yes | value |  |

## mix_profiles

Key: id. Unique: mix_code_live.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| code | text | yes | value |  |
| description | text | yes | value |  |
| unit_id | uuid |  | link | reference_items |
| retired_at | timestamp with time zone |  | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## program_members

Key: program_id, user_id, role_id.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| program_id | uuid | yes | link | programs |
| user_id | uuid | yes | link | users |
| role_id | uuid | yes | link | roles |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |

## programs

Key: id. Unique: programs_code_live. Checks: programs_stage_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| code | text | yes | value |  |
| name | text | yes | value |  |
| client | text | yes | value |  |
| stage | text | yes | list | Pursuit, Awarded, Contracted |
| currency | text | yes | value |  |
| as_of_date | date | yes | value |  |
| phasing_start | date | yes | value |  |
| phasing_months | integer | yes | value |  |
| contingency_budget | numeric(18, 2) | yes | value |  |
| management_reserve_pct | numeric(9, 6) | yes | value |  |
| drawdown_approval_threshold | numeric(18, 2) | yes | value |  |
| team_days_per_week | numeric(6, 3) | yes | value |  |
| team_working_days_per_year | numeric(6, 2) | yes | value |  |
| team_time_to_fill_weeks | numeric(6, 2) | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## purchase_orders

Key: id. Unique: purchase_orders_number_live. Checks: purchase_orders_status_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| po_number | text | yes | value |  |
| supplier_id | uuid |  | link | suppliers |
| description | text | yes | value |  |
| line_id | uuid | yes | link | forecast_lines |
| status | text | yes | list | Open, Closed, Cancelled |
| amount | numeric | yes | value |  |
| sell_value_covered | numeric | yes | value |  |
| issued_on | date |  | value |  |
| note | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## quantity_rows

Key: id. Checks: quantity_rows_labor_window, quantity_rows_one_target, quantity_rows_window_phase.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| line_id | uuid | yes | link | forecast_lines |
| item_id | uuid |  | link | catalog_items |
| mix_id | uuid |  | link | mix_profiles |
| legacy_code | text |  | exception | Codes kept from old data: A code typed before rows linked to the catalog that names no item. |
| held | boolean | yes | value |  |
| held_from | uuid |  | link | quantity_rows |
| quantity | numeric |  | value |  |
| count | numeric |  | value |  |
| days | numeric |  | value |  |
| phase_id | uuid |  | link | reference_items |
| window_id | uuid |  | link | venue_windows |
| daily | jsonb |  | value |  |
| billable | boolean | yes | value |  |
| uplift | numeric | yes | value |  |
| shift_id | uuid |  | link | shifts |
| note | text | yes | value |  |
| sort_order | integer | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## rate_changes

Key: id.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| kind | text | yes | exception | Audit trail: What a recorded rate change was, as the app recorded it. |
| note | text | yes | value |  |
| item_count | integer | yes | value |  |
| detail | jsonb | yes | exception | Audit trail: What a recorded rate change held. |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |

## rate_day_prices

Key: id. Unique: rate_day_prices_once. Checks: rate_day_prices_one_key, rate_day_prices_one_rate.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| client_rate_id | uuid |  | link | client_rates |
| supplier_rate_id | uuid |  | link | supplier_rates |
| day_type_id | uuid |  | link | day_types |
| shift_id | uuid |  | link | shifts |
| price | numeric | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |

## recipes

Key: id. Unique: recipes_pair_live.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| client_item_id | uuid | yes | link | catalog_items |
| component_item_id | uuid | yes | link | catalog_items |
| factor | numeric | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## reference_items

Key: id. Unique: reference_live. Checks: reference_items_list_known.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| list | text | yes | list | workstream, revenue_category, expense_category, unit, phase, discipline, cluster, subcategory |
| value | text | yes | value |  |
| sort_order | integer | yes | value |  |
| retired_at | timestamp with time zone |  | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## risks

Key: id. Unique: risks_code_live. Checks: risks_status_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| code | text | yes | value |  |
| title | text | yes | value |  |
| status | text | yes | list | Open, Occurred, Closed |
| probability | numeric(9, 6) | yes | value |  |
| min_impact | numeric(18, 2) | yes | value |  |
| likely_impact | numeric(18, 2) | yes | value |  |
| max_impact | numeric(18, 2) | yes | value |  |
| owner_id | uuid |  | link | users |
| line_id | uuid |  | link | forecast_lines |
| trigger | text | yes | value |  |
| response | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## role_rights

Key: role_id, right_key. Checks: role_rights_right_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| role_id | uuid | yes | link | roles |
| right_key | text | yes | list | program.read, forecast.view, costs.view, program.manage, roles.manage, members.manage, venues.manage, reference.manage, catalog.manage, client_rates.manage, assumptions.propose, assumptions.adopt, lines.manage, quantities.edit, plan.submit, plan.approve, commitments.manage, snapshots.take, risks.manage, contingency.draw, contingency.approve, team.manage, pay.view, team.staff, team.people.view |

## roles

Key: id. Unique: roles_name_live. Checks: roles_venue_access_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| name | text | yes | value |  |
| venue_access | text | yes | list | all, assigned |
| sort_order | integer | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## shifts

Key: id. Unique: shifts_name_live, shifts_one_standard. Checks: shifts_standard_plain.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| name | text | yes | value |  |
| standard | boolean | yes | value |  |
| client_uplift_id | uuid |  | link | assumption_defs |
| supplier_uplift_id | uuid |  | link | assumption_defs |
| retired_at | timestamp with time zone |  | value |  |
| sort_order | integer | yes | value |  |
| legacy_code | text |  | exception | Codes kept from old data: The code a shift had before it was a record, so saved import layouts still find it. |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## snapshots

Key: id. Unique: snapshots_month_end. Checks: snapshots_kind_listed, snapshots_period_month.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| label | text | yes | value |  |
| kind | text | yes | list | manual, month_end |
| period | text |  | value |  |
| taken_at | timestamp with time zone | yes | value |  |
| taken_by | uuid |  | link | users |
| revenue_eac | numeric(18, 2) | yes | value |  |
| cost_eac | numeric(18, 2) | yes | value |  |
| gross_profit | numeric(18, 2) | yes | value |  |
| input | jsonb | yes | exception | Snapshot copies: The forecast’s input as it was, frozen with its names. |
| result | jsonb | yes | exception | Snapshot copies: The forecast’s result as it was, frozen with its names. |
| links | jsonb |  | exception | Snapshot copies: Each line’s workstream and venue ids when the snapshot was taken, for comparing by link. |

## supplier_assignment_shares

Key: assignment_id, supplier_id. Checks: supplier_assignment_shares_positive.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| assignment_id | uuid | yes | link | supplier_assignments |
| supplier_id | uuid | yes | link | suppliers |
| share | numeric | yes | value |  |

## supplier_assignments

Key: id. Unique: supplier_assignments_one_live. Checks: supplier_assignments_one_cover, supplier_assignments_one_place.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| venue_id | uuid |  | link | venues |
| line_id | uuid |  | link | forecast_lines |
| item_id | uuid |  | link | catalog_items |
| discipline_id | uuid |  | link | reference_items |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## supplier_invoices

Key: id. Unique: supplier_invoices_number_live.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| purchase_order_id | uuid | yes | link | purchase_orders |
| invoice_number | text | yes | value |  |
| amount | numeric | yes | value |  |
| invoiced_on | date |  | value |  |
| note | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## supplier_rates

Key: id. Unique: supplier_rates_one_live. Checks: supplier_rates_status_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| supplier_id | uuid | yes | link | suppliers |
| item_id | uuid | yes | link | catalog_items |
| status | text | yes | list | Quoted, Signed, Expired |
| rate | numeric | yes | value |  |
| rental | jsonb | yes | value |  |
| reference | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## suppliers

Key: id. Unique: suppliers_name_live.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| name | text | yes | value |  |
| description | text | yes | value |  |
| address | text | yes | value |  |
| retired_at | timestamp with time zone |  | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## team_actuals

Key: id. Unique: team_actuals_month_live, team_actuals_person_month_live.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| position_id | uuid | yes | link | team_positions |
| person_id | uuid |  | link | team_people |
| month | text | yes | value |  |
| days | numeric(12, 3) | yes | value |  |
| cost | numeric(18, 2) | yes | value |  |
| source | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## team_one_time_entries

Key: id. Unique: team_one_time_entries_live.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| person_id | uuid | yes | link | team_people |
| rule_id | uuid | yes | link | team_one_time_rules |
| amount | numeric(18, 2) |  | value |  |
| actual | numeric(18, 2) |  | value |  |
| actual_month | text |  | value |  |
| note | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## team_one_time_rule_positions

Key: rule_id, position_id.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| rule_id | uuid | yes | link | team_one_time_rules |
| position_id | uuid | yes | link | team_positions |

## team_one_time_rules

Key: id. Unique: team_one_time_rules_name_key_live. Checks: team_one_time_rules_applies_listed, team_one_time_rules_basis_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| name | text | yes | value |  |
| basis | text | yes | list | Salary %, Per person |
| assumption_id | uuid |  | link | assumption_defs |
| offset_months | integer | yes | value |  |
| spread_months | integer | yes | value |  |
| applies_to | text | yes | list | Employees, Contractors, All, Positions |
| every_new_person | boolean | yes | value |  |
| note | text | yes | value |  |
| sort_order | integer | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## team_people

Key: id. Unique: team_people_moved_from_live, team_people_name_start_live, team_people_replaces_live. Checks: team_people_end_reason_listed, team_people_status_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| position_id | uuid | yes | link | team_positions |
| name | text | yes | value |  |
| status | text | yes | list | Offer, Confirmed |
| start_date | text | yes | value |  |
| end_date | text |  | value |  |
| annual_salary | numeric(18, 2) | yes | value |  |
| day_cost | numeric(18, 2) | yes | value |  |
| benefits | numeric(9, 6) |  | value |  |
| end_reason | text | yes | list | Resigned, Terminated, Moved, End of role,  |
| keep_bonus | boolean |  | value |  |
| replaces_id | uuid |  | link | team_people |
| moved_from_id | uuid |  | link | team_people |
| fte | numeric(5, 4) | yes | value |  |
| moved_in | boolean | yes | value |  |
| note | text | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## team_positions

Key: id. Unique: team_positions_code_key_live. Checks: team_positions_employment_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| code | text | yes | value |  |
| workstream_id | uuid | yes | link | reference_items |
| title | text | yes | value |  |
| employment | text | yes | list | Employee, Contractor |
| role_item_id | uuid |  | link | catalog_items |
| legacy_role_code | text |  | exception | Codes kept from old data: A charge-out role typed before it was a link that names no item. |
| annual_salary | numeric(18, 2) | yes | value |  |
| day_cost | numeric(18, 2) | yes | value |  |
| benefits_assumption_id | uuid |  | link | assumption_defs |
| bonus_assumption_id | uuid |  | link | assumption_defs |
| bonus_month | text |  | value |  |
| charged_share | numeric(9, 6) | yes | value |  |
| uncharged_windows | jsonb | yes | value |  |
| weeks | jsonb | yes | value |  |
| approved | jsonb |  | exception | Approved copies: What the client approved, kept while a revision is open. pnpm db:check checks the role it names. |
| open_seats_from | text |  | value |  |
| note | text | yes | value |  |
| sort_order | integer | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## team_workstreams

Key: id. Unique: team_workstreams_one_live. Checks: team_workstreams_revision_listed, team_workstreams_tier_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| workstream_id | uuid | yes | link | reference_items |
| tier | text | yes | list | Allowance, Estimate, Submitted, Approved |
| revision | text |  | list | draft, submitted |
| tier_at | timestamp with time zone |  | value |  |
| tier_by | uuid |  | link | users |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## tier_bands

Key: program_id, list, tier. Checks: tier_bands_low_not_above_high, tier_bands_tier_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| program_id | uuid | yes | link | programs |
| list | text | yes | list | quantity, clientRate, supplierRate, costCommitment |
| tier | text | yes | list | Allowance, Estimate, Submitted, Approved, Actual, Draft, Agreed, Estimated, Quoted, Signed, Margin assumption, PO issued, Invoiced |
| low | numeric(9, 6) | yes | value |  |
| high | numeric(9, 6) | yes | value |  |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |

## users

Key: id.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| email | text | yes | value |  |
| display_name | text | yes | value |  |
| is_system_admin | boolean | yes | value |  |
| external_id | text |  | value |  |
| created_at | timestamp with time zone | yes | value |  |

## venue_windows

Key: id. Unique: venue_windows_label_live. Checks: venue_windows_dates.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| venue_id | uuid | yes | link | venues |
| label | text | yes | value |  |
| phase_id | uuid |  | link | reference_items |
| starts_on | date | yes | value |  |
| ends_on | date | yes | value |  |
| sort_order | integer | yes | value |  |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |

## venues

Key: id. Unique: venues_code_live, venues_name_live, venues_one_program_wide. Checks: venues_plan_status_listed.

| Column | Type | Required | Kind | Links to, values or reason |
| --- | --- | --- | --- | --- |
| id | uuid | yes | key |  |
| program_id | uuid | yes | link | programs |
| code | text | yes | value |  |
| name | text | yes | value |  |
| cluster_id | uuid |  | link | reference_items |
| owner_id | uuid |  | link | users |
| install_manager_id | uuid |  | link | users |
| address_line1 | text | yes | value |  |
| address_line2 | text | yes | value |  |
| city | text | yes | value |  |
| region | text | yes | value |  |
| postal_code | text | yes | value |  |
| country | text | yes | value |  |
| contact_name | text | yes | value |  |
| contact_phone | text | yes | value |  |
| contact_email | text | yes | value |  |
| windows_updated_at | timestamp with time zone |  | value |  |
| is_shared | boolean | yes | value |  |
| retired_at | timestamp with time zone |  | value |  |
| plan_status | text | yes | list | draft, submitted, signed_off |
| plan_version | integer | yes | value |  |
| plan_status_at | timestamp with time zone |  | value |  |
| plan_status_by | uuid |  | link | users |
| created_at | timestamp with time zone | yes | value |  |
| created_by | uuid |  | link | users |
| updated_at | timestamp with time zone | yes | value |  |
| updated_by | uuid |  | link | users |
| version | integer | yes | value |  |
| deleted_at | timestamp with time zone |  | value |  |
| deleted_by | uuid |  | link | users |
| delete_reason | text |  | value |  |
