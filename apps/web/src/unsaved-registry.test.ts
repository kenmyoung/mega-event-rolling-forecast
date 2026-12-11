import { describe, expect, it } from 'vitest';
import { DirtyRegistry, snapshot } from './unsaved-registry';

describe('DirtyRegistry', () => {
  it('reports a dirty form to its scope and every scope above it', () => {
    const root = new DirtyRegistry();
    const row = new DirtyRegistry(root);
    const other = new DirtyRegistry(root);
    row.set('a', true);
    expect(row.hasChanges).toBe(true);
    expect(root.hasChanges).toBe(true);
    expect(other.hasChanges).toBe(false);
    row.set('a', false);
    expect(root.hasChanges).toBe(false);
  });

  it('forgets a scope that has left the screen, and counts it again once back', () => {
    const root = new DirtyRegistry();
    const row = new DirtyRegistry(root);
    row.set('a', true);
    row.detach();
    expect(root.hasChanges).toBe(false);
    row.attach();
    row.set('a', true);
    expect(root.hasChanges).toBe(true);
  });
});

describe('snapshot', () => {
  it('ignores key order but not values', () => {
    expect(snapshot({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(snapshot({ b: { d: [1, 2], c: 2 }, a: 1 }));
    expect(snapshot({ a: 1 })).not.toBe(snapshot({ a: 2 }));
    expect(snapshot({ d: [1, 2] })).not.toBe(snapshot({ d: [2, 1] }));
  });
});
