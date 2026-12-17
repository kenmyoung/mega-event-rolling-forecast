// pnpm db:check: lists what the database cannot check itself (see integrity.ts).
// The expected answer is 0. It reads only, and never fails the command.

import { config } from '../config.js';
import { createDb } from './client.js';
import { describeReport, integrityCheck } from './integrity.js';

const { db, close } = createDb(config.databaseUrl);
try {
  for (const line of describeReport(await integrityCheck(db))) console.log(line);
} catch (e) {
  console.error(`Couldn't run the integrity check. ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
} finally {
  await close();
}
