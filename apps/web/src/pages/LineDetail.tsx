// One forecast line: where it is on its path (Allowance to Approved) with the
// steps that move it, its totals, a Fixed line's amount, a certainty grid (the
// line's tier × rate status) that filters the rows, the rows grouped by the
// pricing model of their items, and a trace showing where a row's number
// comes from. Venue roles see client-side figures only.

import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { lineTitle } from '@rolling-forecast/domain';
import { api, type LineRow } from '../api';
import { UnsavedScope, useDiscardGuard } from '../components/Unsaved';
import { useProgram } from '../components/Shell';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { AddRowForm, DeleteWithReason, LineForm } from '../components/LineEditing';
import { ExpenseLineBody } from '../components/ExpenseRows';
import { AmountCard, MaturityCard, TierChip } from '../components/Maturity';
import { SupplierAssignments } from '../components/SupplierAssignments';
import { costedFromText } from '../assignments-view';
import { ItemSelect, PhaseSelect, QtyInput, ShiftSelect, WindowSelect } from '../components/QtyInput';
import { lineCategory, ownerText, rowGroups, SHAPE_FIELDS } from '../lines-view';
import { NOT_PLACED, windowText } from '../row-windows';
import { dayTypeName, shiftNote } from '../day-types-view';
import { mixWords } from '../rental-view';
import { cellColors, cellFirmness } from '../firmness-grid';
import { money, monthRange, number, pct, rateStatusLabel } from '../format';
import { FORECAST_KEYS, useDayRates, useLine, useVenues } from '../queries';
import { lineRoute } from '../router';

function quantityText(r: LineRow): string {
  if (r.shape === 'labor') return `${number(r.crew ?? 0, 2)} crew × ${number(r.days ?? 0, 2)} days`;
  if (r.shape === 'rental') return `${number(r.units ?? 0, 2)} units × ${number(r.days ?? 0, 2)} days${r.rental ? ' on hire, after the minimum hire' : ''}`;
  return `${number(r.quantity ?? 0, 2)} ${r.unit}`.trim();
}

export function LineDetailPage() {
  const { programId, preview, program, can } = useProgram();
  const { lineId } = lineRoute.useParams();
  const q = useLine(programId, lineId, preview);
  const seesCosts = can('costs.view');
  const cur = program?.currency ?? 'USD';
  const dayRates = useDayRates(programId).data?.dayRates;
  const venues = useVenues(programId);
  const [cell, setCell] = useState<{ tier: string; status: string } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const line = q.data;

  // A line is never wholly at Actual: invoiced revenue is taken out of its tier, so the grid has no Actual row.
  const tiers = (program?.bands.quantity ?? []).filter((t) => t.tier !== 'Actual');
  const statuses = program?.bands.clientRate ?? [];
  const rows = line?.rows ?? [];
  const grid = useMemo(() => {
    const g = new Map<string, number>();
    for (const r of rows) g.set(`${r.tier}|${r.clientStatus}`, (g.get(`${r.tier}|${r.clientStatus}`) ?? 0) + r.revenue);
    return g;
  }, [rows]);
  const unplaced = rows.filter((r) => !tiers.some((t) => t.tier === r.tier) || !statuses.some((s) => s.tier === r.clientStatus));
  const shown = cell ? rows.filter((r) => r.tier === cell.tier && r.clientStatus === cell.status) : rows;
  // The row whose trace is open. It opens under the row itself, so the rows keep the full width of the page.
  const selected = shown.find((r) => r.id === picked);
  const navigate = useNavigate();
  const [mode, setMode] = useState<'view' | 'edit' | 'delete'>('view');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  // The row whose item is being changed, to another with the same pricing model.
  const [retargeting, setRetargeting] = useState<string | null>(null);
  const removal = useDiscardGuard();
  useEffect(() => {
    setPicked(null);
    setMode('view');
    setAdding(false);
    setRetargeting(null);
  }, [lineId]);

  if (q.error) return <ErrorBox error={q.error} />;
  if (!line) return <Skeletons />;

  const category = lineCategory(line);
  const title = [line.venue, line.workstream, category].filter(Boolean).join(' · ');
  const back = preview ? { preview: true } : {};
  const managesLine = can('lines.manage');
  // The client's approval holds the line's figure: on a signed-off venue plan, or on a line approved on its own.
  const locked = !!line.locked;
  const fixed = line.model === 'Fixed';
  // Only a rate-card line has quantity rows. Rows left on a Fixed line from before can only be removed.
  const editsRows = can('quantities.edit') && !locked && !fixed;
  const removesRows = editsRows || (fixed && can('quantities.edit'));
  // Rows that are priced but not in the forecast: the estimate is not ready, or they are a revision not yet approved.
  const notCounted = fixed ? 'Not counted: this is a fixed line' : line.revision ? 'Revision, not approved yet' : line.tier === 'Allowance' ? 'Not counted until the estimate is ready' : '';
  const rowsPath = `/programs/${programId}/lines/${line.id}/rows`;
  // A labor row is placed on one of its line's venue's windows.
  const venueWindows = venues.data?.find((v) => v.id === line.venueId)?.windows;
  const rowPlace = (r: LineRow) => {
    const w = venueWindows?.find((x) => x.id === r.windowId);
    if (w) return windowText(w);
    return [r.phase, r.daily ? '' : NOT_PLACED.toLowerCase()].filter(Boolean).join(' · ');
  };
  const addRow = adding ? (
    <AddRowForm programId={programId} lineId={line.id} windows={venueWindows} currency={cur} onDone={() => setAdding(false)} />
  ) : null;
  const rowTools = (
    <>
      {notCounted && <span className="chip amber">{notCounted}</span>}
      {locked &&
        (line.onPlan ? (
          <span className="hint">
            The venue plan is signed off.{' '}
            <Link to="/p/$programId/venues/$venueId" params={{ programId, venueId: line.venueId }}>
              Start a new plan version
            </Link>{' '}
            to change quantities.
          </span>
        ) : (
          <span className="hint">Approved by the client. Start a revision to change quantities.</span>
        ))}
      {editsRows && !adding && (
        <button type="button" className="btn small" onClick={() => setAdding(true)}>
          Add row
        </button>
      )}
    </>
  );

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <nav aria-label="Breadcrumb" className="breadcrumb">
          {seesCosts && (
            <>
              <Link to="/p/$programId/cockpit" params={{ programId }} search={back}>
                Cockpit
              </Link>
              <span aria-hidden="true">/</span>
            </>
          )}
          <Link to="/p/$programId/lines" params={{ programId }} search={{ ...back, venue: line.venueId }}>
            {line.venue}
          </Link>
          <span aria-hidden="true">/</span>
          <span>{[line.workstream, category].filter(Boolean).join(' · ')}</span>
        </nav>
        <div className="page-head">
          <h1 style={{ fontSize: 26 }}>
            {title}
            {line.model !== 'Expense' && (
              <span style={{ marginLeft: 10, verticalAlign: 'middle' }}>
                <TierChip line={line} />
              </span>
            )}
          </h1>
          <span className="hint">
            Line {lineTitle(line)} · {line.model} model
            {line.model !== 'Expense' && line.expenseCategory ? ` · Expense category: ${line.expenseCategory}` : ''} · Owner: {ownerText(line) || 'nobody yet'} · {monthRange(line.startMonth, line.endMonth)}
          </span>
          {managesLine && mode === 'view' && (
            <div className="actions">
              <button type="button" className="btn small" onClick={() => setMode('edit')}>
                Edit line
              </button>
              <button type="button" className="btn small" onClick={() => setMode('delete')}>
                Delete line
              </button>
            </div>
          )}
        </div>
      </div>

      {mode === 'edit' && <LineForm programId={programId} line={line} seesCosts={seesCosts} onDone={() => setMode('view')} onCancel={() => setMode('view')} />}
      {mode === 'delete' && (
        <div className="card">
          <DeleteWithReason
            what={`line ${line.code} and its ${(line.expenseRows ?? rows).length} ${(line.expenseRows ?? rows).length === 1 ? 'row' : 'rows'}`}
            path={`/programs/${programId}/lines/${line.id}`}
            version={line.version}
            onCancel={() => setMode('view')}
            onDone={() => navigate({ to: '/p/$programId/lines', params: { programId }, search: back })}
          />
        </div>
      )}

      {line.model === 'Expense' ? (
        <ExpenseLineBody line={line} programId={programId} currency={cur} canEdit={managesLine} seesCosts={seesCosts} />
      ) : (
      <>
      <MaturityCard line={line} programId={programId} currency={cur} />

      {(line.clientInvoiced ?? 0) > line.revenueEac + 0.005 && (
        <div className="callout" role="note" aria-label="Client invoiced above revenue">
          <strong>Client invoiced above revenue.</strong> The client has been invoiced {money(line.clientInvoiced ?? 0, cur)} on this line and the line is worth {money(line.revenueEac, cur)}. The forecast counts the line’s
          revenue, not the extra {money((line.clientInvoiced ?? 0) - line.revenueEac, cur)}. Raise the line if the client owes the difference, or check its invoices.
        </div>
      )}

      <section aria-label="Line totals" className="grid-4">
        <Kpi label="Revenue EAC" value={money(line.revenueEac, cur)} note={`Basis: ${line.revenueBasis}${line.clientInvoiced ? ` · ${money(line.clientInvoiced, cur)} invoiced` : ''}`} />
        {seesCosts ? (
          <>
            <Kpi label="Cost EAC" value={money(line.costEac ?? 0, cur)} note={`${money(line.committedCost ?? 0, cur)} committed · ${money(line.etc ?? 0, cur)} to complete`} />
            <Kpi label="Gross profit" value={money(line.grossProfit ?? 0, cur)} note={`${pct(line.gpPct ?? 0)} margin · an output, never typed`} />
          </>
        ) : (
          <>
            <Kpi label="Rate-card revenue" value={money(line.rateCardRevenue, cur)} note="Quantities × client rates" />
            <Kpi label="At agreed rates" value={money(line.rateCardRevenueAgreed, cur)} note="Part the client has agreed" />
          </>
        )}
        <Kpi label="Downside / upside revenue" value={`${money(line.revenueLow ?? line.downsideRevenue, cur)} – ${money(line.revenueHigh ?? line.upsideRevenue, cur)}`} note={`From the ${line.tier} band${line.revenueBasis === 'Rate card' ? ' and the rate bands' : ''}`} small />
      </section>

      {fixed && <AmountCard key={`${line.id}:${line.amount}`} line={line} programId={programId} currency={cur} canEdit={managesLine} />}

      {fixed && rows.length === 0 ? null : rows.length === 0 ? (
        <div className="card">
          <div className="card-head">
            <h2>Quantity rows</h2>
            {rowTools}
          </div>
          {addRow ?? <div className="empty">This line has no quantity rows. Its revenue comes from its revenue assumption until rows are added and the estimate is marked ready.</div>}
        </div>
      ) : (
        <>
            <div className="card">
              <div className="card-head">
                <h2>Certainty grid: how firm is the line, how firm is the rate?</h2>
                {cell && (
                  <button type="button" className="btn small" onClick={() => setCell(null)}>
                    Clear filter
                  </button>
                )}
              </div>
              <div className="cgrid" style={{ ['--cols' as string]: statuses.length }}>
                <span />
                {statuses.map((s) => (
                  <span key={s.tier} className="h">
                    Rate: {rateStatusLabel(s.tier)}
                  </span>
                ))}
                {[...tiers].reverse().map((t) => {
                  const ti = tiers.indexOf(t);
                  return (
                    <Row key={t.tier}>
                      <span className="h">{t.tier}</span>
                      {statuses.map((s, si) => {
                        const v = grid.get(`${t.tier}|${s.tier}`) ?? 0;
                        const on = cell?.tier === t.tier && cell.status === s.tier;
                        const col = v ? cellColors(cellFirmness(ti, tiers.length, si, statuses.length)) : { bg: '#F6F6F3', ink: '#9EA3AD' };
                        return (
                          <button
                            key={s.tier}
                            type="button"
                            aria-pressed={on}
                            disabled={!v}
                            aria-label={`Line at ${t.tier}, rate ${s.tier}: ${money(v, cur)}`}
                            onClick={() => setCell(on ? null : { tier: t.tier, status: s.tier })}
                            style={{ background: col.bg, color: col.ink }}
                          >
                            {v ? money(v, cur) : '–'}
                          </button>
                        );
                      })}
                    </Row>
                  );
                })}
              </div>
              <p className="small">
                Darker = firmer. Every row is at the line’s tier, {line.tier}; the columns show how firm each row’s rate is. Click a cell to filter the rows below.
                {fixed
                  ? ' This is a fixed line, so these rows are kept from before and are not counted. Remove them when they are no longer needed.'
                  : line.revision
                    ? ' These are the revised rows: the forecast counts what the client approved until they approve the revision.'
                    : line.tier === 'Allowance'
                      ? ' The rows are priced here but are not in the forecast until the estimate is marked ready.'
                      : ''}
                {unplaced.length > 0 && ` ${unplaced.length} rows have no rate status yet (missing client rate) and are not in the grid.`}
              </p>
            </div>

            <div className="card flush">
              <div className="card-head">
                <h2>Quantity rows</h2>
                <span className="hint" style={{ marginRight: 'auto', marginLeft: 12 }}>
                  {shown.length} row{shown.length === 1 ? '' : 's'} · click a row’s name to see where its numbers come from
                </span>
                {rowTools}
              </div>
              {addRow && <div style={{ padding: '0 20px 16px' }}>{addRow}</div>}
              <div className="table-wrap">
                <table className="data rows-table">
                  <thead>
                    <tr>
                      <th scope="col" style={{ minWidth: 170 }}>
                        Item
                      </th>
                      {editsRows && <th scope="col">Quantity</th>}
                      <th scope="col" className="r">
                        Billable qty
                      </th>
                      <th scope="col" className="r">
                        Client rate
                      </th>
                      <th scope="col">Rate</th>
                      <th scope="col" className="r">
                        Revenue
                      </th>
                      {seesCosts && (
                        <th scope="col" className="r">
                          Cost
                        </th>
                      )}
                      {removesRows && (
                        <th scope="col">
                          <span className="visually-hidden">Remove</span>
                        </th>
                      )}
                    </tr>
                  </thead>
                  {rowGroups(shown).map((g) => (
                  <tbody key={g.shape}>
                    <tr className="group">
                      <th scope="colgroup" colSpan={8}>
                        {g.label} · {g.rows.length} row{g.rows.length === 1 ? '' : 's'}
                      </th>
                    </tr>
                    {g.rows.map((r) => (
                      <Fragment key={r.id}>
                      <tr className={selected?.id === r.id ? 'selected' : undefined}>
                        <td>
                          <button type="button" onClick={() => setPicked(selected?.id === r.id ? null : r.id)} aria-expanded={selected?.id === r.id} title="Where this row’s numbers come from" style={{ background: 'none', border: 0, padding: 0, textAlign: 'left', color: 'var(--ink)', fontSize: 13, minHeight: 32 }}>
                            <strong style={{ fontWeight: 600 }}>{r.description || r.code}</strong>
                            <span className="sub">
                              {[r.code, r.itemDiscipline, r.shape === 'labor' ? rowPlace(r) : '', shiftNote(dayRates, r.shiftId) ? `${shiftNote(dayRates, r.shiftId)} shift` : ''].filter(Boolean).join(' · ')}
                            </span>
                          </button>
                          {!r.inCatalog && (
                            <span className="chip risk" title="This row’s code matched nothing in the catalog, so it has no price. Give it an item to price it.">
                              Not in the catalog
                            </span>
                          )}
                          {editsRows &&
                            (!r.inCatalog || retargeting === r.id ? (
                              <ItemSelect row={{ ...r, lineId: line.id }} programId={programId} onDone={() => setRetargeting(null)} />
                            ) : (
                              <button type="button" className="link-button small" onClick={() => setRetargeting(r.id)}>
                                Change item
                              </button>
                            ))}
                        </td>
                        {editsRows && (
                          <td>
                            <div className="row-entry">
                            {r.daily && r.shape !== 'quantity' ? (
                              <span style={{ fontSize: 12, color: 'var(--ink-3)' }} title="This row is planned day by day. Change its days on the venue plan.">
                                {quantityText(r)}
                                <span className="sub">Planned by day on the venue plan</span>
                              </span>
                            ) : (
                            <div className="qty">
                              {SHAPE_FIELDS[r.shape].map((f, i) => (
                                <span key={f} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                  {i > 0 && <span aria-hidden="true">×</span>}
                                  <QtyInput row={{ ...r, lineId: line.id }} field={f} label={f === 'quantity' ? r.unit || 'qty' : f} step={1} programId={programId} disabled={false} compact />
                                </span>
                              ))}
                            </div>
                            )}
                            {r.shape === 'labor' && <ShiftSelect row={{ ...r, lineId: line.id }} programId={programId} disabled={locked} />}
                            {/* With no window the phase has its own picker just below, so the window picker does not repeat it. */}
                            {r.shape === 'labor' && <WindowSelect row={{ ...r, lineId: line.id, phase: r.windowId ? r.phase : '' }} windows={venueWindows} programId={programId} disabled={locked} />}
                            {r.shape === 'labor' && !r.windowId && <PhaseSelect row={{ ...r, lineId: line.id }} programId={programId} disabled={locked} />}
                            </div>
                          </td>
                        )}
                        <td className="r">{number(r.billableQuantity, 2)}</td>
                        <td className="r">{money(r.clientRate, cur, { compact: false })}</td>
                        <td>
                          <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>
                {rateStatusLabel(r.clientStatus)}
                          </span>
                        </td>
                        <td className="r" style={{ fontWeight: 600 }}>
                          {money(r.revenue, cur)}
                          {line.revision && r.approvedRevenue !== undefined && (
                            <span className="sub" style={{ fontWeight: 400 }}>
                              {r.approvedRevenue === null ? 'new in this revision' : Math.abs(r.approvedRevenue - r.revenue) < 0.005 ? 'as approved' : `approved ${money(r.approvedRevenue, cur)}`}
                            </span>
                          )}
                        </td>
                        {seesCosts && <td className="r">{money(r.cost ?? 0, cur)}</td>}
                        {removesRows && (
                          <td>
                            <button type="button" className="icon-btn" aria-label={`Remove ${r.description || r.code}`} title="Remove row" onClick={() => void removal.guard(() => setRemoving(r.id))}>
                              ×
                            </button>
                          </td>
                        )}
                      </tr>
                      {selected?.id === r.id && (
                        <tr className="detail-row">
                          <td colSpan={8}>
                            <Trace r={r} currency={cur} seesCosts={seesCosts} bands={program!.bands} programId={programId} lineId={line.id} canEdit={editsRows} />
                          </td>
                        </tr>
                      )}
                      {removing === r.id && (
                        <tr>
                          <td colSpan={8}>
                            <UnsavedScope scope={removal.scope}>
                              <DeleteWithReason what="this row" path={`${rowsPath}/${r.id}`} version={r.version} onCancel={() => setRemoving(null)} onDone={() => setRemoving(null)} />
                            </UnsavedScope>
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    ))}
                  </tbody>
                  ))}
                </table>
              </div>
            </div>
        </>
      )}
      {seesCosts && line.model === 'Rate card' && (
        <SupplierAssignments scope={{ kind: 'line', lineId: line.id, lineCode: line.code, venueId: line.venueId, venueName: line.venue }} notes={line.orderNotes} />
      )}
      </>
      )}
    </>
  );
}

function Row({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

function Trace({ r, currency, seesCosts, bands, programId, lineId, canEdit }: { r: LineRow & { version: number }; currency: string; seesCosts: boolean; bands: NonNullable<ReturnType<typeof useProgram>['program']>['bands']; programId: string; lineId: string; canEdit: boolean }) {
  const days = useDayRates(programId);
  const qc = useQueryClient();
  // An uplift typed on a row is no longer entered: uplifts come from day types and shifts. One a row still has can only be cleared.
  const clearUplift = useMutation({
    mutationFn: () => api(`/programs/${programId}/lines/${lineId}/rows/${r.id}`, { method: 'PATCH', body: { uplift: 0, version: r.version } }),
    onSuccess: () => Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });
  const qBand = bands.quantity.find((b) => b.tier === r.tier);
  const rBand = bands.clientRate.find((b) => b.tier === r.clientStatus);
  const band = (b?: { low: number; high: number }) => (b ? `${pct(b.low, 0, { sign: true })} / ${pct(b.high, 0, { sign: true })}` : 'no band');
  const m = (v: number) => money(v, currency, { compact: false });
  return (
    <section aria-label={`Where the numbers for ${r.description || r.code} come from`} className="row-trace">
      <span className="small">Where this number comes from</span>
      <ol className="trace across">
        <li>
          <span className="step" aria-hidden="true">
            1
          </span>
          <div>
            <strong style={{ fontWeight: 600 }}>
              Quantity: {quantityText(r)} = {number(r.billableQuantity, 2)} billable
            </strong>
            <br />
            <span className="muted">
              The line is at {r.tier} (band {band(qBand)}){r.shape === 'labor' && r.billable === false ? ' · not billable' : ''}
              {r.shape === 'labor' && r.uplift ? ` · uplift ${pct(r.uplift, 0)} typed on this row earlier` : ''}
            </span>
            {r.shape === 'labor' && !!r.uplift && canEdit && (
              <>
                <br />
                <button type="button" className="link-button small" disabled={clearUplift.isPending} onClick={() => clearUplift.mutate()} title="Uplifts now come from day types and shifts. Clearing this one reprices the row without it.">
                  Clear the uplift
                </button>
                {clearUplift.error ? <ErrorBox error={clearUplift.error} /> : null}
              </>
            )}
          </div>
        </li>
        <li>
          <span className="step" aria-hidden="true">
            2
          </span>
          <div>
            <strong style={{ fontWeight: 600 }}>
              Client rate: {m(r.clientRate)} per {r.rental ? 'unit-day' : r.unit || 'unit'}
              {r.dayMix || r.rental ? ' on average' : ''}
            </strong>
            <br />
            <span className="muted">
              {r.code} on the client rate card · {rateStatusLabel(r.clientStatus, 'no rate yet')} (band {band(rBand)})
              {shiftNote(days.data?.dayRates, r.shiftId) ? ` · ${shiftNote(days.data?.dayRates, r.shiftId)} shift` : ''}
            </span>
            {r.dayMix && (
              <table className="data compact day-mix">
                <tbody>
                  {r.dayMix.map((d) => (
                    <tr key={d.dayType}>
                      <td>{dayTypeName(days.data?.dayRates, d.dayType)}</td>
                      <td className="r">{number(d.quantity, 2)} crew-days</td>
                      <td className="r">× {m(d.clientRate)}</td>
                      {seesCosts && d.costRate !== undefined && <td className="r muted">cost {m(d.costRate)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {r.rental && (
              <ul className="plain-list rental-trace" aria-label="Hire periods">
                <li>
                  Client: {mixWords(r.rental.client.mix) || 'no periods'} = {m(r.rental.client.hire)}
                  {r.rental.client.charges ? `, plus ${m(r.rental.client.charges)} drop-off and pick-up` : ''}
                </li>
                {seesCosts && r.rental.cost && (
                  <li className="muted">
                    Supplier: {mixWords(r.rental.cost.mix) || 'no periods'} = {m(r.rental.cost.hire)}
                    {r.rental.cost.charges ? `, plus ${m(r.rental.cost.charges)} drop-off and pick-up` : ''}
                  </li>
                )}
              </ul>
            )}
          </div>
        </li>
        <li>
          <span className="step" aria-hidden="true">
            3
          </span>
          <div>
            <strong style={{ fontWeight: 600 }}>Revenue: {m(r.revenue)}</strong>
            <br />
            <span className="muted">
              Range {m(r.downsideRevenue)} to {m(r.upsideRevenue)} from the two bands
            </span>
          </div>
        </li>
        {seesCosts && (
          <li>
            <span className="step" aria-hidden="true">
              4
            </span>
            <div>
              <strong style={{ fontWeight: 600 }}>
                Cost: {m(r.cost ?? 0)} at {m(r.costRate ?? 0)} per {r.unit || 'unit'}
              </strong>
              <br />
              <span className="muted">
                Supplier basis {r.supplierBasis || 'none'}
                {r.check && r.check !== 'OK' ? ` · check: ${r.check}` : ''}
                {costedFromText(r.suppliers, r.costedVia) && (
                  <>
                    <br />
                    {costedFromText(r.suppliers, r.costedVia)}
                  </>
                )}
                {r.supplyFlag && (
                  <>
                    <br />
                    <span className="chip risk">{r.supplyFlag}</span>
                  </>
                )}
              </span>
            </div>
          </li>
        )}
      </ol>
      {r.note && <div className="callout">{r.note}</div>}
    </section>
  );
}
