// Rules for the Roles & Rights screen, kept apart from the page so they can be tested.

import { ADMIN_RIGHTS, RIGHTS, type VenueAccess } from '@rolling-forecast/domain';
import type { RoleRow } from './api';

/** A role as it is being edited on the screen. */
export interface RoleDraft {
  id: string;
  name: string;
  venueAccess: VenueAccess;
  rights: string[];
}

export const toDraft = (r: RoleRow): RoleDraft => ({ id: r.id, name: r.name, venueAccess: r.venueAccess, rights: [...r.rights] });

/** Ticks or clears one right, keeping rights in the system list's order. */
export function withRight(draft: RoleDraft, right: string, on: boolean): RoleDraft {
  const held = new Set(draft.rights);
  if (on) held.add(right);
  else held.delete(right);
  return { ...draft, rights: RIGHTS.filter((r) => held.has(r)) };
}

/** What a draft changes on its saved role, or null when nothing differs. */
export function roleChange(saved: RoleRow, draft: RoleDraft): { name?: string; venueAccess?: VenueAccess; rights?: string[] } | null {
  const out: { name?: string; venueAccess?: VenueAccess; rights?: string[] } = {};
  if (draft.name.trim() !== saved.name) out.name = draft.name.trim();
  if (draft.venueAccess !== saved.venueAccess) out.venueAccess = draft.venueAccess;
  if (draft.rights.length !== saved.rights.length || draft.rights.some((r) => !saved.rights.includes(r))) out.rights = draft.rights;
  return Object.keys(out).length ? out : null;
}

/** The first thing wrong with the names as typed, or null. */
export function nameProblem(drafts: readonly RoleDraft[]): string | null {
  const seen = new Set<string>();
  for (const d of drafts) {
    const name = d.name.trim();
    if (!name) return 'Every role needs a name';
    if (name.length > 80) return `${name.slice(0, 20)}…: a role name can be up to 80 characters`;
    if (seen.has(name.toLowerCase())) return `Two roles are called ${name}`;
    seen.add(name.toLowerCase());
  }
  return null;
}

/**
 * Lock-out check as the screen can see it: with these drafts, would any role
 * that people hold still let someone manage both roles and members? The server
 * makes the real check, person by person; this catches the plain case early.
 */
export function leavesNobodyInCharge(saved: readonly RoleRow[], drafts: readonly RoleDraft[]): boolean {
  const held = drafts.filter((d) => (saved.find((s) => s.id === d.id)?.members ?? 0) > 0);
  return !ADMIN_RIGHTS.every((right) => held.some((d) => d.rights.includes(right)));
}

/** A name for a copy of a role that no other role has. */
export function copyName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  for (let n = 1; ; n++) {
    const next = n === 1 ? `${name} copy` : `${name} copy ${n}`;
    if (!used.has(next.toLowerCase())) return next;
  }
}
