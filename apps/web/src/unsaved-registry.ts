// Which edit forms on screen hold changes nobody has saved yet. Forms
// register into the nearest scope; a scope reports to its parent, so the
// root knows about every form (for leaving the page) while a scope knows only
// about the forms inside it (for collapsing one row or closing one panel).

export class DirtyRegistry {
  private readonly dirty = new Set<string>();
  private readonly children = new Set<DirtyRegistry>();

  constructor(private readonly parent?: DirtyRegistry) {
    parent?.children.add(this);
  }

  set(id: string, isDirty: boolean) {
    if (isDirty) this.dirty.add(id);
    else this.dirty.delete(id);
  }

  /** True when this scope, or any scope inside it, has an unsaved form. */
  get hasChanges(): boolean {
    if (this.dirty.size) return true;
    for (const c of this.children) if (c.hasChanges) return true;
    return false;
  }

  /** Forget a scope that has left the screen, with whatever it held. */
  detach() {
    this.parent?.children.delete(this);
    this.dirty.clear();
  }

  /** Re-attach after a detach (React may unmount and remount the same scope). */
  attach() {
    this.parent?.children.add(this);
  }
}

/**
 * Stable text for a form's values, so "changed" means "different from what
 * the form opened with", and typing something then putting it back is clean.
 * Key order is normalised so rebuilt objects compare equal.
 */
export function snapshot(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}
