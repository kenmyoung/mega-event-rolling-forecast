import { describe, expect, it } from 'vitest';
import { NO_ASSUMPTION_USES, rateCardMappingSchema } from '@rolling-forecast/domain';
import type { SheetInfo } from './api';
import { headingsAt, initialPicker, marginChoices, previewBody, roleFor, setPick, supplierOnly } from './rate-card-picker';

const sheet = (name: string, headings: string[], extra: Partial<SheetInfo> = {}): SheetInfo => ({
  file: 'card.xlsx',
  name,
  rowCount: 10,
  headerRow: 1,
  columns: headings.map((heading, i) => ({ letter: String.fromCharCode(65 + i), heading })),
  sample: [],
  ...extra,
});
const FLEET = sheet('Fleet', ['Code', 'Description', 'Delivery', 'Daily', 'Weekly', 'Monthly']);
const NOTES = sheet('Notes', ['Text']);

describe('the rate-card column picker', () => {
  it('guesses picks with no history and loads only sheets with a code and a price', () => {
    const s = initialPicker([FLEET, NOTES], [], null)!;
    expect(s.sheets.map((x) => [x.sheet, x.include])).toEqual([['Fleet', true], ['Notes', false]]);
    const body = rateCardMappingSchema.parse(previewBody(s));
    expect(body.sheets).toHaveLength(1);
    expect(body.sheets[0]!.rates.map((r) => r.column)).toEqual(['D', 'C', 'E', 'F']);
  });

  it('opens a stored mapping as picks and gives the same mapping back', () => {
    const stored = rateCardMappingSchema.parse({ agreement: 'Agreed', note: 'Fleet card', sheets: [{ sheet: 'Fleet', headerRow: 1, columns: { code: 'A', description: ['B'] }, rates: [{ column: 'D' }, { column: 'E', period: { name: 'Week', days: 7 } }] }] });
    const s = initialPicker([FLEET, NOTES], [], stored)!;
    expect(s.sheets.map((x) => [x.sheet, x.include])).toEqual([['Fleet', true], ['Notes', false]]);
    expect(rateCardMappingSchema.parse(previewBody(s))).toEqual(stored);
  });

  it('reads every sheet as a supplier quote for someone who may not load client prices', () => {
    const s = supplierOnly(initialPicker([FLEET, NOTES], [], null)!);
    expect(s.sheets.map((x) => x.kind)).toEqual(['supplier', 'supplier']);
    expect(s.sheets[0]!.include).toBe(true);
  });

  it('gives up on a mapping for a sheet that is not in the file', () => {
    expect(initialPicker([FLEET], [], { sheets: [{ sheet: 'Gone', headerRow: 1, columns: { code: 'A' }, rates: [{ column: 'B' }] }] })).toBeNull();
  });

  it('reads headings from another row when the sheet has title rows', () => {
    const s = sheet('Card', ['Code', 'Price'], { headerRow: 1, top: [['Price list'], [], ['Item code', 'Rate']] });
    expect(headingsAt(s, 3)).toEqual([{ letter: 'A', heading: 'Item code' }, { letter: 'B', heading: 'Rate' }]);
  });

  it('fills in a hire period from the heading when picked by hand', () => {
    expect(roleFor('period', 'Fortnightly', [])).toEqual({ role: 'period', name: '2 weeks', days: 14 });
    expect(roleFor('period', 'Long hire', [])).toEqual({ role: 'period', name: 'Long hire', days: 7 });
    const s = initialPicker([FLEET], [], null)!.sheets[0]!;
    expect(setPick(s, 'C', { role: 'dropOffPickUp' }).columns.find((c) => c.letter === 'C')!.role).toEqual({ role: 'dropOffPickUp' });
  });

  it('sets the discipline and fallback margin for new items on every loaded sheet, starting from the last mapping', () => {
    const stored = rateCardMappingSchema.parse({ sheets: [{ sheet: 'Fleet', headerRow: 1, columns: { code: 'A' }, defaults: { discipline: 'Vehicles', fallbackMarginKey: 'M-VEH', unit: 'day' }, rates: [{ column: 'D' }] }] });
    const s = initialPicker([FLEET], [], stored)!;
    expect(s.newItems).toEqual({ discipline: 'Vehicles', fallbackMarginKey: 'M-VEH' });
    const body = rateCardMappingSchema.parse(previewBody({ ...s, newItems: { discipline: 'Plant', fallbackMarginKey: 'M-PLANT' } }));
    expect(body.sheets[0]!.defaults).toMatchObject({ discipline: 'Plant', fallbackMarginKey: 'M-PLANT', unit: 'day' });
  });

  it('offers margin assumptions as fallback margins', () => {
    const v = (value: number) => ({ value }) as never;
    const base = { description: '', valueType: 'Percentage', unit: '%', per: null, owner: null, proposed: null, change: null, uses: NO_ASSUMPTION_USES, misused: '' } as const;
    const rows = [
      { ...base, id: '1', key: 'A-002', purpose: 'Margin' as const, active: v(0.3) },
      { ...base, id: '2', key: 'A-001', purpose: 'Revenue estimate' as const, valueType: 'Money' as const, unit: 'USD', active: v(5000) },
    ];
    expect(marginChoices(rows, '')).toEqual([{ key: 'A-002', label: 'A-002 (30%)' }]);
    expect(marginChoices(rows, 'OLD').map((m) => m.key)).toEqual(['OLD', 'A-002']);
  });
});
