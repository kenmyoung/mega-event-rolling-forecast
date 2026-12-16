// Venue rules shared by the API and the web app. Pure: no I/O.

/** How a name or code is compared: capitals and spaces at the ends do not count. */
export const venueKey = (v: string) => v.trim().toLowerCase();

/** The most venues one paste can add. */
export const VENUE_PASTE_MAX = 500;

export interface PastedVenue {
  line: number;
  code: string;
  name: string;
  /** The cluster as the Clusters list spells it, or '' for none. */
  cluster: string;
  problem: string | null;
}

/**
 * Reads pasted rows, one venue per line: code, name and, if wanted, cluster.
 * Columns are tabs (as copied from a spreadsheet) or commas. With commas the
 * first cell is the code and, when there are three or more, the last is the
 * cluster, so a name may hold commas when a cluster follows it.
 * Each row is checked against what the program has: a code or name already
 * taken (ignoring capitals), and a cluster that is not in the Clusters list.
 */
export function parsePastedVenues(text: string, have: { codes: readonly string[]; names: readonly string[]; clusters: readonly string[] }): PastedVenue[] {
  const codes = new Set(have.codes.map(venueKey));
  const names = new Set(have.names.map(venueKey));
  const clusters = new Map(have.clusters.map((c) => [venueKey(c), c]));
  const out: PastedVenue[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const tabs = raw.includes('\t');
    const cells = (tabs ? raw.split('\t') : raw.split(',')).map((c) => c.trim());
    const code = cells[0] ?? '';
    const cluster = cells.length >= 3 ? cells.at(-1)! : '';
    const name = (cells.length >= 3 ? cells.slice(1, -1) : cells.slice(1)).join(tabs ? ' ' : ', ').trim();
    const row = (problem: string | null): PastedVenue => ({ line: i + 1, code, name, cluster: clusters.get(venueKey(cluster)) ?? cluster, problem });
    if (!code || !name) return void out.push(row('Give a code and a name'));
    if (code.length > 32) return void out.push(row('The code is longer than 32 characters'));
    if (name.length > 200) return void out.push(row('The name is longer than 200 characters'));
    if (codes.has(venueKey(code))) return void out.push(row(`The code ${code} is already taken`));
    if (names.has(venueKey(name))) return void out.push(row(`The name ${name} is already taken`));
    if (cluster && !clusters.has(venueKey(cluster))) return void out.push(row(`"${cluster}" is not in the Clusters list`));
    codes.add(venueKey(code));
    names.add(venueKey(name));
    out.push(row(null));
  });
  return out;
}
