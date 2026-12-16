// Placing a labor row on one of its venue's windows, kept apart from the screens so it can be tested.

import type { VenueWindow } from './api';

export interface WindowChoice {
  id: string;
  text: string;
  phase: string;
}

/** A window as a row names it: its own name, with its phase when the name does not already say it. */
export function windowText(w: { label: string; phase: string }): string {
  return w.phase && !w.label.toLowerCase().includes(w.phase.toLowerCase()) ? `${w.label} (${w.phase})` : w.label;
}

/**
 * The windows a labor row can be placed on: those that have a phase, in the
 * venue's order. The window a row is already on stays in the list even if it
 * has no phase, so an older row keeps showing where it is.
 */
export function windowChoices(windows: readonly VenueWindow[] | undefined, currentId?: string | null): WindowChoice[] {
  return (windows ?? []).filter((w) => w.phaseId || w.id === currentId).map((w) => ({ id: w.id, text: windowText(w), phase: w.phase }));
}

/** What a labor row with no window says about itself. */
export const NOT_PLACED = 'Days not set';
