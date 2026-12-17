// The schema guard: every column is a key, a link, a list the database checks,
// a value, or on the short exceptions list (src/db/columns.ts). A new text, JSON
// or id column that is none of these fails here, so it cannot copy a list value
// or name a record by text unnoticed. The generated data dictionary must match.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeSchema } from '../src/db/columns.js';
import { DICTIONARY_PATH, renderDictionary } from '../src/db/dictionary.js';

describe('schema guard', () => {
  it('places every column', () => {
    const { unplaced } = describeSchema();
    expect(unplaced, 'Make each a link, a list the database checks, or add it to VALUE_COLUMNS or EXCEPTIONS in src/db/columns.ts').toEqual([]);
  });

  it('lists no column that is gone or placed another way', () => {
    expect(describeSchema().stale).toEqual([]);
  });

  it('keeps the exceptions to the named groups', () => {
    const { tables } = describeSchema();
    const groups = new Set(tables.flatMap((t) => t.columns.filter((c) => c.kind === 'exception').map((c) => c.detail.split(':')[0])));
    expect([...groups].sort()).toEqual(['Approved copies', 'Audit trail', 'Codes kept from old data', 'Import file contents', 'Snapshot copies']);
  });

  it('finds the system lists the database checks', () => {
    const imports = describeSchema().tables.find((t) => t.name === 'imports')!;
    expect(imports.columns.find((c) => c.name === 'status')).toMatchObject({ kind: 'list', detail: 'uploaded, previewed, committed, discarded' });
    expect(imports.columns.find((c) => c.name === 'program_id')).toMatchObject({ kind: 'link', detail: 'programs' });
  });

  it('has an up-to-date docs/DATA_DICTIONARY.md (run pnpm db:dictionary)', () => {
    expect(readFileSync(DICTIONARY_PATH, 'utf8')).toBe(renderDictionary());
  });
});
