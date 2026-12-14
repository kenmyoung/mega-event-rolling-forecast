// Upload templates for rate cards, one per pricing model. A filled-in
// template is recognised on upload and needs no column mapping. Headings come
// from the program: its day types for labor, and its units and disciplines as
// dropdowns.

import ExcelJS from 'exceljs';
import { periodHeading, TEMPLATE_LABELS, TEMPLATE_PERIODS, templateHeadings, type DayTypeRef, type PricingTemplate } from '@rolling-forecast/domain';

const TITLES: Record<PricingTemplate, string> = { labor: 'Labor rates', rental: 'Rental rates', unit: 'Unit prices' };
export const templateFileName = (model: PricingTemplate) => `${TITLES[model].toLowerCase().replace(/ /g, '-')}-template.xlsx`;

/** Rows above the headings: title, supplier, supplier status, a blank row. */
export const TEMPLATE_HEADER_ROW = 5;
const LAST_ROW = 2000;

function instructions(model: PricingTemplate, dayTypes: DayTypeRef[]): string[][] {
  const rows: string[][] = [
    [`How to fill in the ${TITLES[model]} template`],
    [],
    ['One row per item. Keep the headings on row 5 as they are, and upload the file on the Imports screen as a Rate card.'],
    ['Leave Supplier blank for client prices. For a supplier quote, type the supplier name and choose Quoted or Signed.'],
    ['A blank price cell, N/A or a dash means the price does not apply. Any other text (No Bid, TBC) is logged as a no bid and not loaded.'],
    ['Nothing changes until the import is previewed and committed. New prices for items that already have one wait for adoption on the Assumptions screen.'],
    [],
    ['Column', 'What to enter'],
    ['Code', 'The item code. Required. A new code creates a new catalog item.'],
    ['Description', 'What the item is.'],
    ['Unit', 'How it is counted, for example hour, day, each. Pick from the list or type a new one.'],
    ['Discipline', 'The discipline for new items. Pick from the list or type a new one.'],
  ];
  if (model === 'labor') {
    rows.push(['Price', 'The standard rate.']);
    for (const d of dayTypes) rows.push([d.name, `The rate on ${d.name} days. Leave blank where it is the standard rate (or the program's uplift applies).`]);
    rows.push(['Overnight', 'The overnight shift rate, if different.']);
    if (!dayTypes.length) rows.push(['', 'Day types such as weekends and holidays appear here as columns once they are set up in Program setup.']);
  } else if (model === 'rental') {
    rows.push(
      [periodHeading(TEMPLATE_PERIODS[0]!), 'The price for one day of hire.'],
      [`${periodHeading(TEMPLATE_PERIODS[1]!)}, ${periodHeading(TEMPLATE_PERIODS[2]!)}`, 'The price for each hire period. The cheapest mix of periods is used for a hire.'],
      ['Your own periods', 'Rename a period or add another column, keeping the length in brackets, for example "Fortnight (14 days)". Two periods cannot have the same length.'],
      [TEMPLATE_LABELS.dropOff, 'Charged once per unit at the start of a hire.'],
      [TEMPLATE_LABELS.pickUp, 'Charged once per unit at the end of a hire.'],
    );
  } else rows.push(['Price', 'The price per unit.']);
  return rows;
}

export async function rateCardTemplate(model: PricingTemplate, opts: { programName: string; dayTypes: DayTypeRef[]; units: string[]; disciplines: string[] }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(TITLES[model], { views: [{ state: 'frozen', ySplit: TEMPLATE_HEADER_ROW, xSplit: 2 }] });
  const help = wb.addWorksheet('Instructions');
  const lists = wb.addWorksheet('Lists', { state: 'hidden' });

  ws.getCell('A1').value = `${TITLES[model]} – ${opts.programName}`;
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').value = TEMPLATE_LABELS.supplier;
  ws.getCell('C2').value = 'Leave blank for client prices';
  ws.getCell('A3').value = TEMPLATE_LABELS.supplierStatus;
  ws.getCell('B3').value = 'Quoted';
  ws.getCell('C3').value = 'Supplier quotes only';
  for (const a of ['A2', 'A3']) ws.getCell(a).font = { bold: true };
  for (const a of ['C2', 'C3']) ws.getCell(a).font = { italic: true, color: { argb: 'FF6B7280' } };
  for (const a of ['B2', 'B3']) ws.getCell(a).border = { bottom: { style: 'thin', color: { argb: 'FF9CA3AF' } } };
  ws.getCell('B3').dataValidation = { type: 'list', allowBlank: true, formulae: ['"Quoted,Signed"'] };

  const headings = templateHeadings(model, opts.dayTypes);
  const head = ws.getRow(TEMPLATE_HEADER_ROW);
  headings.forEach((h, i) => {
    const c = head.getCell(i + 1);
    c.value = h;
    c.font = { bold: true };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE5E7EB' } };
    c.alignment = { wrapText: true, vertical: 'middle' };
    ws.getColumn(i + 1).width = i === 1 ? 40 : i === 0 ? 14 : 16;
    if (i >= 4) ws.getColumn(i + 1).numFmt = '#,##0.00';
  });

  // Units and disciplines already in the program, as dropdowns that still take new values.
  lists.getColumn(1).values = ['Units', ...opts.units];
  lists.getColumn(2).values = ['Disciplines', ...opts.disciplines];
  const listRule = (col: string, n: number): ExcelJS.DataValidation => ({
    type: 'list',
    allowBlank: true,
    showErrorMessage: false,
    formulae: [`Lists!$${col}$2:$${col}$${Math.max(2, n + 1)}`],
  });
  for (let r = TEMPLATE_HEADER_ROW + 1; r <= LAST_ROW; r++) {
    if (opts.units.length) ws.getCell(r, 3).dataValidation = listRule('A', opts.units.length);
    if (opts.disciplines.length) ws.getCell(r, 4).dataValidation = listRule('B', opts.disciplines.length);
  }

  for (const r of instructions(model, opts.dayTypes)) help.addRow(r);
  help.getCell('A1').font = { bold: true, size: 14 };
  help.getRow(8).font = { bold: true };
  help.getColumn(1).width = 28;
  help.getColumn(2).width = 110;

  return Buffer.from(await wb.xlsx.writeBuffer());
}
