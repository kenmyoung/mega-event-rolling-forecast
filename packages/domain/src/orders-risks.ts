// Purchase order, invoice, risk and drawdown rules shared by the API and the web app. Pure: no I/O.

/** A purchase order's short description of what it buys. */
export const PO_DESCRIPTION_MAX = 120;
/** The most risks one paste can add. */
export const RISK_PASTE_MAX = 200;

/**
 * How a number a person types (a PO number, an invoice number, a client
 * invoice reference) is compared: ignoring capitals and spaces at the ends.
 */
export const numberKey = (v: string) => v.trim().toLowerCase();

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * The revenue a purchase order's cost pays for, as the form suggests it: the
 * order's amount divided by one minus the line's margin, and never more than
 * the line's revenue. It is a starting figure a person can overtype, not a
 * rule of the calculation.
 */
export function suggestedRevenueCovered(amount: number, margin: number, revenue: number): number {
  const cap = Math.max(0, revenue);
  if (!(amount > 0) || !Number.isFinite(margin)) return 0;
  if (margin >= 1) return cents(cap);
  return cents(Math.min(amount / (1 - margin), cap));
}

/** The code the app gives the nth risk of a program: R-001, R-002, … */
export const riskCode = (n: number) => `R-${String(n).padStart(3, '0')}`;
/** The number in a generated risk code, or 0 for a code that was typed before codes were given. */
export const riskCodeNumber = (code: string) => {
  const m = /^R-(\d+)$/i.exec(code.trim());
  return m ? Number(m[1]) : 0;
};

/** The number the app gives the nth contingency drawdown of a program: D-001, D-002, … */
export const drawdownNumber = (n: number) => `D-${String(n).padStart(3, '0')}`;
export const drawdownNumberOf = (number: string) => {
  const m = /^D-(\d+)$/i.exec(number.trim());
  return m ? Number(m[1]) : 0;
};

// ------------------------------------------------------------ pasted risks

export const RISK_PASTE_COLUMNS = ['Title', 'Probability', 'Minimum', 'Most likely', 'Maximum', 'Line code', 'Owner'] as const;
export const RISK_TITLE_MAX = 200;

export interface PastedRisk {
  line: number;
  title: string;
  /** 0 to 1. */
  probability: number;
  min: number;
  mostLikely: number;
  max: number;
  /** The line's code as the program spells it, or '' for a risk on no line. */
  lineCode: string;
  /** The owner's name as the team spells it, or '' for whoever pastes. */
  owner: string;
  problem: string | null;
}

/** What a pasted risk is checked against: the program's live line codes and the names of the people on its team. */
export interface RiskPasteContext {
  lines: readonly string[];
  people: readonly string[];
}

const key = (v: string) => v.trim().toLowerCase();

/** "1,250.50" and "1250.5" read as amounts; anything else, or a negative, does not. */
function amountOf(text: string): number | null {
  const s = text.replace(/[,\s]/g, '');
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n <= 1e12 ? n : null;
}

/** A probability is typed as a percentage from 0 to 100, with or without the sign. */
function probabilityOf(text: string): number | null {
  const s = text.replace(/\s/g, '').replace(/%$/, '');
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= 0 && n <= 100 ? n / 100 : null;
}

/**
 * What is wrong with one risk about to be added with several others, or null.
 * The line is named by its code and the owner by their name, both ignoring capitals.
 */
export function pastedRiskProblem(r: { title: string; probability: number; min: number; mostLikely: number; max: number; lineCode: string; owner: string }, have: RiskPasteContext): string | null {
  if (!r.title.trim()) return 'Give a title';
  if (r.title.trim().length > RISK_TITLE_MAX) return `The title is longer than ${RISK_TITLE_MAX} characters`;
  if (!(r.probability >= 0 && r.probability <= 1)) return 'The probability is a percentage from 0 to 100';
  if (!(r.min <= r.mostLikely && r.mostLikely <= r.max)) return 'Impacts must run minimum ≤ most likely ≤ maximum';
  if (r.lineCode && !have.lines.some((c) => key(c) === key(r.lineCode))) return `No forecast line has the code ${r.lineCode}`;
  if (r.owner) {
    const matches = have.people.filter((p) => key(p) === key(r.owner)).length;
    if (!matches) return `${r.owner} is not on the program's team`;
    if (matches > 1) return `More than one person on the team is called ${r.owner}. Leave the owner empty and pick it on the risk.`;
  }
  return null;
}

/**
 * Reads pasted rows, one risk per row, in the order of RISK_PASTE_COLUMNS.
 * Columns are tabs (as copied from a spreadsheet) or, when a row has no tab,
 * commas. The line code and the owner can be left off.
 */
export function parsePastedRisks(text: string, have: RiskPasteContext): PastedRisk[] {
  const lines = new Map(have.lines.map((c) => [key(c), c]));
  const people = new Map(have.people.map((p) => [key(p), p]));
  const out: PastedRisk[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = (raw.includes('\t') ? raw.split('\t') : raw.split(',')).map((c) => c.trim());
    const [title = '', probabilityText = '', minText = '', likelyText = '', maxText = '', lineText = '', ownerText = ''] = cells;
    const probability = probabilityOf(probabilityText);
    const [min, mostLikely, max] = [amountOf(minText), amountOf(likelyText), amountOf(maxText)];
    const row: PastedRisk = {
      line: i + 1,
      title,
      probability: probability ?? 0,
      min: min ?? 0,
      mostLikely: mostLikely ?? 0,
      max: max ?? 0,
      lineCode: lines.get(key(lineText)) ?? lineText,
      owner: people.get(key(ownerText)) ?? ownerText,
      problem: null,
    };
    const fail = (problem: string) => void out.push({ ...row, problem });
    if (cells.length > RISK_PASTE_COLUMNS.length) return fail(`There are ${cells.length} columns; a row has at most ${RISK_PASTE_COLUMNS.length}`);
    if (probability === null) return fail(probabilityText ? `"${probabilityText}" is not a probability: use a percentage from 0 to 100` : 'Give a probability');
    for (const [label, value, typed] of [['minimum', min, minText], ['most likely', mostLikely, likelyText], ['maximum', max, maxText]] as const) {
      if (value === null) return fail(typed ? `"${typed}" is not an amount for the ${label} impact` : `Give the ${label} impact`);
    }
    out.push({ ...row, problem: pastedRiskProblem(row, have) });
  });
  return out;
}
