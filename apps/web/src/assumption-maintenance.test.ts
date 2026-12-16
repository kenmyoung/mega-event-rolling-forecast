import { describe, expect, it } from 'vitest';
import type { AssumptionEvent } from './api';
import { eventText } from './assumption-maintenance';

const ev = (p: Partial<AssumptionEvent>): AssumptionEvent => ({ id: 1, at: '', by: '', versionNo: 1, kind: 'details', note: '', before: {}, after: {}, ...p });

describe('assumption maintenance wording', () => {
  it('describes changes without a new version', () => {
    expect(eventText(ev({ before: { owner: '', purpose: 'Margin' }, after: { owner: 'Ana', purpose: 'Labor uplift' } }))).toBe('Owner not set → Ana; Purpose Margin → Labor uplift');
    expect(eventText(ev({ before: { per: '' }, after: { per: 'Each' } }))).toBe('Per not set → Each');
    expect(eventText(ev({ before: { description: 'a' }, after: { description: 'b' } }))).toBe('Description changed');
    expect(eventText(ev({ kind: 'retire', after: { status: 'Retired' } }))).toBe('Retired');
    expect(eventText(ev({ kind: 'reactivate' }))).toBe('Restored');
  });
});
