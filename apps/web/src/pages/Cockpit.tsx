// The cockpit: where the program is, and how sure we are (RPT-01 to RPT-05).

import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import type { Cockpit, FirmnessKey } from '../api';
import { PhasingChart } from '../components/PhasingChart';
import { BridgeChart } from '../components/BridgeChart';
import { PreviewToggle, useProgram } from '../components/Shell';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { COST_FIRMNESS, FIRMNESS, firmnessShares, shares } from '../firmness';
import { date, money, monthRange, pct } from '../format';
import { useCockpit } from '../queries';
import { rangePositions } from '../scale';

export function CockpitPage() {
  const { programId, preview, program } = useProgram();
  const active = useCockpit(programId, false);
  const previewed = useCockpit(programId, true);
  const q = preview ? previewed : active;
  const c = q.data;
  const proposals = (active.data?.proposals.assumptions ?? 0) + (active.data?.proposals.clientRates ?? 0);
  const cur = program?.currency ?? 'USD';

  return (
    <>
      <header className="page-head">
        <div>
          <span className="eyebrow">
            {program?.name} · as of {program ? date(program.asOfDate) : ''}
          </span>
          <h1>Where we are, and how sure we are</h1>
        </div>
        <div className="actions">
          <PreviewToggle proposals={proposals} />
          <button type="button" className="btn" disabled title="Snapshots arrive in the next milestone">
            Take snapshot
          </button>
        </div>
      </header>
      {q.error ? <ErrorBox error={q.error} /> : null}
      {!c ? (
        <Skeletons />
      ) : (
        <CockpitBody c={c} base={preview ? active.data : undefined} currency={cur} programId={programId} preview={preview} proposals={proposals} />
      )}
    </>
  );
}

function CockpitBody({ c, base, currency, programId, preview, proposals }: { c: Cockpit; base?: Cockpit; currency: string; programId: string; preview: boolean; proposals: number }) {
  const { can } = useProgram();
  const m = (v: number, sign = false) => money(v, currency, { sign });
  const k = c.kpis;
  const timeline = c.phasing.timeline ?? c.phasing;
  const vs = (now: number, was: number | undefined, fmt: (v: number) => string) => (base && was !== undefined && Math.abs(now - was) > 0.5 ? `${fmt(now - was)} vs adopted` : null);
  const exp = c.atCompletion.expected;

  return (
    <>
      <section aria-label="Headline numbers" className="grid-4">
        <Kpi label="Revenue EAC" value={m(k.revenueEac)} note={vs(k.revenueEac, base?.kpis.revenueEac, (v) => m(v, true)) ?? `${pct(k.pctRevenueRateCard, 0)} priced from rate cards`} delta={!!base} />
        <Kpi
          label="Gross profit"
          value={m(k.grossProfit)}
          note={`${pct(k.gpPct)} margin · ${vs(k.grossProfit, base?.kpis.grossProfit, (v) => m(v, true)) ?? `cost EAC ${m(k.costEac)}`}`}
          delta={!!base}
        />
        <Kpi label="Risk-adjusted GP %" value={pct(k.riskAdjustedGpPct)} note="After open risk and management reserve" />
        <Kpi label="Downside GP %" value={pct(k.downsideGpPct)} note={`${pct(k.pctCostCommitted, 0)} of cost committed`} />
      </section>

      <section className="grid-3">
        <FirmnessCard c={c} currency={currency} programId={programId} preview={preview} />
        <div className="card">
          <h2>Gross profit range</h2>
          <GpRange down={c.atCompletion.downside.grossProfit} expected={exp.grossProfit} up={c.atCompletion.upside.grossProfit} currency={currency} />
          <div className="pairs">
            <div className="pair">
              <span>Gross profit</span>
              <span className="num" style={{ fontWeight: 600 }}>
                {m(exp.grossProfit)}
              </span>
            </div>
            <div className="pair">
              <span>Open risk exposure</span>
              <span className="num">{m(-exp.openRisk)}</span>
            </div>
            <div className="pair">
              <span>Management reserve ({pct(c.managementReservePct, 0)})</span>
              <span className="num">{m(-exp.managementReserve)}</span>
            </div>
            <div className="pair total">
              <span>Risk-adjusted GP</span>
              <span className="num">{m(exp.riskAdjustedGp)}</span>
            </div>
          </div>
          <p className="small">Downside applies each tier's low band to quantities and rates; upside applies the high band. Softer tiers widen the range.</p>
        </div>
      </section>

      <section className="grid-3">
        <div className="card flush span-2">
          <div className="card-head">
            <h2>By venue</h2>
            <span className="hint">Click a venue to see its lines</span>
          </div>
          <BreakdownTable
            rows={c.venues.map((v) => ({
              key: v.id,
              name: v.name,
              sub: v.id === 'team' ? `Team plan, ${v.workstreams?.length ?? v.lines} workstream${(v.workstreams?.length ?? v.lines) === 1 ? '' : 's'}` : v.isShared ? 'Program-wide lines' : v.cluster,
              b: v,
              link: { venue: v.id },
              children: v.workstreams?.map((w) => ({ key: `${v.id}:${w.name}`, name: w.name || 'Unassigned', b: w })),
            }))}
            currency={currency}
            programId={programId}
            preview={preview}
            nameLabel="Venue"
          />
        </div>
        <Attention c={c} programId={programId} preview={preview} proposals={proposals} currency={currency} base={base} />
      </section>

      <section className="grid-3">
        <div className="card span-2">
          <div className="card-head">
            <h2>Monthly phasing</h2>
            <span className="hint">Revenue and cost EAC spread across each line's months</span>
          </div>
          <PhasingChart
            months={timeline.months}
            revenue={timeline.revenue}
            cost={timeline.cost}
            currency={currency}
            period={c.phasing.months.length ? { start: c.phasing.months[0]!, end: c.phasing.months[c.phasing.months.length - 1]! } : undefined}
          />
          {Math.abs(timeline.unphasedRevenue) + Math.abs(timeline.unphasedCost) > 0.5 && (
            <p className="small">
              {m(timeline.unphasedRevenue)} revenue and {m(timeline.unphasedCost)} cost sit on lines without months.
            </p>
          )}
        </div>
        <CostFirmness c={c} currency={currency} />
      </section>

      <BridgeCard c={c} programId={programId} currency={currency} canTake={can('snapshots.take')} />

      <section className="card flush">
        <div className="card-head">
          <h2>By workstream</h2>
          <span className="hint">Click a workstream to see its lines</span>
        </div>
        <BreakdownTable
          rows={c.workstreams.map((w) => ({ key: w.name, name: w.name || 'Unassigned', b: w, link: { workstream: w.name } }))}
          currency={currency}
          programId={programId}
          preview={preview}
          nameLabel="Workstream"
        />
      </section>
    </>
  );
}

function FirmnessCard({ c, currency, programId, preview }: { c: Cockpit; currency: string; programId: string; preview: boolean }) {
  const pursuit = c.stage === 'Pursuit';
  const [sel, setSel] = useState<FirmnessKey>(pursuit ? 'allowance' : 'approved');
  const share = firmnessShares(c.firmness);
  const total = FIRMNESS.reduce((s, t) => s + c.firmness[t.key], 0);
  const picked = FIRMNESS.find((t) => t.key === sel)!;
  return (
    <div className="card span-2">
      <div className="card-head">
        <h2>How firm is revenue EAC?</h2>
        <span className="hint">Click a band to see what is in it</span>
      </div>
      {pursuit && (
        <p className="hint" role="note" style={{ margin: '0 0 8px' }}>
          This program is still a pursuit, so all revenue counts as an allowance whatever tier its lines are at. Move it to Awarded in{' '}
          <Link to="/p/$programId/settings" params={{ programId }}>
            Program settings
          </Link>{' '}
          once the client awards it.
        </p>
      )}
      <div className="bar" role="group" aria-label="Revenue EAC by firmness">
        {FIRMNESS.map((t) =>
          share[t.key] > 0 ? (
            <button key={t.key} type="button" aria-pressed={sel === t.key} aria-label={`${t.name} ${money(c.firmness[t.key], currency)}`} onClick={() => setSel(t.key)} style={{ width: `${share[t.key] * 100}%`, background: t.fill }} title={`${t.name}: ${money(c.firmness[t.key], currency)}`} />
          ) : null,
        )}
        {total <= 0 && <span style={{ flex: 1, background: 'var(--line-soft)' }} />}
      </div>
      <div className="tier-cards">
        {FIRMNESS.map((t) => (
          <button key={t.key} type="button" className="tier-card" aria-pressed={sel === t.key} onClick={() => setSel(t.key)}>
            <span className="tier-name">
              <span className="swatch" style={{ background: t.fill }} aria-hidden="true" />
              {t.name}
            </span>
            <span className="tier-amt">
              {money(c.firmness[t.key], currency)} <span>{pct(share[t.key], 0)}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="callout">
        <strong style={{ fontWeight: 600 }}>{picked.name}:</strong> {picked.detail}{' '}
        <Link to="/p/$programId/lines" params={{ programId }} search={preview ? { preview: true } : {}}>
          See the lines
        </Link>
      </div>
    </div>
  );
}

function GpRange({ down, expected, up, currency }: { down: number; expected: number; up: number; currency: string }) {
  const p = rangePositions(down, expected, up);
  const at = (v: number) => `${v * 100}%`;
  return (
    <div className="range" role="img" aria-label={`Gross profit ${money(expected, currency)}, downside ${money(down, currency)}, upside ${money(up, currency)}`}>
      <div className="range-axis" aria-hidden="true" />
      <div className="range-span" aria-hidden="true" style={{ left: at(p.down), width: at(p.up - p.down) }} />
      <div className="range-mid" aria-hidden="true" style={{ left: at(p.expected) }} />
      <span className="range-label" style={{ left: at(p.down), transform: 'translateX(-30%)', color: 'var(--risk-ink)' }}>
        {money(down, currency)}
      </span>
      <span className="range-label" style={{ left: at(p.expected), transform: 'translateX(-50%)', fontWeight: 700 }}>
        {money(expected, currency)}
      </span>
      <span className="range-label" style={{ left: at(p.up), transform: 'translateX(-70%)', color: 'var(--blue-900)' }}>
        {money(up, currency)}
      </span>
    </div>
  );
}

type BreakdownRow = {
  key: string;
  name: string;
  sub?: string;
  b: Cockpit['venues'][number] | Cockpit['workstreams'][number];
  link: { venue?: string; workstream?: string };
  /** Shown indented beneath the row; already counted in it, so not in the total. */
  children?: { key: string; name: string; b: Cockpit['workstreams'][number] }[];
};

function BreakdownTable({ rows, currency, programId, preview, nameLabel }: { rows: BreakdownRow[]; currency: string; programId: string; preview: boolean; nameLabel: string }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  if (!rows.length) return <div className="empty">No forecast lines yet.</div>;
  const total = rows.reduce((s, r) => ({ rev: s.rev + r.b.revenueEac, cost: s.cost + r.b.costEac }), { rev: 0, cost: 0 });
  const toggle = (key: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const figures = (b: BreakdownRow['b']) => {
    const s = firmnessShares(b.firmness);
    return (
      <>
        <td className="r">{money(b.revenueEac, currency)}</td>
        <td className="r">{money(b.costEac, currency)}</td>
        <td className="r">{pct(b.gpPct)}</td>
        <td>
          <div className="bar thin" role="img" aria-label={FIRMNESS.map((t) => `${t.name} ${pct(s[t.key], 0)}`).join(', ')}>
            {FIRMNESS.map((t) => (s[t.key] > 0 ? <span key={t.key} style={{ width: `${s[t.key] * 100}%`, background: t.fill }} title={`${t.name} ${pct(s[t.key], 0)}`} /> : null))}
          </div>
        </td>
      </>
    );
  };
  const search = (extra: Record<string, unknown>) => ({ ...extra, ...(preview ? { preview: true } : {}) });
  return (
    <div className="table-wrap">
      <table className="data" style={{ minWidth: 640 }}>
        <thead>
          <tr>
            <th scope="col">{nameLabel}</th>
            <th scope="col" className="r">
              Revenue EAC
            </th>
            <th scope="col" className="r">
              Cost EAC
            </th>
            <th scope="col" className="r">
              GP %
            </th>
            <th scope="col">Firmness</th>
          </tr>
        </thead>
        <tbody>
          {rows.flatMap((r) => {
            const kids = r.children ?? [];
            const open = kids.length > 0 && !collapsed.has(r.key);
            const parent = (
              <tr key={r.key}>
                <td>
                  <span style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                    {kids.length > 0 && (
                      <button type="button" className="disclosure" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${r.name} workstreams`} onClick={() => toggle(r.key)}>
                        {open ? '▾' : '▸'}
                      </button>
                    )}
                    <span>
                      {r.link.venue === 'team' ? (
                        <Link className="row-link" to="/p/$programId/team" params={{ programId }} search={search({})}>
                          {r.name}
                        </Link>
                      ) : (
                        <Link className="row-link" to="/p/$programId/lines" params={{ programId }} search={search(r.link)}>
                          {r.name}
                        </Link>
                      )}
                      <span className="sub">{r.sub || `${r.b.lines} line${r.b.lines === 1 ? '' : 's'}`}</span>
                    </span>
                  </span>
                </td>
                {figures(r.b)}
              </tr>
            );
            if (!open) return [parent];
            return [
              parent,
              ...kids.map((k) => (
                <tr key={k.key} className="child-row">
                  <td style={{ paddingLeft: 40 }}>
                    {r.link.venue === 'team' ? (
                      <Link className="row-link" to="/p/$programId/team" params={{ programId }} search={search({})}>
                        {k.name}
                      </Link>
                    ) : (
                      k.name
                    )}
                  </td>
                  {figures(k.b)}
                </tr>
              )),
            ];
          })}
        </tbody>
        <tfoot>
          <tr>
            <td>Total</td>
            <td className="r">{money(total.rev, currency)}</td>
            <td className="r">{money(total.cost, currency)}</td>
            <td className="r">{pct(total.rev ? (total.rev - total.cost) / total.rev : 0)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function Attention({ c, programId, preview, proposals, currency, base }: { c: Cockpit; programId: string; preview: boolean; proposals: number; currency: string; base?: Cockpit }) {
  const a = c.attention;
  const items: { tone: 'risk' | 'warn'; text: React.ReactNode; to?: 'lines' | 'assumptions' | 'team' | 'rates' | 'assignments' | 'phasing' | 'venues' }[] = [];
  if (proposals > 0) {
    items.push({
      tone: 'risk',
      to: 'assumptions',
      text: (
        <>
          <strong>
            {proposals} proposed change{proposals === 1 ? '' : 's'}
          </strong>{' '}
          waiting for adoption
          {base ? (
            <>
              , worth <span style={{ whiteSpace: 'nowrap' }}>{money(c.kpis.grossProfit - base.kpis.grossProfit, currency, { sign: true })} GP</span>
            </>
          ) : null}
        </>
      ),
    });
  }
  if (a.itemsOnFallback > 0)
    items.push({
      tone: 'risk',
      to: 'rates',
      text: (
        <>
          <strong>
            {a.itemsOnFallback} rate-card item{a.itemsOnFallback === 1 ? '' : 's'}
          </strong>{' '}
          in the forecast still costed on an estimated cost margin
        </>
      ),
    });
  // Up to three item codes, then how many more.
  const codes = (list: string[]) => (list.length > 3 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.join(', '));
  const count = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const unassigned = a.suppliersUnassigned ?? [];
  if (unassigned.length > 0)
    items.push({
      tone: 'risk',
      to: 'assignments',
      text: (
        <>
          <strong>{count(unassigned.length, 'item has', 'items have')}</strong> several supplier quotes and no supplier assigned ({codes(unassigned)}): costed at the dearest quote until someone is
        </>
      ),
    });
  const unquoted = a.suppliersWithoutQuote ?? [];
  if (unquoted.length > 0)
    items.push({
      tone: 'risk',
      to: 'assignments',
      text: (
        <>
          <strong>{count(unquoted.length, 'item is', 'items are')}</strong> assigned to a supplier with no quote for {unquoted.length === 1 ? 'it' : 'them'} ({codes(unquoted)}): costed from the estimated cost margin
        </>
      ),
    });
  if (a.linesFlagged > 0) items.push({ tone: 'risk', to: 'lines', text: <><strong>{a.linesFlagged} lines</strong> flagged by model checks{a.flaggedLines[0] ? ` (e.g. ${a.flaggedLines[0].code}: ${a.flaggedLines[0].check})` : ''}</> });
  if (a.teamWithoutPay)
    items.push({
      tone: 'risk',
      to: 'team',
      text: (
        <>
          <strong>
            {a.teamWithoutPay} team position{a.teamWithoutPay === 1 ? '' : 's'}
          </strong>{' '}
          {a.teamWithoutPay === 1 ? 'has' : 'have'} revenue but no salary
          {a.teamEstimatedCost ? <>, so {money(a.teamEstimatedCost, currency)} of cost is estimated from rate-card margins</> : <>, so their cost is zero</>}
        </>
      ),
    });
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  if (a.expenseOverPlan)
    items.push({ tone: 'risk', to: 'lines', text: <><strong>{n(a.expenseOverPlan, 'expense line', 'expense lines')}</strong> committed above plan: raise the cost rows or check the POs</> });
  if (a.expenseNoRows) items.push({ tone: 'warn', to: 'lines', text: <><strong>{n(a.expenseNoRows, 'expense line', 'expense lines')}</strong> with no cost rows yet</> });
  if (a.oneTimeHighOverrides)
    items.push({ tone: 'warn', to: 'team', text: <><strong>{n(a.oneTimeHighOverrides, 'one-time team cost', 'one-time team costs')}</strong> set to more than double the rule</> });
  if (a.oneTimeUnpaid)
    items.push({ tone: 'warn', to: 'team', text: <><strong>{n(a.oneTimeUnpaid, 'one-time team cost', 'one-time team costs')}</strong> with nothing paid recorded 3 months after the person started</> });
  if (a.venuesWithoutOwner) items.push({ tone: 'warn', to: 'venues', text: <><strong>{n(a.venuesWithoutOwner, 'venue', 'venues')}</strong> with no Venue Owner yet</> });
  if (a.rowsFlagged > 0) items.push({ tone: 'warn', to: 'lines', text: <><strong>{a.rowsFlagged} quantity rows</strong> could not be fully priced</> });
  if (a.overInvoicedPOs > 0) items.push({ tone: 'warn', text: <><strong>{a.overInvoicedPOs} purchase orders</strong> invoiced beyond their value</> });
  if (a.linesInvoicedAboveRevenue > 0)
    items.push({ tone: 'warn', to: 'lines', text: <><strong>{n(a.linesInvoicedAboveRevenue, 'line has', 'lines have')}</strong> client invoices adding up to more than the line’s revenue: the extra is not counted</> });
  if (a.estimatesNotReady)
    items.push({ tone: 'warn', to: 'lines', text: <><strong>{n(a.estimatesNotReady, 'line has', 'lines have')}</strong> quantities that are not in the forecast yet: mark the estimate ready when they are</> });
  if (a.revisionsOpen)
    items.push({ tone: 'warn', to: 'lines', text: <><strong>{n(a.revisionsOpen, 'approved line is', 'approved lines are')}</strong> being revised: the approved figure counts until the client approves the change</> });
  if (Math.abs(a.unphasedEac) > 0.5)
    items.push({
      tone: 'warn',
      to: 'phasing',
      text: a.phasingPeriod ? (
        <>
          <strong>{money(a.unphasedEac, currency)}</strong> of revenue and cost falls outside the phasing period ({monthRange(a.phasingPeriod.start, a.phasingPeriod.end)}) or on lines with no months
        </>
      ) : (
        <>
          <strong>{money(a.unphasedEac, currency)}</strong> of EAC is not phased into months
        </>
      ),
    });

  return (
    <div className="card">
      <h2>Needs attention</h2>
      {items.length === 0 ? (
        <div className="attention">
          <span className="dot ok" aria-hidden="true" />
          <span>Nothing flagged. Every line passes the model checks.</span>
        </div>
      ) : (
        items.map((it, i) =>
          it.to === 'rates' ? (
            <Link key={i} className="attention" to="/p/$programId/rates" params={{ programId }} search={{ ...(preview ? { preview: true } : {}), tab: 'catalog', items: (a.fallbackItems ?? []).join(',') || undefined }}>
              <span className={`dot${it.tone === 'warn' ? ' warn' : ''}`} aria-hidden="true" />
              <span>{it.text}</span>
            </Link>
          ) : it.to === 'assignments' ? (
            <Link key={i} className="attention" to="/p/$programId/rates" params={{ programId }} search={{ ...(preview ? { preview: true } : {}), tab: 'assignments' }}>
              <span className={`dot${it.tone === 'warn' ? ' warn' : ''}`} aria-hidden="true" />
              <span>{it.text}</span>
            </Link>
          ) : it.to === 'venues' ? (
            <Link key={i} className="attention" to="/p/$programId/setup" params={{ programId }} search={{ ...(preview ? { preview: true } : {}), tab: 'venues' }}>
              <span className={`dot${it.tone === 'warn' ? ' warn' : ''}`} aria-hidden="true" />
              <span>{it.text}</span>
            </Link>
          ) : it.to === 'phasing' ? (
            <Link key={i} className="attention" to="/p/$programId/setup" params={{ programId }} search={{ ...(preview ? { preview: true } : {}), tab: 'tiers' }}>
              <span className={`dot${it.tone === 'warn' ? ' warn' : ''}`} aria-hidden="true" />
              <span>{it.text}</span>
            </Link>
          ) : it.to ? (
            <Link key={i} className="attention" to={it.to === 'assumptions' ? '/p/$programId/assumptions' : it.to === 'team' ? '/p/$programId/team' : '/p/$programId/lines'} params={{ programId }} search={preview ? { preview: true } : {}}>
              <span className={`dot${it.tone === 'warn' ? ' warn' : ''}`} aria-hidden="true" />
              <span>{it.text}</span>
            </Link>
          ) : (
            <div key={i} className="attention">
              <span className={`dot${it.tone === 'warn' ? ' warn' : ''}`} aria-hidden="true" />
              <span>{it.text}</span>
            </div>
          ),
        )
      )}
    </div>
  );
}

function CostFirmness({ c, currency }: { c: Cockpit; currency: string }) {
  const keys = COST_FIRMNESS.map((t) => t.key);
  const s = shares(c.costLadder, keys);
  return (
    <div className="card">
      <h2>How firm is cost EAC?</h2>
      <div className="bar" style={{ height: 28 }} role="img" aria-label={COST_FIRMNESS.map((t) => `${t.name} ${money(c.costLadder[t.key], currency)}`).join(', ')}>
        {COST_FIRMNESS.map((t) => (s[t.key] > 0 ? <span key={t.key} style={{ width: `${s[t.key] * 100}%`, background: t.fill }} title={`${t.name}: ${money(c.costLadder[t.key], currency)}`} /> : null))}
      </div>
      <div className="pairs">
        {COST_FIRMNESS.map((t) => (
          <div className="pair" key={t.key}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span className="swatch" style={{ background: t.fill }} aria-hidden="true" />
              {t.name}
            </span>
            <span className="num">
              {money(c.costLadder[t.key], currency)} <span className="muted">{pct(s[t.key], 0)}</span>
            </span>
          </div>
        ))}
      </div>
      <p className="small">Invoiced and open POs are committed. Signed and quoted supplier rates price the rest; an item’s estimated cost margin fills gaps with no supplier rate.</p>
    </div>
  );
}

function BridgeCard({ c, programId, currency, canTake }: { c: Cockpit; programId: string; currency: string; canTake: boolean }) {
  if (!c.bridge)
    return (
      <section className="card">
        <div className="card-head">
          <h2>Gross-profit bridge</h2>
          <Link to="/p/$programId/snapshots" params={{ programId }}>
            Snapshots
          </Link>
        </div>
        <p className="small">No snapshot yet. The bridge shows how gross profit moved since the last snapshot; one is taken after each month end{canTake ? ', or you can take one now' : ''}.</p>
      </section>
    );
  return (
    <section className="card">
      <div className="card-head">
        <h2>Gross-profit bridge since {c.bridge.since.label}</h2>
        <Link to="/p/$programId/snapshots" params={{ programId }} search={{ from: c.bridge.since.id }}>
          Compare snapshots
        </Link>
      </div>
      <BridgeChart bridge={c.bridge} from={c.bridge.since.label} to={c.set === 'preview' ? 'Now (preview)' : 'Now'} currency={currency} />
    </section>
  );
}
