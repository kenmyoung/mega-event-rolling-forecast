// Program lists: the values a program names for itself and other records pick
// from. Which lists exist is fixed here; what is in them is each program's data.

import { z } from 'zod';

export const REFERENCE_LISTS = ['workstream', 'revenue_category', 'expense_category', 'unit', 'phase', 'discipline', 'cluster'] as const;
export type ReferenceList = (typeof REFERENCE_LISTS)[number];

/** How each list is named on screen: the list, one value of it, and what it is for. */
export const LIST_LABELS: Record<ReferenceList, { name: string; one: string; hint: string }> = {
  workstream: { name: 'Workstreams', one: 'workstream', hint: 'The major bodies of work in the program' },
  revenue_category: { name: 'Revenue categories', one: 'revenue category', hint: 'The kind of revenue a forecast line earns' },
  expense_category: { name: 'Expense categories', one: 'expense category', hint: 'The kind of cost a forecast line carries' },
  unit: { name: 'Units', one: 'unit', hint: 'Units of measure' },
  phase: { name: 'Phases', one: 'phase', hint: 'Periods of work at a venue' },
  discipline: { name: 'Disciplines', one: 'discipline', hint: 'The trade a catalog item belongs to' },
  cluster: { name: 'Clusters', one: 'cluster', hint: 'Groupings of venues' },
};

/**
 * What every new program starts with. Only units, which are general to any
 * program; every other list is the program's own and starts empty.
 */
export const STARTER_LIST_VALUES: Record<ReferenceList, readonly string[]> = {
  workstream: [],
  revenue_category: [],
  expense_category: [],
  unit: ['Each', 'Hour', 'Day', 'Week', 'Month', 'sqm', 'sqft'],
  phase: [],
  discipline: [],
  cluster: [],
};

export const LIST_VALUE_MAX = 100;
/** The most values one paste can add. */
export const LIST_PASTE_MAX = 200;

/** Two names are the same value when these match: capitals and spaces at the ends don't count. */
export const listKey = (value: string) => value.trim().toLowerCase();

/** Pasted text as list values: one per line, blank lines dropped, repeats (ignoring capitals) kept once. */
export function splitPasted(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || seen.has(listKey(value))) continue;
    seen.add(listKey(value));
    out.push(value);
  }
  return out;
}

const value = z.string().trim().min(1).max(LIST_VALUE_MAX);

export const referenceCreateSchema = z.object({
  list: z.enum(REFERENCE_LISTS),
  value,
  /** Left out, the value goes to the end of its list. */
  sortOrder: z.number().int().optional(),
});

export const referenceBulkSchema = z.object({
  list: z.enum(REFERENCE_LISTS),
  values: z.array(value).min(1).max(LIST_PASTE_MAX),
});

/** Rename, retire or restore one value. */
export const referenceUpdateSchema = z
  .object({ value: value.optional(), retired: z.boolean().optional(), version: z.number().int() })
  .refine((b) => b.value !== undefined || b.retired !== undefined, { message: 'Nothing to change' });

/** The whole list in its new order. */
export const referenceOrderSchema = z.object({ list: z.enum(REFERENCE_LISTS), ids: z.array(z.string().uuid()).max(2000) });
