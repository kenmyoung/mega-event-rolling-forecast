import { describe, expect, it } from 'vitest';
import {
  picksFromSheetMapping,
  picksProblems,
  rateCardMappingSchema,
  readTemplateSheet,
  sheetMappingFromPicks,
  suggestColumns,
  suggestRole,
  templateHeadings,
  type SheetPicks,
} from '../src/index.js';

// Fictional day types, as a program might set them up.
const DAY_TYPES = [
  { code: 'sat', name: 'Saturday' },
  { code: 'sun', name: 'Sunday' },
  { code: 'hol', name: 'Public holiday' },
  { code: 'night', name: 'Overnight' },
];
const cols = (...headings: string[]) => headings.map((heading, i) => ({ letter: String.fromCharCode(65 + i), heading }));
const roles = (headings: string[]) => suggestColumns(cols(...headings), DAY_TYPES).map((p) => p.role);

describe('suggesting what a column holds', () => {
  it('reads plain headings', () => {
    expect(suggestRole('Item code')).toEqual({ role: 'code' });
    expect(suggestRole('Item description')).toEqual({ role: 'description' });
    expect(suggestRole('UoM')).toEqual({ role: 'unit' });
    expect(suggestRole('Unit price')).toEqual({ role: 'price' });
    expect(suggestRole('Notes')).toEqual({ role: 'ignore' });
  });

  it('reads day-type headings from the program, including short forms and several days in one', () => {
    expect(suggestRole('Sunday rate', DAY_TYPES)).toEqual({ role: 'dayPrice', dayTypes: ['sun'] });
    expect(suggestRole('Sun & Hol', DAY_TYPES)).toEqual({ role: 'dayPrice', dayTypes: ['sun', 'hol'] });
    // A shift is matched by its name, like a day type; with none set up the heading means nothing.
    expect(suggestRole('Overnight rate', DAY_TYPES)).toEqual({ role: 'dayPrice', dayTypes: ['night'] });
    expect(suggestRole('Overnight')).toEqual({ role: 'ignore' });
    expect(suggestRole('Day rate', DAY_TYPES)).toEqual({ role: 'price' });
  });

  it('reads a vehicle hire card as hire periods and charges', () => {
    expect(roles(['Code', 'Description', 'Delivery (drop off/pick up)', 'Daily', 'Weekly', 'Monthly'])).toEqual([
      { role: 'code' },
      { role: 'description' },
      { role: 'dropOffPickUp' },
      { role: 'period', name: 'Day', days: 1 },
      { role: 'period', name: 'Week', days: 7 },
      { role: 'period', name: 'Month', days: 28 },
    ]);
    expect(roles(['Code', 'Delivery', 'Collection', 'Fortnight', '3 days'])).toEqual([
      { role: 'code' },
      { role: 'dropOff' },
      { role: 'pickUp' },
      { role: 'period', name: '2 weeks', days: 14 },
      { role: 'period', name: '3 days', days: 3 },
    ]);
  });

  it('takes a lone daily column as the price, and keeps one of each single column', () => {
    expect(roles(['Code', 'Role', 'Daily'])).toEqual([{ role: 'code' }, { role: 'description' }, { role: 'price' }]);
    expect(roles(['Code', 'Price', 'Eco price'])).toEqual([{ role: 'code' }, { role: 'price' }, { role: 'ignore' }]);
    // With no description heading, the column after the code names the item.
    expect(roles(['Item code', 'Vehicle', 'Daily'])).toEqual([{ role: 'code' }, { role: 'description' }, { role: 'price' }]);
  });
});

describe('templates', () => {
  it('is recognised with its supplier cells, and refused when a heading is not a template heading', () => {
    const rows = [
      ['Rental rates – Demo'],
      ['Supplier', 'Fleet Co'],
      ['Supplier status', 'Signed'],
      [],
      templateHeadings('rental'),
    ];
    const t = readTemplateSheet({ name: 'Rental rates', rows }, DAY_TYPES)!;
    expect(t).toMatchObject({ headerRow: 5, kind: 'supplier', supplier: 'Fleet Co', supplierStatus: 'Signed' });
    expect(t.columns.map((c) => c.role.role)).toEqual(['code', 'description', 'unit', 'discipline', 'period', 'period', 'period', 'dropOff', 'pickUp']);
    expect(readTemplateSheet({ name: 'x', rows: [...rows.slice(0, 4), [...templateHeadings('rental'), 'Comments']] }, DAY_TYPES)).toBeNull();
  });

  it('takes renamed and added hire periods, and labor day-type columns from the program', () => {
    const rental = readTemplateSheet({ name: 'r', rows: [['Code', 'Description', 'Fortnight (14 days)', 'Day (1 day)']] })!;
    expect(rental.kind).toBe('client');
    expect(rental.columns.map((c) => c.role)).toContainEqual({ role: 'period', name: 'Fortnight', days: 14 });
    const labor = readTemplateSheet({ name: 'l', rows: [templateHeadings('labor', DAY_TYPES)] }, DAY_TYPES)!;
    expect(labor.columns.filter((c) => c.role.role === 'dayPrice').map((c) => c.role)).toEqual([
      { role: 'dayPrice', dayTypes: ['sat'] },
      { role: 'dayPrice', dayTypes: ['sun'] },
      { role: 'dayPrice', dayTypes: ['hol'] },
      { role: 'dayPrice', dayTypes: ['night'] },
    ]);
  });
});

describe('turning picks into a mapping', () => {
  const vehicle: SheetPicks = {
    sheet: 'Fleet', headerRow: 1, include: true, kind: 'client', supplier: '', supplierStatus: 'Quoted',
    columns: suggestColumns(cols('Code', 'Description', 'Delivery (drop off/pick up)', 'Daily', 'Weekly', 'Monthly')),
  };

  it('makes the one-day period the main price and a shared delivery column both charges', () => {
    const m = rateCardMappingSchema.parse({ sheets: [sheetMappingFromPicks(vehicle)] });
    expect(m.sheets[0]!.rates.map((r) => [r.column, r.period?.days ?? null, r.charge ?? null])).toEqual([
      ['D', null, null],
      ['C', null, 'dropOff'],
      ['C', null, 'pickUp'],
      ['E', 7, null],
      ['F', 28, null],
    ]);
  });

  it('says what is missing in plain words', () => {
    expect(picksProblems({ ...vehicle, columns: vehicle.columns.filter((c) => c.role.role !== 'code') })).toContain('Pick the item code column');
    expect(picksProblems({ ...vehicle, kind: 'supplier' })).toContain('Give the supplier name');
    expect(picksProblems({ ...vehicle, include: false, columns: [] })).toEqual([]);
  });

  it('round-trips a stored mapping, keeping settings the picker does not show', () => {
    const stored = rateCardMappingSchema.parse({
      sheets: [{
        sheet: 'Print', headerRow: 3, columns: { code: 'A', description: ['B', 'C'], unit: 'D', tier: 'E' },
        codePattern: '^[A-Z]{3}-\\d+$', defaults: { discipline: 'Print' },
        rates: [{ column: 'F', orColumn: 'H' }, { column: 'G', suffix: '-RENT', variant: 'Rental', onlyIfDifferent: true }],
      }],
    }).sheets[0]!;
    const picks = picksFromSheetMapping(stored, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'])!;
    expect(picks.columns.find((c) => c.letter === 'G')).toEqual({ letter: 'G', role: { role: 'variant', name: 'Rental', suffix: '-RENT' }, keep: { onlyIfDifferent: true } });
    expect(picks.columns.find((c) => c.letter === 'H')!.role).toEqual({ role: 'ignore' });
    const again = rateCardMappingSchema.parse({ sheets: [sheetMappingFromPicks(picks)] }).sheets[0]!;
    expect(again).toEqual(stored);
  });

  it('cannot show a mapping that uses one column for two prices', () => {
    const stored = rateCardMappingSchema.parse({ sheets: [{ sheet: 'S', headerRow: 1, columns: { code: 'A' }, rates: [{ column: 'B' }, { column: 'B', suffix: '-X' }] }] }).sheets[0]!;
    expect(picksFromSheetMapping(stored, ['A', 'B'])).toBeNull();
  });
});
