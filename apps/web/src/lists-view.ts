// Small rules for the Lists screen and the pickers that read a list. The API
// checks all of this again; these only decide what the screen offers.

import { listKey, type ReferenceList } from '@rolling-forecast/domain';
import type { ReferenceItem } from './api';

/** A name already in the list, ignoring capitals and end spaces. */
export function nameClash(items: ReferenceItem[], value: string, exceptId?: string): 'live' | 'retired' | null {
  const key = listKey(value);
  if (!key) return null;
  const hit = items.find((i) => i.id !== exceptId && listKey(i.value) === key);
  return hit ? (hit.retired ? 'retired' : 'live') : null;
}

export function clashText(clash: 'live' | 'retired' | null): string | null {
  if (clash === 'live') return 'Already in the list.';
  if (clash === 'retired') return 'Already in the list, but retired. Restore it instead.';
  return null;
}

/** The list's ids with one moved a step up or down. Null when it is already at that end. */
export function moved(ids: string[], id: string, by: -1 | 1): string[] | null {
  const from = ids.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

/** What to say after pasting several names. */
export function pasteSummary(added: number, skipped: string[]): string {
  const parts = [added === 0 ? 'Nothing new was added.' : `Added ${added} ${added === 1 ? 'value' : 'values'}.`];
  if (skipped.length) parts.push(`Already in the list: ${skipped.join(', ')}.`);
  return parts.join(' ');
}

/**
 * The names a picker offers: the list's values in order, without retired
 * ones. A record that already holds a retired or unlisted value keeps it.
 */
export function pickerValues(items: ReferenceItem[] | undefined, list: ReferenceList, current = ''): string[] {
  const values = (items ?? []).filter((r) => r.list === list && !r.retired).map((r) => r.value);
  if (current && !values.some((v) => listKey(v) === listKey(current))) values.push(current);
  return values;
}
