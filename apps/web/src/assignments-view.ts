// Words and rules for supplier assignments: who does the work, for the whole
// program, one venue or one line.

import { assignmentSuppliersProblem } from '@rolling-forecast/domain';
import type { CostedVia, SupplierAssignment } from './api';

/** Where the screen is: the whole program, one venue, or one line at a venue. */
export type AssignmentScope = { kind: 'program' } | { kind: 'venue'; venueId: string; venueName: string } | { kind: 'line'; lineId: string; lineCode: string; venueId: string; venueName: string };

const joined = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? ''));
const percent = (share: number) => `${Math.round(share * 1000) / 10}%`;

/** What an assignment covers: "Everything", "All Print", "PRN-001 · Fence scrim". */
export function coverText(a: Pick<SupplierAssignment, 'item' | 'discipline'>): string {
  if (a.item) return a.item.description && a.item.description !== a.item.code ? `${a.item.code} · ${a.item.description}` : a.item.code;
  if (a.discipline) return `All ${a.discipline.name}`;
  return 'Everything';
}

/** Where an assignment applies: "Whole program", "North Arena", "Line L-001". */
export function placeText(a: Pick<SupplierAssignment, 'venue' | 'line'>): string {
  if (a.line) return `Line ${a.line.code}`;
  if (a.venue) return a.venue.name;
  return 'Whole program';
}

/** Who gets the work: "Crewline", or "Northwind Print 60%, Harbour Graphics 40%" with the largest share first. */
export function suppliersText(a: Pick<SupplierAssignment, 'suppliers'>): string {
  if (a.suppliers.length === 1) return a.suppliers[0]!.supplier;
  return [...a.suppliers].sort((x, y) => y.share - x.share || x.supplier.localeCompare(y.supplier)).map((s) => `${s.supplier} ${percent(s.share)}`).join(', ');
}

/** The assignments made at this place itself: the ones the screen edits. */
export function ownAssignments(all: SupplierAssignment[], scope: AssignmentScope): SupplierAssignment[] {
  const own = scope.kind === 'line' ? all.filter((a) => a.line?.id === scope.lineId) : scope.kind === 'venue' ? all.filter((a) => a.venue?.id === scope.venueId) : all.filter((a) => a.place === 'program');
  // The widest first: everything, then disciplines, then items by code.
  const rank = { everything: 0, discipline: 1, item: 2 } as const;
  return own.sort((x, y) => rank[x.cover] - rank[y.cover] || coverText(x).localeCompare(coverText(y)));
}

/**
 * The assignments made somewhere else that matter here, closest first. On a
 * line: its venue's, then the program's, which apply where the line has none
 * of its own. On a venue: the program's, which apply where the venue has none,
 * and its lines', which win on those lines. For the whole program: every
 * venue's and line's, which win there.
 */
export function otherAssignments(all: SupplierAssignment[], scope: AssignmentScope): SupplierAssignment[] {
  const byWhat = (x: SupplierAssignment, y: SupplierAssignment) => placeText(x).localeCompare(placeText(y)) || coverText(x).localeCompare(coverText(y));
  const program = all.filter((a) => a.place === 'program').sort(byWhat);
  if (scope.kind === 'line') return [...all.filter((a) => a.venue?.id === scope.venueId).sort(byWhat), ...program];
  if (scope.kind === 'venue') return [...program, ...all.filter((a) => a.line?.venueId === scope.venueId).sort(byWhat)];
  return [...all.filter((a) => a.place === 'venue').sort(byWhat), ...all.filter((a) => a.place === 'line').sort(byWhat)];
}

/** How a row's or an item's supplier was decided, as a sentence that follows "Costed from X". */
export function viaText(via: CostedVia | undefined): string {
  switch (via) {
    case 'line':
      return 'assigned on this line';
    case 'venue':
      return 'assigned for the venue';
    case 'program':
      return 'assigned for the whole program';
    case 'quote':
      return 'the only supplier with a quote';
    case 'dearest':
      return 'the dearest quote, until a supplier is assigned';
    case 'several':
      return 'decided item by item in the mix';
    default:
      return '';
  }
}

/** One line on who a row or an item is costed from: "Costed from Crewline, assigned for the venue". Empty when no supplier is behind the cost. */
export function costedFromText(suppliers: string[] | undefined, via: CostedVia | undefined): string {
  if (!suppliers?.length) return '';
  const how = viaText(via);
  return `Costed from ${joined(suppliers)}${how ? `: ${how}` : ''}`;
}

export interface SupplierPick {
  supplierId: string;
  /** Percent as typed, "60". With one supplier it is not asked for and counts as 100. */
  percent: string;
}

/** The suppliers as the API takes them: shares as fractions, a single supplier with the whole. */
export function sharesFromPicks(picks: SupplierPick[]): { supplierId: string; share: number }[] {
  const chosen = picks.filter((p) => p.supplierId);
  if (chosen.length === 1) return [{ supplierId: chosen[0]!.supplierId, share: 1 }];
  return chosen.map((p) => ({ supplierId: p.supplierId, share: Number(p.percent.trim() || 'NaN') / 100 }));
}

/** What stops the suppliers being saved, in words, or null. */
export function picksProblem(picks: SupplierPick[]): string | null {
  const shares = sharesFromPicks(picks);
  if (shares.some((s) => !Number.isFinite(s.share))) return 'Give each supplier a share, as a percentage.';
  return assignmentSuppliersProblem(shares);
}

/** The picks a form starts from when it edits an assignment. */
export const picksFrom = (a: Pick<SupplierAssignment, 'suppliers'>): SupplierPick[] =>
  [...a.suppliers].sort((x, y) => y.share - x.share || x.supplier.localeCompare(y.supplier)).map((s) => ({ supplierId: s.supplierId, percent: String(Math.round(s.share * 100000) / 1000) }));
