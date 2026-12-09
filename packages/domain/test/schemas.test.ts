import { describe, expect, it } from 'vitest';
import { bandsSchema, bandsToEngine, mixCreateSchema } from '../src/index.js';

const lists = {
  quantity: [{ tier: 'Rough', low: -0.3, high: 0.2 }, { tier: 'Firm', low: 0, high: 0 }],
  clientRate: [],
  supplierRate: [],
  lumpSum: [],
};

describe('bands', () => {
  it('keeps tiers in the order given', () => {
    expect(bandsSchema.parse(lists).quantity.map((b) => b.tier)).toEqual(['Rough', 'Firm']);
  });
  it('rejects duplicate tier names', () => {
    expect(() => bandsSchema.parse({ ...lists, quantity: [lists.quantity[0], lists.quantity[0]] })).toThrow(/unique/);
  });
  it('converts to the engine lookup shape', () => {
    expect(bandsToEngine(bandsSchema.parse(lists)).quantity).toEqual({ Rough: { low: -0.3, high: 0.2 }, Firm: { low: 0, high: 0 } });
  });
});

describe('mix profiles', () => {
  it('requires shares to total 100%', () => {
    const id = '00000000-0000-4000-8000-000000000000';
    expect(() => mixCreateSchema.parse({ code: 'M', components: [{ itemId: id, share: 0.9 }] })).toThrow(/100%/);
    expect(mixCreateSchema.parse({ code: 'M', components: [{ itemId: id, share: 1 }] }).components).toHaveLength(1);
  });
});
