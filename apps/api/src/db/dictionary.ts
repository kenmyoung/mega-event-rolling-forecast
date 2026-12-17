// Writes docs/DATA_DICTIONARY.md from the database definition: every table and
// column, its kind, and what it links to. pnpm db:dictionary rewrites it; a test
// fails when it is out of date. What each field means lives in the data
// dictionary document, whose "Relates to" column is refreshed from this file.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSchema } from './columns.js';

export const DICTIONARY_PATH = join(fileURLToPath(new URL('../../../../', import.meta.url)), 'docs', 'DATA_DICTIONARY.md');

const cell = (s: string) => s.replace(/\|/g, '\\|');

export function renderDictionary(): string {
  const { tables } = describeSchema();
  const out: string[] = [
    '# Data dictionary (generated)',
    '',
    'Generated from the database definition by `pnpm db:dictionary`. Do not edit it by hand: a test fails when it is out of date.',
    'What each field means is in the data dictionary document; this file says what each column is and what it links to.',
    '',
    'Kinds:',
    '',
    '- **key**: the record’s own id.',
    '- **link**: a foreign key to a record of the table named.',
    '- **list**: a system list or rule the database checks; the values are given where the check names them.',
    '- **value**: a number, date, flag or time, or text people type or the app works out.',
    '- **exception**: kept as it is on purpose, for the reason given.',
    '',
    'Records that can be removed are only marked (`deleted_at`); `pnpm db:check` finds live records that link to removed ones.',
    '',
    '## Tables',
    '',
    tables.map((t) => `[${t.name}](#${t.name})`).join(' · '),
    '',
  ];
  for (const t of tables) {
    out.push(`## ${t.name}`, '');
    out.push(`Key: ${t.primaryKey.join(', ') || 'none'}.${t.unique.length ? ` Unique: ${t.unique.join(', ')}.` : ''}${t.checks.length ? ` Checks: ${t.checks.join(', ')}.` : ''}`, '');
    out.push('| Column | Type | Required | Kind | Links to, values or reason |', '| --- | --- | --- | --- | --- |');
    for (const c of t.columns) out.push(`| ${c.name} | ${cell(c.type)} | ${c.required ? 'yes' : ''} | ${c.kind} | ${cell(c.detail)} |`);
    out.push('');
  }
  return out.join('\n');
}

if (process.argv[2] === 'write') {
  writeFileSync(DICTIONARY_PATH, renderDictionary());
  console.log(`Wrote ${DICTIONARY_PATH}`);
}
