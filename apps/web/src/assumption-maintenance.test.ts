import { describe, expect, it } from 'vitest';
import type { AssumptionEvent } from './api';
import { confidenceChoices, eventText, usageText } from './assumption-maintenance';

const ev = (p: Partial<AssumptionEvent>): AssumptionEvent => ({ id: 1, at: '', by: '', versionNo: 1, kind: 'details', note: '', before: {}, after: {}, ...p });

describe('assumption maintenance wording', () => {
  it('says what uses a key', () => {
    expect(usageText({ revenueLines: 0, marginLines: 0, fallbackItems: 0 })).toBe('');
    expect(usageText({ revenueLines: 2, marginLines: 1, fallbackItems: 0, teamPositions: 1 })).toBe('2 lines as a revenue estimate, 1 line as a margin, 1 team position for benefits or bonus');
  });

  it('describes changes without a new version', () => {
    expect(eventText(ev({ before: { confidence: '50%', owner: '' }, after: { confidence: '75%', owner: 'Ana' } }))).toBe('Confidence 50% → 75%; Owner not set → Ana');
    expect(eventText(ev({ before: { description: 'a' }, after: { description: 'b' } }))).toBe('Description changed');
    expect(eventText(ev({ kind: 'retire', after: { status: 'Retired' } }))).toBe('Retired');
    expect(eventText(ev({ kind: 'reactivate' }))).toBe('Reactivated');
  });

  it('keeps an older confidence value as a choice', () => {
    expect(confidenceChoices('')).toEqual(['25%', '50%', '75%', '100%']);
    expect(confidenceChoices('High')).toEqual(['High', '25%', '50%', '75%', '100%']);
  });
});
