// Writes test-data/upgrade/v<version>.json: the demo program after some use
// (a snapshot, a settings change, an import), at the current migrations.
// Run at each release; commit the file. Fixtures are never edited afterwards.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup } from '../helpers.js';
import { dump, FIXTURES } from './fixture.js';

const version = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')).version as string;
const ctx = await setup();
const url = (p: string) => `/programs/${ctx.programId}${p}`;
const director = await ctx.as('director@example.com');
const finance = await ctx.as('finance@example.com');

await director('POST', url('/snapshots'), { label: 'Upgrade fixture' });
const program = (await director('GET', url(''))).json();
await director('PATCH', url(''), { version: program.version, drawdownApprovalThreshold: 10000 });
const csv = ['PO Number,Line,Amount', 'PO-UPG-1,L-001,1000'].join('\n');
const up = (await ctx.app.inject({ method: 'POST', url: url('/imports/records?kind=purchase_orders&fileName=upgrade.csv'), payload: csv, headers: { 'content-type': 'text/csv' }, cookies: { rf_session: await ctx.cookie('finance@example.com') } })).json();
const preview = (await finance('POST', url(`/imports/${up.id}/preview`), { sheet: 'CSV', headerRow: 1, columns: { poNumber: 'A', line: 'B', amount: 'C' } })).json();
await finance('POST', url(`/imports/${up.id}/commit`), { version: preview.version });

const fixture = await dump(ctx.client, version);
const file = join(FIXTURES, `v${version}.json`);
writeFileSync(file, `${JSON.stringify(fixture)}\n`);
console.log(`Wrote ${file}: ${fixture.migrations.length} migrations, ${Object.values(fixture.tables).reduce((n, r) => n + r.length, 0)} rows`);
await ctx.close();
