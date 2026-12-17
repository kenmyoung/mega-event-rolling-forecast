// Imports: upload a rate card or a finance-system export, map its columns,
// preview the load log and every change, then commit as one recorded change.
// Nothing is written until commit. The import being worked on lives in the
// URL (?import=…) so it survives a reload and can be shared.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { UnsavedNote, useUnsavedChanges } from '../components/Unsaved';
import { useEffect, useId, useMemo, useState } from 'react';
import { api, ApiError, upload, type ImportDetail, type ImportKind, type ImportSummary, type LogEntry, type RecordField, type RecordMapping, type SheetInfo, type AssumptionRow } from '../api';
import { useProgram } from '../components/Shell';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, number } from '../format';
import { rentalSummary } from '../rental-view';
import { missingFields, recordPreviewBody, startingMapping } from '../import-mapping';
import { guessedPicks, headingsAt, initialPicker, marginChoices, previewBody, roleFor, samplesAt, setPick, supplierOnly, type PickerState } from '../rate-card-picker';
import { CLIENT_AGREEMENTS, COLUMN_ROLE_LABELS, LIST_LABELS, picksProblems, PRICING_TEMPLATES, type PricingTemplate, type ColumnPick, type ColumnRole, type DayTypeRef, type RoleKind, type SheetPicks } from '@rolling-forecast/domain';
import { FORECAST_KEYS, useReference } from '../queries';
import { pickerValues } from '../lists-view';
import { importsRoute } from '../router';

export const KIND_LABELS: Record<ImportKind, string> = {
  rate_card: 'Rate card',
  purchase_orders: 'Purchase orders',
  supplier_invoices: 'Supplier invoices',
  client_commitments: 'Client invoices',
  expense_rows: 'Expense line cost rows',
  one_time_costs: 'One-time team costs',
};
/** Who may run each kind, as the server checks it. */
export const mayImport = (k: ImportKind, can: (c: string) => boolean) =>
  k === 'rate_card'
    ? can('catalog.manage')
    : k === 'expense_rows'
      ? can('lines.manage') && can('costs.view')
      : k === 'one_time_costs'
        ? can('team.staff') && can('pay.view')
        : can('commitments.manage') && can('costs.view');
const STATUS_CHIP: Record<string, string> = { uploaded: '', previewed: 'blue', committed: 'good', discarded: '' };
const STATUS_LABEL: Record<string, string> = { uploaded: 'Uploaded', previewed: 'Previewed', committed: 'Committed', discarded: 'Discarded' };
const FIELD_LABELS: Record<string, string> = {
  poNumber: 'PO number',
  invoiceNumber: 'Invoice number',
  reference: 'Invoice number',
  line: 'Forecast line code',
  workstream: 'Workstream (its team, instead of a line)',
  position: 'Position code (when the name is on more than one)',
  amount: 'Amount',
  supplier: 'Supplier',
  status: 'Status',
  sellValueCovered: 'Revenue covered',
  issuedOn: 'Issued on',
  invoicedOn: 'Invoiced on',
  date: 'Date',
  note: 'Note',
  description: 'Description',
  quantity: 'Quantity',
  unit: 'Unit',
  unitCost: 'Unit cost',
  basis: 'Basis (Estimate, Quoted or Signed)',
  month: 'Month (YYYY-MM)',
  person: 'Person (name as on the team plan)',
  rule: 'One-time cost (rule name)',
  override: "Amount for this person (blank = the rule's)",
  actual: 'Amount paid',
  actualMonth: 'Month paid (YYYY-MM)',
};
const label = (f: string) => FIELD_LABELS[f] ?? f;
/** A record's money value: its amount, what was paid, a person's own amount, or quantity × unit cost. */
const recordAmount = (f: Record<string, unknown>) =>
  (f.amount ?? f.actual ?? f.override ?? (f.unitCost !== undefined && f.unitCost !== null ? Number(f.quantity ?? 1) * Number(f.unitCost) : null)) as string | number | null;

/** Keys to refresh after a commit: rates change prices, records change commitments. */
const AFTER_COMMIT = [...FORECAST_KEYS, 'imports', 'import', 'catalog', 'contingency'];

export function ImportsPage() {
  const { programId, can } = useProgram();
  const { import: importId } = importsRoute.useSearch();
  const kinds = (Object.keys(KIND_LABELS) as ImportKind[]).filter((k) => mayImport(k, can as (c: string) => boolean));
  const list = useQuery({ queryKey: ['imports', programId], queryFn: () => api<ImportSummary[]>(`/programs/${programId}/imports`), enabled: kinds.length > 0 });

  return (
    <>
      <header className="page-head">
        <div>
          <nav aria-label="Breadcrumb" className="breadcrumb">
            <Link to="/p/$programId/imports" params={{ programId }} search={{}}>
              Imports
            </Link>
            {importId && (
              <>
                <span aria-hidden="true">/</span>
                <span>{list.data?.find((i) => i.id === importId)?.fileName ?? 'Import'}</span>
              </>
            )}
          </nav>
          <h1>Imports</h1>
          <p className="sub">Upload a file, check its columns, preview what will change, then commit. Nothing changes until you commit.</p>
        </div>
      </header>
      {!kinds.length ? (
        <ErrorBox error={new ApiError(403, '')} />
      ) : importId ? (
        <Workspace key={importId} programId={programId} importId={importId} />
      ) : (
        <>
          <NewImport programId={programId} kinds={kinds} />
          <History programId={programId} rows={list.data} error={list.error} />
        </>
      )}
    </>
  );
}

// -------------------------------------------------------------------- upload

function NewImport({ programId, kinds }: { programId: string; kinds: ImportKind[] }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [kind, setKind] = useState<ImportKind>(kinds[0]!);
  const [file, setFile] = useState<File | null>(null);
  const ids = { kind: useId(), file: useId() };
  const send = useMutation({
    mutationFn: () => {
      const name = encodeURIComponent(file!.name);
      const path = kind === 'rate_card' ? `/programs/${programId}/imports/rate-card?fileName=${name}` : `/programs/${programId}/imports/records?kind=${kind}&fileName=${name}`;
      return upload<ImportSummary>(path, file!);
    },
    onSuccess: async (row) => {
      await qc.invalidateQueries({ queryKey: ['imports', programId] });
      await navigate({ to: '/p/$programId/imports', params: { programId }, search: { import: row.id }, ignoreBlocker: true });
    },
  });
  const csvOk = kind !== 'rate_card';
  return (
    <section className="card" aria-label="New import">
      <div className="card-head">
        <h2>New import</h2>
        <span className="hint">{csvOk ? 'Excel (.xlsx) or CSV, up to 25 MB' : 'Excel (.xlsx), up to 25 MB'}</span>
      </div>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (file) send.mutate();
        }}
      >
        <div className="form-field">
          <label htmlFor={ids.kind}>What is in the file</label>
          <select id={ids.kind} value={kind} onChange={(e) => setKind(e.target.value as ImportKind)}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field wide">
          <label htmlFor={ids.file}>File</label>
          <input id={ids.file} type="file" accept={csvOk ? '.xlsx,.csv' : '.xlsx'} onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ paddingTop: 6 }} />
        </div>
        <div className="form-check">
          <button type="submit" className="btn primary small" disabled={!file || send.isPending}>
            {send.isPending ? 'Reading…' : 'Upload'}
          </button>
        </div>
      </form>
      {kind === 'rate_card' && (
        <div className="templates">
          <span>Templates, ready to fill in and upload with no mapping:</span>
          {PRICING_TEMPLATES.map((m) => (
            <a key={m} className="btn small" href={`/api/programs/${programId}/imports/rate-card-template?model=${m}`} download>
              {TEMPLATE_NAMES[m]}
            </a>
          ))}
        </div>
      )}
      {send.error && <ErrorBox error={send.error} />}
    </section>
  );
}

const TEMPLATE_NAMES: Record<PricingTemplate, string> = { labor: 'Labor rates', rental: 'Rental rates', unit: 'Unit prices' };

function summaryText(r: ImportSummary): string {
  if (!r.summary) return '–';
  const n = (k: string) => r.summary?.[k] ?? 0;
  if (r.kind === 'rate_card') {
    const rates = n('activeRates') + n('proposedRates');
    const parts = [n('newItems') && `${number(n('newItems'))} new items`, rates && `${number(rates)} client rates`, n('supplierRates') && `${number(n('supplierRates'))} supplier rates`];
    return parts.filter(Boolean).join(', ') || 'No changes';
  }
  const parts = [n('created') && `${number(n('created'))} new`, n('updated') && `${number(n('updated'))} updated`, n('unchanged') && `${number(n('unchanged'))} unchanged`];
  return parts.filter(Boolean).join(', ') || 'No changes';
}

function History({ programId, rows, error }: { programId: string; rows?: ImportSummary[]; error: unknown }) {
  if (error) return <ErrorBox error={error} />;
  if (!rows) return <Skeletons count={1} />;
  return (
    <section className="card" aria-label="Past imports">
      <div className="card-head">
        <h2>Imports</h2>
        <span className="hint">Last 100</span>
      </div>
      {!rows.length ? (
        <p className="empty">No imports yet.</p>
      ) : (
        <div className="table-wrap">
          <table className="data" style={{ minWidth: 720 }}>
            <thead>
              <tr>
                <th>Uploaded</th>
                <th>Type</th>
                <th>File</th>
                <th>Status</th>
                <th>Changes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{date(r.createdAt)}</td>
                  <td>{KIND_LABELS[r.kind]}</td>
                  <td>
                    <Link to="/p/$programId/imports" params={{ programId }} search={{ import: r.id }}>
                      {r.fileName}
                    </Link>
                  </td>
                  <td>
                    <span className={`chip ${STATUS_CHIP[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                  </td>
                  <td>{summaryText(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ----------------------------------------------------------------- workspace

function Workspace({ programId, importId }: { programId: string; importId: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { program } = useProgram();
  const cur = program?.currency ?? 'USD';
  const q = useQuery({ queryKey: ['import', programId, importId], queryFn: () => api<ImportDetail>(`/programs/${programId}/imports/${importId}`) });
  const [confirming, setConfirming] = useState(false);

  const setDetail = (d: ImportDetail) => qc.setQueryData(['import', programId, importId], (prev: ImportDetail | undefined) => ({ ...prev!, ...d }));
  const preview = useMutation({
    mutationFn: (body: unknown) => api<ImportDetail>(`/programs/${programId}/imports/${importId}/preview`, { method: 'POST', body }),
    onSuccess: async (d) => {
      setDetail(d);
      await qc.invalidateQueries({ queryKey: ['imports', programId] });
    },
  });
  const commit = useMutation({
    mutationFn: () => api<ImportSummary>(`/programs/${programId}/imports/${importId}/commit`, { method: 'POST', body: { version: q.data!.version } }),
    onSuccess: async () => {
      setConfirming(false);
      await Promise.all(AFTER_COMMIT.map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  const discard = useMutation({
    mutationFn: () => api<ImportSummary>(`/programs/${programId}/imports/${importId}/discard`, { method: 'POST' }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['imports', programId] });
      await navigate({ to: '/p/$programId/imports', params: { programId }, search: {}, ignoreBlocker: true });
    },
  });

  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Skeletons count={2} height={160} />;
  const d = q.data;
  const open = d.status === 'uploaded' || d.status === 'previewed';
  const errors = d.summary?.errors ?? 0;
  const step = d.status === 'committed' ? 3 : d.status === 'previewed' ? 2 : 1;

  return (
    <>
      <section className="card" aria-label="Import">
        <div className="card-head">
          <h2>
            {d.fileName} <span className={`chip ${STATUS_CHIP[d.status]}`}>{STATUS_LABEL[d.status]}</span>
          </h2>
          <span className="hint">
            {KIND_LABELS[d.kind]} · uploaded {date(d.createdAt)}
          </span>
        </div>
        <ol className="steps" aria-label="Progress">
          {['Upload', 'Map columns', 'Preview', 'Commit'].map((s, i) => (
            <li key={s} className={i < step || d.status === 'committed' ? 'done' : i === step ? 'current' : ''} aria-current={i === step && d.status !== 'committed' ? 'step' : undefined}>
              <span className="step-dot" aria-hidden="true">
                {i < step || d.status === 'committed' ? '✓' : i + 1}
              </span>
              {s}
            </li>
          ))}
        </ol>
        {d.status === 'committed' && (
          <p className="notice good" role="status">
            Committed. {d.kind === 'rate_card' ? 'The new rates are in the catalog; proposed rates wait on the Assumptions screen for adoption.' : 'The records are in place and the forecast has been recalculated.'}
          </p>
        )}
        {d.status === 'discarded' && <p className="notice">This import was discarded. Nothing was changed.</p>}
      </section>

      {open && (d.kind === 'rate_card' ? <RateCardMapper detail={d} onPreview={(b) => preview.mutate(b)} pending={preview.isPending} /> : <RecordMapper detail={d} onPreview={(b) => preview.mutate(b)} pending={preview.isPending} />)}
      {preview.error && <ErrorBox error={preview.error} />}

      {d.log && <PreviewPanel detail={d} cur={cur} onPick={open && d.kind === 'rate_card' && d.mapping ? (picks) => preview.mutate({ ...(d.mapping as object), listPicks: picks }) : undefined} picking={preview.isPending} />}

      {open && (
        <div className="action-bar">
          {d.status === 'previewed' && !confirming && (
            <button type="button" className="btn primary" disabled={errors > 0} onClick={() => setConfirming(true)} title={errors > 0 ? 'Fix the errors in the load log first' : undefined}>
              Commit import
            </button>
          )}
          {confirming && (
            <span className="confirm" role="group" aria-label="Confirm commit">
              <span>Apply these changes as one recorded change?</span>
              <button type="button" className="btn primary small" onClick={() => commit.mutate()} disabled={commit.isPending}>
                {commit.isPending ? 'Committing…' : 'Yes, commit'}
              </button>
              <button type="button" className="btn small" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </span>
          )}
          {d.status === 'previewed' && errors > 0 && <span className="hint risk-text">{number(errors)} {errors === 1 ? 'error' : 'errors'} in the load log. Fix the mapping or the file, then preview again.</span>}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn small" onClick={() => discard.mutate()} disabled={discard.isPending}>
            Discard import
          </button>
        </div>
      )}
      {(commit.error || discard.error) && <ErrorBox error={commit.error ?? discard.error} />}
    </>
  );
}

// ------------------------------------------------------------ record mapping

function RecordMapper({ detail, onPreview, pending }: { detail: ImportDetail; onPreview: (body: unknown) => void; pending: boolean }) {
  const fields = detail.fields ?? [];
  const [m, setM] = useState<RecordMapping>(() => startingMapping(detail.sheets, fields, detail.mapping));
  // Previewing stores the mapping with the import, so it counts as saved.
  const { dirty, markSaved } = useUnsavedChanges(m);
  const sheet = detail.sheets.find((s) => s.name === m.sheet);
  const missing = missingFields(m, fields);
  const ids = { sheet: useId(), header: useId() };
  const fromHistory = !!(detail.mapping as RecordMapping | null)?.sheet;

  const setColumn = (field: string, letter: string) => setM((x) => ({ ...x, columns: { ...x.columns, [field]: letter } }));
  const setDefault = (field: string, v: string, type: RecordField['type']) =>
    setM((x) => ({ ...x, defaults: { ...x.defaults, [field]: type === 'amount' && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : v } }));

  return (
    <section className="card" aria-label="Map columns">
      <div className="card-head">
        <h2>Map columns</h2>
        <span className="hint">{fromHistory ? 'Started from the last import of this kind' : 'Columns guessed from the headings. Check each one.'}</span>
      </div>
      <div className="form-grid" style={{ marginBottom: 16 }}>
        <div className="form-field">
          <label htmlFor={ids.sheet}>Sheet</label>
          <select
            id={ids.sheet}
            value={m.sheet}
            onChange={(e) => {
              const s = detail.sheets.find((x) => x.name === e.target.value)!;
              setM(startingMapping(detail.sheets, fields, { sheet: s.name, headerRow: s.headerRow, columns: {}, defaults: m.defaults }));
            }}
          >
            {detail.sheets.map((s) => (
              <option key={`${s.file}/${s.name}`} value={s.name}>
                {s.name} ({number(s.rowCount)} rows)
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor={ids.header}>Heading row</label>
          <input id={ids.header} type="number" min={1} value={m.headerRow} onChange={(e) => setM({ ...m, headerRow: Math.max(1, Number(e.target.value) || 1) })} />
        </div>
      </div>
      <div className="table-wrap">
        <table className="data map-table">
          <thead>
            <tr>
              <th>Field</th>
              <th>Column in the file</th>
              <th>Or use this value for every row</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((f) => (
              <FieldRow key={f.field} f={f} sheet={sheet} column={m.columns[f.field] ?? ''} value={m.defaults[f.field] ?? ''} missing={missing.includes(f.field)} onColumn={(v) => setColumn(f.field, v)} onValue={(v) => setDefault(f.field, v, f.type)} />
            ))}
          </tbody>
        </table>
      </div>
      {sheet && <SheetSample sheet={sheet} headerRow={m.headerRow} />}
      <div className="action-bar" style={{ marginTop: 16 }}>
        <button type="button" className="btn primary small" disabled={!!missing.length || pending || !sheet} onClick={() => (markSaved(), onPreview(recordPreviewBody(m)))}>
          {pending ? 'Checking…' : detail.status === 'previewed' ? 'Preview again' : 'Preview changes'}
        </button>
        <UnsavedNote dirty={dirty} />
        {!!missing.length && <span className="hint">Still needed: {missing.map(label).join(', ')}</span>}
      </div>
    </section>
  );
}

function FieldRow({ f, sheet, column, value, missing, onColumn, onValue }: { f: RecordField; sheet?: SheetInfo; column: string; value: string | number; missing: boolean; onColumn: (v: string) => void; onValue: (v: string) => void }) {
  const id = useId();
  return (
    <tr>
      <th scope="row">
        <label htmlFor={id}>
          {label(f.field)}
          {f.required && <span className="req"> required</span>}
        </label>
      </th>
      <td>
        <select id={id} className="field" value={column} onChange={(e) => onColumn(e.target.value)} aria-invalid={missing || undefined}>
          <option value="">Not in the file</option>
          {sheet?.columns.map((c) => (
            <option key={c.letter} value={c.letter}>
              {c.letter}
              {c.heading ? ` · ${c.heading}` : ''}
            </option>
          ))}
        </select>
      </td>
      <td>
        {column ? (
          <span className="hint">From column {column}</span>
        ) : f.choices ? (
          <select className="field" value={String(value)} onChange={(e) => onValue(e.target.value)} aria-label={`${label(f.field)} for every row`}>
            <option value="">{f.required ? 'Choose…' : 'Default'}</option>
            {f.choices.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        ) : (
          <input
            className="field"
            type={f.type === 'date' ? 'date' : 'text'}
            inputMode={f.type === 'amount' ? 'decimal' : undefined}
            value={String(value)}
            onChange={(e) => onValue(e.target.value)}
            aria-label={`${label(f.field)} for every row`}
            placeholder={f.required ? 'Needed' : 'Leave blank'}
          />
        )}
      </td>
    </tr>
  );
}

function SheetSample({ sheet, headerRow }: { sheet: SheetInfo; headerRow: number }) {
  // The API samples rows below its own guess at the heading row; show them under the chosen headings when they agree.
  const headings = sheet.headerRow === headerRow ? sheet.columns : sheet.columns.map((c) => ({ ...c, heading: '' }));
  if (!sheet.sample.length) return null;
  return (
    <details className="sample">
      <summary>First rows of {sheet.name}</summary>
      <div className="table-wrap">
        <table className="data compact">
          <thead>
            <tr>
              {headings.map((c) => (
                <th key={c.letter}>
                  <span className="col-letter">{c.letter}</span> {c.heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.sample.map((r, i) => (
              <tr key={i}>
                {headings.map((c, j) => (
                  <td key={c.letter}>{r[j] === null || r[j] === undefined ? '' : String(r[j])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

// --------------------------------------------------------- rate-card mapping

const ROLE_ORDER: RoleKind[] = ['ignore', 'code', 'description', 'unit', 'discipline', 'price', 'dayPrice', 'period', 'dropOff', 'pickUp', 'dropOffPickUp', 'variant', 'tier'];
/** Plain words for settings a stored mapping carries that the picker does not show. */
const KEPT_LABELS: Record<string, string> = { codePattern: 'which codes count as items', exclude: 'codes to skip', rules: 'rules for new items', defaults: 'unit and side for new items', zeroMeansNotOffered: 'zero prices count as offered' };
/** A kept setting that changes how the sheet loads, rather than a default the API filled in. */
const meaningful = (k: string, v: unknown) =>
  k === 'zeroMeansNotOffered' ? v === false : k === 'rules' ? Array.isArray(v) && v.length > 0 : k === 'defaults' ? Object.entries((v ?? {}) as Record<string, unknown>).some(([f, x]) => !['discipline', 'fallbackMarginKey', 'pricing'].includes(f) && x !== '' && !(f === 'side' && x === 'Sell')) : !!v;

function RateCardMapper({ detail, onPreview, pending }: { detail: ImportDetail; onPreview: (body: unknown) => void; pending: boolean }) {
  const dayTypes = useMemo(() => detail.dayTypes ?? [], [detail.dayTypes]);
  // Client prices need their own right. Without it every sheet is read as a supplier quote.
  const mayClient = useProgram().can('client_rates.manage');
  const initial = useMemo(() => {
    const picked = initialPicker(detail.sheets, dayTypes, detail.mapping);
    return picked && !mayClient ? supplierOnly(picked) : picked;
  }, [detail.sheets, dayTypes, detail.mapping, mayClient]);
  const [state, setState] = useState<PickerState | null>(initial);
  useEffect(() => setState(initial), [initial]);
  // Previewing stores the mapping, which comes back as the new starting point.
  const { dirty } = useUnsavedChanges(state, { baseline: initial });
  const ids = { agreement: useId() };
  const [open, setOpen] = useState(!(detail.sheets.some((s) => s.template) && detail.status === 'previewed'));

  if (!state) {
    return (
      <section className="card" aria-label="Map columns">
        <div className="card-head">
          <h2>Map columns</h2>
        </div>
        <p className="notice">This card was last loaded with settings the column picker cannot show, so it will be read exactly as last time.</p>
        <div className="action-bar" style={{ marginTop: 12 }}>
          <button type="button" className="btn primary small" onClick={() => onPreview(detail.mapping)} disabled={pending}>
            {pending ? 'Checking…' : detail.status === 'previewed' ? 'Preview again' : 'Preview changes'}
          </button>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              const fresh = initialPicker(detail.sheets, dayTypes, null);
              setState(fresh && !mayClient ? supplierOnly(fresh) : fresh);
            }}
          >
            Pick the columns again
          </button>
        </div>
      </section>
    );
  }

  const problems = state.sheets.flatMap((s) => picksProblems(s).map((p) => `${s.sheet}: ${p}`));
  const loading = state.sheets.filter((s) => s.include).length;
  const update = (i: number, s: SheetPicks) => setState({ ...state, sheets: state.sheets.map((x, j) => (j === i ? s : x)) });

  if (!open) {
    return (
      <section className="card" aria-label="Map columns">
        <div className="card-head">
          <h2>Map columns</h2>
          <button type="button" className="btn small" onClick={() => setOpen(true)}>
            Show columns
          </button>
        </div>
        <p className="notice good" role="status">
          Read as an upload template, so no mapping was needed. Check the preview below.
        </p>
        <NewItemFields state={state} onChange={setState} />
        {dirty && (
          <div className="action-bar" style={{ marginTop: 12 }}>
            <button type="button" className="btn primary small" disabled={!!problems.length || pending} onClick={() => onPreview(previewBody(state))}>
              {pending ? 'Checking…' : 'Preview again'}
            </button>
            <UnsavedNote dirty={dirty} />
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="card" aria-label="Map columns">
      <div className="card-head">
        <h2>Map columns</h2>
        <span className="hint">{detail.mapping ? 'Started from the last import of this card. Check each column.' : 'Guessed from the headings. Check what each column holds.'}</span>
      </div>
      {mayClient ? (
        <div className="form-grid" style={{ marginBottom: 12 }}>
          <div className="form-field">
            <label htmlFor={ids.agreement}>New client prices are</label>
            <select id={ids.agreement} value={state.agreement} onChange={(e) => setState({ ...state, agreement: e.target.value as PickerState['agreement'] })}>
              {CLIENT_AGREEMENTS.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </div>
        </div>
      ) : (
        <p className="notice" role="note">
          You can load supplier quotes. Loading client prices needs the right to manage client rates.
        </p>
      )}
      <NewItemFields state={state} onChange={setState} />
      <div className="picker-sheets">
        {state.sheets.map((s, i) => {
          const info = detail.sheets.find((x) => x.name === s.sheet && (s.file === undefined || x.file === s.file));
          return info ? <SheetPicker key={`${s.file ?? ''}/${s.sheet}`} info={info} picks={s} dayTypes={dayTypes} many={new Set(detail.sheets.map((x) => x.file)).size > 1} mayClient={mayClient} onChange={(p) => update(i, p)} /> : null;
        })}
      </div>
      <div className="action-bar" style={{ marginTop: 16 }}>
        <button type="button" className="btn primary small" disabled={!!problems.length || !loading || pending} onClick={() => onPreview(previewBody(state))}>
          {pending ? 'Checking…' : detail.status === 'previewed' ? 'Preview again' : 'Preview changes'}
        </button>
        <button type="button" className="btn small" onClick={() => setState(initial)} disabled={!dirty}>
          Reset
        </button>
        <UnsavedNote dirty={dirty} />
        {!loading && <span className="hint">Choose at least one sheet to load.</span>}
      </div>
      {!!problems.length && (
        <ul className="hint risk-text picker-problems" role="alert">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Discipline and estimated cost margin for the items this import creates. */
function NewItemFields({ state, onChange }: { state: PickerState; onChange: (s: PickerState) => void }) {
  const { programId, can } = useProgram();
  const showMargin = can('costs.view');
  const reference = useReference(programId);
  const assumptions = useQuery({ queryKey: ['assumptions', programId], queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions`), enabled: showMargin });
  const ids = { discipline: useId(), list: useId(), margin: useId() };
  // The program's Disciplines list. A name it lacks is added to the list when the import is committed.
  const disciplines = pickerValues(reference.data, 'discipline');
  const margins = marginChoices(assumptions.data ?? [], state.newItems.fallbackMarginKey);
  const set = (k: keyof PickerState['newItems'], v: string) => onChange({ ...state, newItems: { ...state.newItems, [k]: v } });
  return (
    <div className="new-item-fields">
      <h3 className="mini-head">New items from this import</h3>
      <div className="form-grid">
        <div className="form-field">
          <label htmlFor={ids.discipline}>Discipline</label>
          <input id={ids.discipline} list={ids.list} value={state.newItems.discipline} maxLength={100} placeholder="Optional" onChange={(e) => set('discipline', e.target.value)} />
          <datalist id={ids.list}>
            {disciplines.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
        </div>
        {showMargin && (
          <div className="form-field">
            <label htmlFor={ids.margin}>Estimated cost margin</label>
            <select id={ids.margin} value={state.newItems.fallbackMarginKey} onChange={(e) => set('fallbackMarginKey', e.target.value)}>
              <option value="">None</option>
              {margins.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <p className="hint">Used for items this import creates. A Discipline column on the sheet wins where a row has one. Existing items keep theirs.</p>
    </div>
  );
}

function SheetPicker({ info, picks, dayTypes, many, mayClient, onChange }: { info: SheetInfo; picks: SheetPicks; dayTypes: DayTypeRef[]; many: boolean; mayClient: boolean; onChange: (p: SheetPicks) => void }) {
  const ids = { include: useId(), header: useId(), kind: useId(), supplier: useId(), status: useId() };
  const headings = headingsAt(info, picks.headerRow);
  const samples = samplesAt(info, picks.headerRow);
  const byLetter = new Map(picks.columns.map((c) => [c.letter, c]));
  const letters = [...new Set([...headings.map((h) => h.letter), ...picks.columns.map((c) => c.letter)])];
  const kept = Object.entries(picks.keep ?? {}).filter(([k, v]) => KEPT_LABELS[k] && meaningful(k, v)).map(([k]) => k);
  return (
    <div className={`picker-sheet${picks.include ? '' : ' off'}`}>
      <div className="picker-sheet-head">
        <label htmlFor={ids.include} className="form-check-inline">
          <input id={ids.include} type="checkbox" checked={picks.include} onChange={(e) => onChange({ ...picks, include: e.target.checked })} />
          <strong>{info.name}</strong>
        </label>
        <span className="hint">
          {number(info.rowCount)} rows{many ? ` · ${info.file}` : ''}
        </span>
        {info.template && <span className="chip good">Upload template</span>}
      </div>
      {picks.include && (
        <>
          <div className="form-grid picker-fields">
            <div className="form-field">
              <label htmlFor={ids.header}>Headings on row</label>
              <input
                id={ids.header}
                type="number"
                min={1}
                value={picks.headerRow}
                onChange={(e) => {
                  const row = Math.max(1, Number(e.target.value) || 1);
                  onChange({ ...guessedPicks(info, dayTypes, row, picks.file !== undefined), include: true, kind: picks.kind, supplier: picks.supplier, supplierStatus: picks.supplierStatus, ...(picks.keep ? { keep: picks.keep } : {}) });
                }}
              />
            </div>
            <div className="form-field">
              <label htmlFor={ids.kind}>Prices on this sheet</label>
              <select id={ids.kind} value={picks.kind} onChange={(e) => onChange({ ...picks, kind: e.target.value as SheetPicks['kind'] })}>
                <option value="client" disabled={!mayClient}>
                  Client prices
                </option>
                <option value="supplier">Supplier quote</option>
              </select>
            </div>
            {picks.kind === 'supplier' && (
              <>
                <div className="form-field">
                  <label htmlFor={ids.supplier}>Supplier</label>
                  <input id={ids.supplier} value={picks.supplier} onChange={(e) => onChange({ ...picks, supplier: e.target.value })} aria-invalid={!picks.supplier.trim() || undefined} />
                </div>
                <div className="form-field">
                  <label htmlFor={ids.status}>Quote status</label>
                  <select id={ids.status} value={picks.supplierStatus} onChange={(e) => onChange({ ...picks, supplierStatus: e.target.value as SheetPicks['supplierStatus'] })}>
                    <option>Quoted</option>
                    <option>Signed</option>
                  </select>
                </div>
              </>
            )}
          </div>
          <div className="table-wrap">
            <table className="data map-table picker-table">
              <thead>
                <tr>
                  <th>Heading in the sheet</th>
                  <th>Sample values</th>
                  <th>This column is…</th>
                </tr>
              </thead>
              <tbody>
                {letters.map((l, i) => {
                  const heading = headings.find((h) => h.letter === l)?.heading ?? '';
                  const pick = byLetter.get(l) ?? { letter: l, role: { role: 'ignore' } as ColumnRole };
                  const sample = samples[i] ?? [];
                  if (!heading && !sample.length && pick.role.role === 'ignore') return null;
                  return <PickRow key={l} letter={l} heading={heading} sample={sample} pick={pick} dayTypes={dayTypes} onChange={(role) => onChange(setPick(picks, l, role))} />;
                })}
              </tbody>
            </table>
          </div>
          {!!kept.length && <p className="hint">Also uses from the last import: {kept.map((k) => KEPT_LABELS[k]).join(', ')}.</p>}
        </>
      )}
    </div>
  );
}

function PickRow({ letter, heading, sample, pick, dayTypes, onChange }: { letter: string; heading: string; sample: string[]; pick: ColumnPick; dayTypes: DayTypeRef[]; onChange: (r: ColumnRole) => void }) {
  const id = useId();
  const r = pick.role;
  const days = dayTypes;
  return (
    <tr className={r.role === 'ignore' ? 'unused' : undefined}>
      <th scope="row">
        <label htmlFor={id}>
          <span className="col-letter">{letter}</span> {heading || <span className="hint">No heading</span>}
        </label>
      </th>
      <td className="hint">{sample.join(', ')}</td>
      <td>
        <div className="pick-cell">
          <select id={id} className="field" value={r.role} onChange={(e) => onChange(roleFor(e.target.value as RoleKind, heading, dayTypes))}>
            {ROLE_ORDER.map((k) => (
              <option key={k} value={k}>
                {COLUMN_ROLE_LABELS[k]}
              </option>
            ))}
          </select>
          {r.role === 'period' && (
            <span className="pick-extra">
              <input className="field field-sm" aria-label={`Hire period name for column ${letter}`} value={r.name} onChange={(e) => onChange({ ...r, name: e.target.value })} />
              <input className="field field-xs" type="number" min={1} max={366} aria-label={`Days in the hire period for column ${letter}`} value={r.days} onChange={(e) => onChange({ ...r, days: Math.max(1, Math.round(Number(e.target.value) || 1)) })} />
              <span className="hint">days</span>
            </span>
          )}
          {r.role === 'variant' && (
            <span className="pick-extra">
              <input className="field field-sm" aria-label={`Variant name for column ${letter}`} placeholder="Name" value={r.name} onChange={(e) => onChange({ ...r, name: e.target.value })} />
              <input className="field field-xs" aria-label={`Code suffix for column ${letter}`} placeholder="-SUFFIX" value={r.suffix} onChange={(e) => onChange({ ...r, suffix: e.target.value })} />
            </span>
          )}
          {r.role === 'dayPrice' && (
            <span className="pick-extra" role="group" aria-label={`Days for column ${letter}`}>
              {days.map((d) => (
                <label key={d.code} className="form-check-inline">
                  <input
                    type="checkbox"
                    checked={r.dayTypes.includes(d.code)}
                    onChange={(e) => onChange({ ...r, dayTypes: e.target.checked ? [...r.dayTypes, d.code] : r.dayTypes.filter((x) => x !== d.code) })}
                  />
                  {d.name}
                </label>
              ))}
            </span>
          )}
        </div>
      </td>
    </tr>
  );
}


// ------------------------------------------------------------------- preview

/** "sun 1,600 · overnight 1,600": a rate's day prices, by the codes in the mapping. */
const dayPricesText = (d: Record<string, number> | undefined, cur: string) =>
  d && Object.keys(d).length ? Object.entries(d).map(([k, v]) => `${k} ${money(v, cur)}`).join(' · ') : '';

type ListPicks = { unit: Record<string, string>; discipline: Record<string, string> };

function PreviewPanel({ detail, cur, onPick, picking }: { detail: ImportDetail; cur: string; onPick?: (picks: ListPicks) => void; picking?: boolean }) {
  const s = detail.summary ?? {};
  const kpis =
    detail.kind === 'rate_card'
      ? [
          ['Rows read', s.rowsRead],
          ['New items', s.newItems],
          ['New active rates', s.activeRates],
          ['Rates to adopt', s.proposedRates],
          ['Supplier rates', s.supplierRates],
          ...(s.dayPriced ? [['With day prices', s.dayPriced]] : []),
          ...(s.rentalPriced ? [['With rental periods', s.rentalPriced]] : []),
          ['Unchanged', s.unchanged],
        ]
      : [
          ['Rows read', s.rowsRead],
          ['New', s.created],
          ['Updated', s.updated],
          ['Unchanged', s.unchanged],
          ['Skipped', s.skipped],
        ];
  return (
    <>
      <section className="card" aria-label="Preview">
        <div className="card-head">
          <h2>Preview</h2>
          <span className="hint">{detail.status === 'committed' ? 'What this import changed' : 'Nothing is written until you commit'}</span>
        </div>
        <div className="grid-4" style={{ gridTemplateColumns: `repeat(${kpis.length}, minmax(0, 1fr))` }}>
          {kpis.map(([k, v]) => (
            <Kpi key={k as string} label={k as string} value={number((v as number) ?? 0)} small />
          ))}
        </div>
      </section>
      <NewListValues detail={detail} onPick={onPick} picking={picking} />
      <LoadLog log={detail.log ?? []} />
      {detail.kind === 'rate_card' ? <RateChanges detail={detail} cur={cur} /> : <RecordChanges detail={detail} cur={cur} />}
    </>
  );
}

/**
 * Units and disciplines the file names that the program's lists do not have.
 * Each is picked from its list, or added to the list on commit by someone who
 * may maintain the lists. Capitals are ignored, so "EACH" is the list's "each".
 */
function NewListValues({ detail, onPick, picking }: { detail: ImportDetail; onPick?: (picks: ListPicks) => void; picking?: boolean }) {
  const current = ((detail.mapping as { listPicks?: Partial<ListPicks> } | null)?.listPicks ?? {}) as Partial<ListPicks>;
  const groups = (['unit', 'discipline'] as const)
    .map((list) => ({
      list,
      rows: [
        ...(detail.newListValues?.[list] ?? []).map((value) => ({ value, to: '' })),
        ...(detail.pickedListValues?.[list] ?? []),
      ],
    }))
    .filter((g) => g.rows.length);
  if (!groups.length) return null;
  const done = detail.status === 'committed';
  const mayAdd = !!detail.canAddListValues;
  const key = (v: string) => v.trim().toLowerCase();
  const pick = (list: 'unit' | 'discipline', value: string, to: string) => {
    const next: ListPicks = { unit: { ...(current.unit ?? {}) }, discipline: { ...(current.discipline ?? {}) } };
    if (to) next[list][key(value)] = to;
    else delete next[list][key(value)];
    onPick?.(next);
  };
  return (
    <section className="card" aria-label="Values not in the lists">
      <div className="card-head">
        <h2>Units and disciplines not in the lists</h2>
        <span className="hint">
          {done
            ? 'Settled by this import: picked from the list, or added to it'
            : mayAdd
              ? 'Pick the list value each one means, or leave it to be added to the list when you commit.'
              : 'Pick the list value each one means. Only someone who maintains the lists can add a new one.'}
        </span>
      </div>
      {groups.map((g) => (
        <table key={g.list} className="data compact list-picks" aria-label={LIST_LABELS[g.list].name}>
          <thead>
            <tr>
              <th scope="col">{LIST_LABELS[g.list].one.replace(/^./, (c) => c.toUpperCase())} in the file</th>
              <th scope="col">Use</th>
            </tr>
          </thead>
          <tbody>
            {g.rows.map((r) => (
              <tr key={r.value}>
                <td>{r.value}</td>
                <td>
                  {done || !onPick ? (
                    r.to ? r.to : <span className="chip blue">{done ? 'Added to the list' : 'New'}</span>
                  ) : (
                    <select aria-label={`${LIST_LABELS[g.list].one} for ${r.value}`} value={r.to} disabled={picking} onChange={(e) => pick(g.list, r.value, e.target.value)}>
                      <option value="">{mayAdd ? `Add “${r.value}” to the list` : 'Pick from the list…'}</option>
                      {(detail.listChoices?.[g.list] ?? []).map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </section>
  );
}

const LEVELS: LogEntry['level'][] = ['error', 'warning', 'info'];
const LEVEL_LABEL = { error: 'Errors', warning: 'Warnings', info: 'Notes' };

function LoadLog({ log }: { log: LogEntry[] }) {
  const counts = Object.fromEntries(LEVELS.map((l) => [l, log.filter((e) => e.level === l).length])) as Record<LogEntry['level'], number>;
  const first = LEVELS.find((l) => counts[l] > 0) ?? 'error';
  const [level, setLevel] = useState<LogEntry['level']>(first);
  const [all, setAll] = useState(false);
  // A new log (a fresh preview, or the integrity check added on commit) opens on its first level with entries.
  useEffect(() => setLevel(first), [log]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = log.filter((e) => e.level === level);
  const LIMIT = 200;
  return (
    <section className="card" aria-label="Load log">
      <div className="card-head">
        <h2>Load log</h2>
        <div className="tabs" role="tablist" aria-label="Log level">
          {LEVELS.map((l) => (
            <button key={l} type="button" role="tab" aria-selected={level === l} onClick={() => setLevel(l)}>
              {LEVEL_LABEL[l]} <span className={`count ${l === 'error' && counts[l] ? 'risk' : ''}`}>{number(counts[l])}</span>
            </button>
          ))}
        </div>
      </div>
      {!shown.length ? (
        <p className="empty">{level === 'error' ? 'No errors.' : level === 'warning' ? 'No warnings.' : 'No notes.'}</p>
      ) : (
        <div className="table-wrap">
          <table className="data compact" style={{ minWidth: 640 }}>
            <thead>
              <tr>
                <th>Sheet</th>
                <th className="num">Row</th>
                <th>Code</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {(all ? shown : shown.slice(0, LIMIT)).map((e, i) => (
                <tr key={i}>
                  <td>{e.sheet}</td>
                  <td className="num">{e.row ?? ''}</td>
                  <td className="mono">{e.code}</td>
                  <td>{e.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {shown.length > LIMIT && !all && (
            <button type="button" className="btn small" style={{ marginTop: 8 }} onClick={() => setAll(true)}>
              Show all {number(shown.length)}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

const show = (v: unknown, type: string | undefined, cur: string) => (v === null || v === undefined || v === '' ? '–' : type === 'amount' && typeof v === 'number' ? money(v, cur) : String(v));

function RecordChanges({ detail, cur }: { detail: ImportDetail; cur: string }) {
  const types = Object.fromEntries((detail.fields ?? []).map((f) => [f.field, f.type]));
  const rows = (detail.records ?? []).filter((r) => r.action === 'create' || r.changed.length);
  const keyField = detail.fields?.[0]?.field ?? 'key';
  const newSuppliers = detail.newSuppliers ?? [];
  if (!rows.length) return null;
  return (
    <section className="card" aria-label="Changes">
      <div className="card-head">
        <h2>Changes</h2>
        <span className="hint">{number(rows.length)} records</span>
      </div>
      {newSuppliers.length > 0 && (
        <div className="callout" role="note" aria-label="Suppliers this load adds">
          <strong>
            {newSuppliers.length === 1 ? 'This file names a supplier that is not in Suppliers.' : `This file names ${number(newSuppliers.length)} suppliers that are not in Suppliers.`}
          </strong>{' '}
          Loading adds {newSuppliers.length === 1 ? 'it' : 'them'}: {newSuppliers.join(', ')}. If one is a typing slip for a supplier you have, fix the file and upload it again.
        </div>
      )}
      <div className="table-wrap">
        <table className="data compact" style={{ minWidth: 720 }}>
          <thead>
            <tr>
              <th className="num">Row</th>
              <th>{label(keyField)}</th>
              <th />
              <th>Details</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 500).map((r) => (
              <tr key={r.key}>
                <td className="num">{r.row}</td>
                <td className="mono">{r.key.replace('|', ' / ')}</td>
                <td>
                  <span className={`chip ${r.action === 'create' ? 'blue' : ''}`}>{r.action === 'create' ? 'New' : 'Update'}</span>
                </td>
                <td>
                  {r.action === 'create'
                    ? Object.entries(r.fields)
                        .filter(([k, v]) => k !== keyField && k !== 'amount' && v !== null && v !== '')
                        .map(([k, v]) => `${label(k)} ${show(v, types[k], cur)}`)
                        .join(' · ')
                    : r.changed.map((k) => (
                        <span key={k} className="change">
                          {label(k)} <s>{show(r.before[k], types[k], cur)}</s> → {show(r.fields[k], types[k], cur)}
                        </span>
                      ))}
                </td>
                <td className="num">{show(recordAmount(r.fields), 'amount', cur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RateChanges({ detail, cur }: { detail: ImportDetail; cur: string }) {
  const tabs = [
    { key: 'client', label: 'Client rates', n: detail.clientRates?.length ?? 0 },
    { key: 'items', label: 'New items', n: detail.newItems?.length ?? 0 },
    { key: 'supplier', label: 'Supplier rates', n: detail.supplierRates?.length ?? 0 },
  ];
  const [tab, setTab] = useState(tabs.find((t) => t.n)?.key ?? 'client');
  if (!tabs.some((t) => t.n)) return null;
  const items = new Map((detail.newItems ?? []).map((i) => [i.code, i]));
  return (
    <section className="card" aria-label="Changes">
      <div className="card-head">
        <h2>Changes</h2>
        <div className="tabs" role="tablist" aria-label="Change type">
          {tabs.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}>
              {t.label} <span className="count">{number(t.n)}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="table-wrap">
        {tab === 'client' && (
          <table className="data compact" style={{ minWidth: 640 }}>
            <thead>
              <tr>
                <th>Code</th>
                <th>Description</th>
                <th className="num">Current</th>
                <th className="num">New</th>
                <th className="num">Change</th>
                <th>Day prices or periods</th>
                <th>Takes effect</th>
              </tr>
            </thead>
            <tbody>
              {(detail.clientRates ?? []).slice(0, 500).map((r) => (
                <tr key={r.code}>
                  <td className="mono">{r.code}</td>
                  <td>{items.get(r.code)?.description ?? ''}</td>
                  <td className="num">{r.from === null ? '–' : money(r.from, cur)}</td>
                  <td className="num">{money(r.rate, cur)}</td>
                  <td className="num">{r.from ? `${r.rate >= r.from ? '+' : ''}${(((r.rate - r.from) / r.from) * 100).toFixed(1)}%` : 'New'}</td>
                  <td className="hint">{dayPricesText(r.dayPrices, cur) || rentalSummary(0, r.rental, cur)}</td>
                  <td>
                    <span className={`chip ${r.mode === 'active' ? 'good' : 'blue'}`}>{r.mode === 'active' ? 'Active now' : 'Proposed, adopt later'}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'items' && (
          <table className="data compact" style={{ minWidth: 640 }}>
            <thead>
              <tr>
                <th>Code</th>
                <th>Description</th>
                <th>Unit</th>
                <th>Discipline</th>
                <th>Pricing</th>
              </tr>
            </thead>
            <tbody>
              {(detail.newItems ?? []).slice(0, 500).map((i) => (
                <tr key={i.code}>
                  <td className="mono">{i.code}</td>
                  <td>{i.description}</td>
                  <td>{i.unit}</td>
                  <td>{i.discipline}</td>
                  <td>{i.pricing ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'supplier' && (
          <table className="data compact" style={{ minWidth: 640 }}>
            <thead>
              <tr>
                <th>Supplier</th>
                <th>Code</th>
                <th className="num">Rate</th>
                <th>Day prices or periods</th>
                <th>Status</th>
                <th className="num">Replaces</th>
              </tr>
            </thead>
            <tbody>
              {(detail.supplierRates ?? []).slice(0, 500).map((r) => (
                <tr key={`${r.supplier}/${r.code}`}>
                  <td>
                    {r.supplier}
                    {detail.newSuppliers?.includes(r.supplier) && <span className="chip blue"> New supplier</span>}
                  </td>
                  <td className="mono">{r.code}</td>
                  <td className="num">{money(r.rate, cur)}</td>
                  <td className="hint">{dayPricesText(r.dayPrices, cur) || rentalSummary(0, r.rental, cur)}</td>
                  <td>{r.status}</td>
                  <td className="num">{r.replaces || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
