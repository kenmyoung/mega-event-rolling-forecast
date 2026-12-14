// Drizzle applies a migration only when its journal time is later than the
// last migration the database has applied, so a migration with an earlier time
// is silently skipped on databases that are already up to date. Keep the times
// strictly increasing.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('migration journal', () => {
  it('has strictly increasing times, so every new migration is applied to existing databases', () => {
    const journal = JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as { entries: { tag: string; when: number }[] };
    const out = journal.entries.filter((e, i) => i > 0 && e.when <= journal.entries[i - 1]!.when).map((e) => e.tag);
    expect(out).toEqual([]);
  });
});
