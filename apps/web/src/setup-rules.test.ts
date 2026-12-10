import { describe, expect, it } from 'vitest';
import { phaseOrderError, rowsToBands, toRows } from './setup-rules';

describe('phaseOrderError', () => {
  it('accepts dates in order, with gaps', () => {
    expect(phaseOrderError({ installStart: '2031-01-10', derigEnd: '2031-02-01' })).toBeNull();
  });
  it('names the first date that runs backwards', () => {
    expect(phaseOrderError({ installStart: '2031-01-10', competitionStart: '2031-01-05' })).toBe('Event starts is before install starts');
  });
});

describe('rowsToBands', () => {
  it('converts percentages and keeps order', () => {
    expect(rowsToBands([{ tier: ' Firm ', low: '-5', high: '5' }, { tier: 'Soft', low: '-30', high: '25.5' }])).toEqual({
      bands: [
        { tier: 'Firm', low: -0.05, high: 0.05 },
        { tier: 'Soft', low: -0.3, high: 0.255 },
      ],
    });
  });
  it('refuses blanks, duplicates and low above high', () => {
    expect(rowsToBands([{ tier: '', low: '0', high: '0' }])).toEqual({ error: 'Every tier needs a name' });
    expect(rowsToBands([{ tier: 'A', low: '0', high: '0' }, { tier: 'a', low: '0', high: '0' }])).toEqual({ error: 'a appears twice' });
    expect(rowsToBands([{ tier: 'A', low: '10', high: '-10' }])).toEqual({ error: 'A: low is above high' });
    expect(rowsToBands([{ tier: 'A', low: '-', high: '1' }])).toEqual({ error: 'A: enter both percentages' });
  });
  it('round-trips stored bands', () => {
    const bands = [{ tier: 'X', low: -0.125, high: 0.3 }];
    expect(rowsToBands(toRows(bands))).toEqual({ bands });
  });
});
