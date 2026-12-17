# Releases, updates and backups

## Updating without losing data

```
git pull
pnpm install
pnpm dev
```

`pnpm dev` brings the database up to date before it starts. When a release
adds database changes, it first writes a backup to
`backups/forecast-<time>-before-update.dump`. If that backup fails, nothing is
changed and the error says why (usually Docker is not running: `pnpm db:up`).

Never use `docker compose down -v` on a database that holds real work: `-v`
deletes it. Plain `pnpm db:down` keeps it.

Demo data is added only when the demo program is missing. It never touches
other programs.

## Backups

| Command | What it does |
|---|---|
| `pnpm backup` | Writes `backups/forecast-<time>.dump` |
| `pnpm backup "before rate card reload"` | The same, with a label in the file name |
| `pnpm restore` | Lists backups, newest first |
| `pnpm restore <file>` | Restores a backup. Stop `pnpm dev` first |

A restore first backs up the current state (`…-before-restore.dump`), then
replaces the database in one transaction: if anything fails, the database is
left as it was. After restoring an older backup, `pnpm dev` applies any
database updates made since.

The last 20 automatic backups (before updates and restores) are kept. Backups
you take yourself are never removed. `backups/` is not in git; copy files you
want to keep somewhere safe. Set `BACKUP_DIR` to keep them elsewhere.

Backups run `pg_dump` inside the Docker database container when it is up,
otherwise the PostgreSQL client tools on your PATH. Hosted environments use
the platform's backups instead, with `BACKUP_BEFORE_MIGRATE=off`.

## The integrity check

`pnpm db:check` counts what the database cannot check itself, and lists the
records: a live record that links to a removed one (records are only marked
removed, so a foreign key does not stop it), a link to a record of another
program, and rules that span records (a person who replaces someone on another
position, a position whose workstream has no team, an approved copy naming a
removed role, held rows on a line with no revision, a row placed on another
venue's window, a client invoice on an Expense line, an import or snapshot
outside its system lists). The expected answer is 0.

It never blocks anything. It runs after every database update (`pnpm dev`,
`pnpm db:migrate`) and every `pnpm restore`, and after every import commit,
where its result is the last entry of the import's load log. While it finds
anything, system admins see a notice on the programs page.

## The schema guard and the generated dictionary

Every database column is one of: a **link** (foreign key), a **value** (a
number, date or flag, or text and JSON listed as typed in
`apps/api/src/db/columns.ts`), a **system list** the database checks, or one of
a short named list of **exceptions** (audit trail, snapshot copies, import file
contents, codes kept from old data, approved copies). `test/schema-guard.test.ts`
fails on a column that is none of these, so a new column cannot copy a list
value or name a record by text without someone deciding that is right.

[docs/DATA_DICTIONARY.md](DATA_DICTIONARY.md) is generated from the database
definition by `pnpm db:dictionary`: every table and column, its kind, and what
it links to. The same test fails when the file is out of date. The data
dictionary document keeps what each field means.

## Rules for database changes

- A database change is always a new migration (`pnpm --filter @rolling-forecast/api db:generate`). A migration that has shipped is never edited or removed.
- Migrations keep data. Renaming or reshaping a column means add, copy, then drop in a later release, never drop and recreate.
- `test/upgrade.test.ts` enforces this: it loads every release's database from `test-data/upgrade/`, applies all later migrations, and checks that every row survives and the app still works. It also fails if a shipped migration's file changed.

## Making a release

1. In the release's pull request:
   - Set `version` in the root `package.json`.
   - Move the `Unreleased` notes in `CHANGELOG.md` under a heading with the new version and date.
   - Run `pnpm --filter @rolling-forecast/api db:upgrade-fixture` to add `test-data/upgrade/v<version>.json`, then commit it.
2. After it merges, tag the merge commit `v<version>` and publish a GitHub release whose notes are the changelog section.

To go back to a release: `git checkout v<version>`, then `pnpm install`, then
restore a backup taken on that release. An older release can't run on a
database that newer migrations have changed.
