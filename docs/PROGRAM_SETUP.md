# Program setup

A program is configured entirely through data (CLAUDE.md). Setting one up:

1. **New program** (system admin, from the program list or the menu): name, short code, client, currency, as-of date and phasing window. It can start blank or copy parts of another program's setup:
   - tiers and confidence bands, plus the venue-plan tiers;
   - lists (workstreams, categories, subcategories, units, labor phases);
   - assumptions (margins and other drivers) at their current Active values.

   Venues, team, rate cards, lines, commitments and risks are never copied. The creator becomes the program's Program Director.
2. **Program setup** screen, tab by tab. Each tab shows only to roles that can change it:
   - **Venues** (`venues.manage`): code, name, shared flag and the Venue Owner (anyone on the program team, or Nobody yet). The Venue Owner keeps the rest of the venue on its Venue plan page (see [VENUE_PLANS.md](VENUE_PLANS.md)). A venue that still has forecast lines can't be removed.
   - **Lists** (`reference.manage`): add and remove entries. A removal is a soft delete with an audit entry.
   - **Team** (`members.manage`): add people by name and work email, and give them one or more roles. People are matched by email when Microsoft sign-in arrives. Until then, the developer sign-in lists them in development.
   - **Tiers and phasing** (`program.manage`): the four ordered tier lists with low and high percentages, the tiers that venue plans move rows to, the phasing window, currency, and whether executive viewers see costs.
   - **Day types** (`rates.manage`): the days that price labor differently, in order of precedence (each covers days of the week and/or the holiday list), the program's holiday list (typed or pasted as date and name), and the uplift assumptions used where a client card or supplier quote has no price for a day type or for the overnight shift. Days no type covers use each rate's base price. Day prices themselves are kept on Rate cards, per item and per supplier quote, or loaded by the importer. Saving day types retires the per-row labor uplift. See [CALCULATIONS.md](CALCULATIONS.md#day-type-labor-rates).
3. **Program settings**: contingency budget, management reserve and drawdown approval limit.
4. **Imports**: rate cards, then POs, invoices and commitments as they arrive.

API: `POST /programs` (with optional `copyFrom: { programId, parts }`), `GET/POST /users`, the existing venue, reference and member routes, `PATCH /programs/:id`, and `GET/PUT /programs/:id/day-rates`.
