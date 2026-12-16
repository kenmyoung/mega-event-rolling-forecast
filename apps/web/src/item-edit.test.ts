import { describe, expect, it } from 'vitest';
import type { CatalogItem, SupplierRate } from './api';
import { planSave, readPrices, startDraft, type ItemDraft } from './item-edit';

const KEYS = ['sun', 'overnight'];

const labor = (over: Partial<CatalogItem> = {}): CatalogItem =>
  ({
    id: 'i1',
    code: 'LAB-001',
    disciplineId: 'd1',
    discipline: 'Crew',
    description: 'Crew lead',
    unitId: 'u1',
    unit: 'day',
    side: 'Sell',
    pricing: 'Labor',
    minHireDays: 0,
    variant: '',
    parentId: null,
    parentCode: '',
    retired: false,
    version: 4,
    clientRate: 1000,
    clientAgreement: 'Submitted',
    active: { id: 'r3', version: 3, agreement: 'Submitted', rate: 1000, dayPrices: { sun: 1500 } },
    proposed: null,
    fallbackMarginKey: 'M-LAB',
    ...over,
  }) as CatalogItem;

const quote: SupplierRate = { id: 's1', supplierId: 'x', supplier: 'Crewco', itemId: 'i1', itemCode: 'LAB-001', status: 'Quoted', rate: 700, share: 1, dayPrices: {}, reference: '', version: 2 };

const edit = (item: CatalogItem, change: (d: ItemDraft) => void, rates: SupplierRate[] = [quote]) => {
  const start = startDraft(item, rates, KEYS);
  const draft = structuredClone(start);
  change(draft);
  return planSave(item, rates, start, draft, { costs: true });
};

describe('editing an item and its rates in one form', () => {
  it('starts from the rate in use, with its day prices and status', () => {
    const d = startDraft(labor(), [quote], KEYS);
    expect(d.client).toMatchObject({ base: '1000', days: { sun: '1500', overnight: '' } });
    expect(d.status).toBe('Submitted');
    expect(d.suppliers.s1).toMatchObject({ base: '700', status: 'Quoted' });
  });

  it('does nothing when nothing changed', () => {
    expect(edit(labor(), () => {})).toEqual({ steps: [], words: [], asksWhen: false });
  });

  it('marks the rate in use agreed without a new price', () => {
    const plan = edit(labor(), (d) => (d.status = 'Agreed'));
    expect(plan).toMatchObject({ steps: [{ kind: 'agreement', agreement: 'Agreed' }], words: ['Mark the client rate in use agreed'] });
  });

  it('proposes and adopts a new price in one save, carrying the status', () => {
    const plan = edit(labor(), (d) => {
      d.client.base = '1,050';
      d.client.days.overnight = '1600';
      d.status = 'Agreed';
    });
    expect(plan).toMatchObject({
      steps: [{ kind: 'propose', body: { itemId: 'i1', rate: 1050, dayPrices: { sun: 1500, overnight: 1600 }, agreement: 'Agreed' } }, { kind: 'adopt' }],
      asksWhen: true,
    });
  });

  it('keeps a new price as a proposal when asked', () => {
    const plan = edit(labor(), (d) => {
      d.client.base = '1100';
      d.useNow = false;
    });
    expect(plan).toMatchObject({ steps: [{ kind: 'propose' }] });
    expect((plan as { words: string[] }).words[0]).toContain('forecast keeps v3');
  });

  it('starts from a waiting proposal and can adopt it unchanged', () => {
    const item = labor({ proposed: { id: 'r4', version: 4, agreement: 'Draft', rate: 1200, dayPrices: {} } });
    expect(startDraft(item, [], KEYS).client.base).toBe('1200');
    expect(edit(item, () => {}, [])).toMatchObject({ steps: [{ kind: 'adopt' }], words: ['Adopt proposal v4 into the forecast'], asksWhen: true });
    expect(edit(item, (d) => (d.useNow = false), [])).toMatchObject({ steps: [], asksWhen: true });
  });

  it('saves details and supplier quotes alongside the client rate', () => {
    const plan = edit(labor(), (d) => {
      d.details.description = 'Crew lead (nights)';
      d.suppliers.s1!.days.sun = '950';
      d.suppliers.s1!.status = 'Signed';
    });
    expect(plan).toMatchObject({
      steps: [
        { kind: 'item', body: { description: 'Crew lead (nights)', pricing: 'Labor' } },
        { kind: 'supplier', id: 's1', body: { rate: 700, dayPrices: { sun: 950 }, status: 'Signed' } },
      ],
      words: ['Save the item details', 'Update the Crewco quote (signed)'],
    });
    expect((plan as { steps: { body?: object }[] }).steps[0]!.body).not.toHaveProperty('code');
  });

  it('reads rental prices when the item is switched to Rental', () => {
    const plan = edit(labor({ pricing: 'Unit', active: { id: 'r1', version: 1, agreement: 'Agreed', rate: 90 } }), (d) => {
      d.details.pricing = 'Rental';
      d.client.rental.periods = [{ name: 'Week', days: '7', price: '400' }];
    }, []);
    expect(plan).toMatchObject({
      steps: [{ kind: 'item', body: { pricing: 'Rental' } }, { kind: 'propose', body: { rate: 90, rental: { periods: [{ name: 'Week', days: 7, price: 400 }] }, agreement: 'Agreed' } }, { kind: 'adopt' }],
    });
  });

  it('says what is wrong instead of saving', () => {
    expect(edit(labor(), (d) => (d.client.base = 'abc'))).toEqual({ error: 'abc is not a price' });
    expect(edit(labor(), (d) => (d.client.base = ''))).toEqual({ error: 'Enter the base price as well as the day prices' });
    expect(edit(labor({ active: { id: 'r', version: 1, agreement: 'Draft', rate: 5 } }), (d) => (d.client.base = ''))).toMatchObject({ error: expect.stringContaining('Enter a client price') });
    expect(edit(labor(), (d) => (d.details.unitId = ''))).toEqual({ error: 'Pick the item’s unit' });
    expect(edit(labor(), (d) => (d.details.description = ' '))).toEqual({ error: 'The item needs a description' });
    expect(edit(labor(), (d) => (d.suppliers.s1!.base = '-1'))).toEqual({ error: 'Crewco: -1 is not a price' });
  });

  it('saves the unit and discipline as the list values picked', () => {
    const plan = edit(labor(), (d) => {
      d.details.unitId = 'u2';
      d.details.disciplineId = '';
    });
    expect(plan).toMatchObject({ steps: [{ kind: 'item', body: { unitId: 'u2', disciplineId: null } }] });
  });

  it('keeps to the part of the form each right covers', () => {
    const change = (d: ItemDraft) => {
      d.details.description = 'Crew lead (nights)';
      d.suppliers.s1!.status = 'Signed';
      d.client.base = '1100';
    };
    const start = startDraft(labor(), [quote], KEYS);
    const draft = structuredClone(start);
    change(draft);
    // Maintaining the catalog: item details and supplier quotes, not the client price.
    const keeper = planSave(labor(), [quote], start, draft, { costs: true, details: true, clientRates: false });
    expect((keeper as { steps: { kind: string }[] }).steps.map((x) => x.kind)).toEqual(['item', 'supplier']);
    // Working on client rates: the client price and status, not the item or its quotes.
    const pricing = planSave(labor(), [quote], start, draft, { costs: false, details: false, clientRates: true });
    expect((pricing as { steps: { kind: string }[] }).steps.map((x) => x.kind)).toEqual(['propose', 'adopt']);
    // An item with no unit yet can still have its client price changed.
    const bare = labor({ unitId: null, unit: '' });
    const s2 = startDraft(bare, [], KEYS);
    const d2 = structuredClone(s2);
    d2.client.base = '1100';
    expect(planSave(bare, [], s2, d2, { costs: false, details: false })).toMatchObject({ steps: [{ kind: 'propose' }, { kind: 'adopt' }] });
  });

  it('gives a new item its first client rate as a proposal', () => {
    const plan = edit(labor({ active: null, clientAgreement: 'None' }), (d) => (d.client.base = '80'), []);
    expect(plan).toMatchObject({ steps: [{ kind: 'propose', body: { rate: 80, agreement: 'Draft' } }, { kind: 'adopt' }] });
  });

  it('leaves the client rate alone on cost-only items', () => {
    expect(edit(labor({ side: 'Cost', active: null }), (d) => (d.client.base = 'oops'), [])).toEqual({ steps: [], words: [], asksWhen: false });
  });

  it('reads blank prices as no price', () => {
    expect(readPrices('Unit', { base: ' ', days: {}, rental: { day: '', periods: [], dropOff: '', pickUp: '', minHire: '' } })).toBeNull();
  });
});
