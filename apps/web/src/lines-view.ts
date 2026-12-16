// Small rules for the forecast line screens, kept apart from the screens so
// they can be tested. The API checks all of this again.

import { ROW_SHAPE_LABELS, rowShape, type RowShape } from '@rolling-forecast/domain';
import type { CatalogItem, MixProfile, ReferenceItem } from './api';

/** The order the groups of rows are shown in, and the order the add-row picker lists items in. */
export const SHAPE_ORDER: readonly RowShape[] = ['labor', 'rental', 'quantity'];

/** A line's category as one name: the expense category on an Expense line, the revenue category on the others. */
export const lineCategory = (l: { model: string; revenueCategory: string; expenseCategory: string }) => (l.model === 'Expense' ? l.expenseCategory : l.revenueCategory);

/** Who owns a line, in words. An owner who has left the team is still named. */
export function ownerText(l: { owner: string; ownerLeft: boolean }): string {
  if (!l.owner) return '';
  return l.ownerLeft ? `${l.owner} (has left the team)` : l.owner;
}

export interface ListChoice {
  id: string;
  text: string;
}

/**
 * What a picker of list values offers: the list's values in order, without
 * retired ones. A record that already links to a retired value keeps it.
 */
export function listChoices(items: readonly ReferenceItem[] | undefined, list: string, currentId?: string | null): ListChoice[] {
  return (items ?? [])
    .filter((r) => r.list === list && (!r.retired || r.id === currentId))
    .map((r) => ({ id: r.id, text: r.retired ? `${r.value} (retired)` : r.value }));
}

export interface RowTarget {
  /** `item:<id>` or `mix:<id>`, as a select holds it. */
  value: string;
  kind: 'item' | 'mix';
  id: string;
  code: string;
  text: string;
  shape: RowShape;
  unit: string;
  clientRate: number;
}

export interface RowTargetGroup {
  shape: RowShape;
  label: string;
  targets: RowTarget[];
}

/**
 * What a quantity row can be for, grouped by pricing model: live catalog
 * items that have a client price side, and live mixes (priced per unit).
 * `only` keeps one shape, for changing the item of a row that exists.
 */
export function rowTargets(catalog: readonly CatalogItem[] | undefined, mixes: readonly MixProfile[] | undefined, only?: RowShape): RowTargetGroup[] {
  const items: RowTarget[] = (catalog ?? [])
    .filter((i) => !i.retired && i.side !== 'Cost')
    .map((i) => ({
      value: `item:${i.id}`,
      kind: 'item' as const,
      id: i.id,
      code: i.code,
      text: `${i.code} · ${i.description}${i.discipline ? ` (${i.discipline})` : ''}`,
      shape: rowShape(i.pricing),
      unit: i.unit,
      clientRate: i.clientRate,
    }));
  const mixed: RowTarget[] = (mixes ?? [])
    .filter((m) => !m.retired)
    .map((m) => ({ value: `mix:${m.id}`, kind: 'mix' as const, id: m.id, code: m.code, text: `${m.code} · ${m.description} (mix)`, shape: 'quantity' as const, unit: m.unit, clientRate: m.clientRate ?? 0 }));
  const all = [...items, ...mixed].sort((a, b) => a.code.localeCompare(b.code));
  return SHAPE_ORDER.filter((s) => !only || s === only)
    .map((shape) => ({ shape, label: ROW_SHAPE_LABELS[shape], targets: all.filter((t) => t.shape === shape) }))
    .filter((g) => g.targets.length > 0);
}

/** The request fields that name a row's item or mix. */
export const targetBody = (t: Pick<RowTarget, 'kind' | 'id'>) => (t.kind === 'mix' ? { mixId: t.id } : { itemId: t.id });

/** Rows in groups by the pricing model of their items, in a fixed order; a group with no rows is left out. */
export function rowGroups<T extends { shape: RowShape }>(rows: readonly T[]): { shape: RowShape; label: string; rows: T[] }[] {
  return SHAPE_ORDER.map((shape) => ({ shape, label: ROW_SHAPE_LABELS[shape], rows: rows.filter((r) => r.shape === shape) })).filter((g) => g.rows.length > 0);
}

/** The fields a row of each shape is entered in. */
export const SHAPE_FIELDS = { labor: ['crew', 'days'], rental: ['units', 'days'], quantity: ['quantity'] } as const satisfies Record<RowShape, readonly string[]>;

/** What to say once pasted lines are added. */
export function pastedText(added: { code: string }[]): string {
  if (!added.length) return 'Nothing was added.';
  if (added.length === 1) return `Added 1 line: ${added[0]!.code}.`;
  return `Added ${added.length} lines: ${added[0]!.code} to ${added[added.length - 1]!.code}.`;
}
