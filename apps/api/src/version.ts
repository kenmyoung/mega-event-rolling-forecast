import { readFileSync } from 'node:fs';

/** The release number, from the root package.json (see docs/RELEASES.md). */
export const VERSION: string = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version;
