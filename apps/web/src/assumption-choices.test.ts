import { describe, expect, it } from 'vitest';
import { NO_ASSUMPTION_USES } from '@rolling-forecast/domain';
import type { AssumptionRow, AssumptionVersion } from './api';
import { assumptionChoices, assumptionLabel } from './assumption-choices';

const v = (value: number, status = 'Active'): AssumptionVersion => ({ id: `${status}-${value}`, versionNo: 1, status, value, note: '', updatedAt: '', updatedBy: null });
const row = (p: Partial<AssumptionRow>): AssumptionRow => ({
  id: p.key ?? 'x', key: 'A-001', description: '', purpose: 'Margin', valueType: 'Percentage', unit: '%', per: null, owner: null, active: v(0.3), proposed: null, change: null, uses: NO_ASSUMPTION_USES, misused: '', ...p,
});

describe('what a field that picks an assumption offers', () => {
  const rows = [
    row({ key: 'A-010', description: 'Print margin' }),
    row({ key: 'A-002', description: 'Labor margin', active: null, proposed: v(0.25, 'Proposed') }),
    row({ key: 'A-003', description: 'Venue dressing', purpose: 'Revenue estimate', valueType: 'Money', unit: 'USD', active: v(5000) }),
    row({ key: 'A-004', description: 'Laptop', purpose: 'Unit cost', valueType: 'Money', unit: 'USD', per: { id: 'u', name: 'Each' }, active: v(1400) }),
    row({ key: 'A-005', description: 'Old margin', active: null, retired: v(0.1, 'Retired') }),
  ];

  it('offers only live assumptions with the purpose the field takes, in key order', () => {
    expect(assumptionChoices(rows, 'lineMargin').map((c) => c.key)).toEqual(['A-002', 'A-010']);
    expect(assumptionChoices(rows, 'fallbackMargin').map((c) => c.key)).toEqual(['A-002', 'A-010']);
    expect(assumptionChoices(rows, 'lineRevenue').map((c) => c.key)).toEqual(['A-003']);
    expect(assumptionChoices(rows, 'uplift')).toEqual([]);
  });

  it('shows the description and value, and says when one is only proposed', () => {
    expect(assumptionLabel(rows[0]!)).toBe('A-010 · Print margin (30%)');
    expect(assumptionLabel(rows[3]!)).toBe('A-004 · Laptop ($1,400 per Each)');
    const waiting = assumptionChoices(rows, 'lineMargin')[0]!;
    expect(waiting.label).toBe('A-002 · Labor margin (25%, proposed: counts as zero until adopted)');
    expect(waiting.value).toBeNull();
  });

  it('keeps what the record already has, and says why the field would not offer it', () => {
    expect(assumptionChoices(rows, 'lineRevenue', 'A-010')[0]).toMatchObject({ key: 'A-010', label: 'A-010 (its purpose is Margin, not Revenue estimate)' });
    expect(assumptionChoices(rows, 'lineMargin', 'A-005')[0]!.label).toBe('A-005 (retired)');
    expect(assumptionChoices(rows, 'lineMargin', 'GONE')[0]!.label).toBe('GONE (retired or not an assumption)');
    expect(assumptionChoices(rows, 'lineMargin', 'A-010')).toHaveLength(2);
  });
});
