// Program settings: the program's name, stage and as-of date, and the cost-side
// settings that drive risk and contingency. Saved with the version last read,
// so two people editing at once cannot overwrite each other.

import { PROGRAM_STAGES, type ProgramStage } from '@rolling-forecast/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { cloneElement, useId, useState, type ReactElement } from 'react';
import { api, type Program } from '../api';
import { useProgram } from '../components/Shell';
import { useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Skeletons } from '../components/ui';
import { money } from '../format';
import { FORECAST_KEYS, RISK_KEYS } from '../queries';

interface Form {
  code: string;
  name: string;
  client: string;
  stage: ProgramStage;
  asOfDate: string;
  contingencyBudget: string;
  managementReservePct: string;
  drawdownApprovalThreshold: string;
}

const STAGE_HINTS: Record<ProgramStage, string> = {
  Pursuit: 'Not awarded yet: all revenue counts as an assumption, whatever its rate status',
  Awarded: 'Awarded but not contracted: revenue firmness follows rate status and tiers',
  Contracted: 'Under contract: revenue firmness follows rate status and tiers',
};

const grouped = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

const toForm = (p: Program): Form => ({
  code: p.code,
  name: p.name,
  client: p.client,
  stage: p.stage ?? 'Contracted',
  asOfDate: p.asOfDate,
  contingencyBudget: grouped(p.contingencyBudget ?? 0),
  managementReservePct: String(+((p.managementReservePct ?? 0) * 100).toFixed(4)),
  drawdownApprovalThreshold: grouped(p.drawdownApprovalThreshold ?? 0),
});

/** A non-negative number from a typed amount, allowing "1,500,000". */
const amount = (s: string) => {
  const n = Number(s.replace(/[,\s]/g, ''));
  return s.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null;
};

export function SettingsPage() {
  const { program, can } = useProgram();
  // Kept here: a save bumps the version, which starts a fresh form.
  const [saved, setSaved] = useState(false);
  if (!program) return <Skeletons count={1} height={240} />;
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Program settings</h1>
          <p className="sub">{can('program.manage') ? 'Changes are recorded in the audit log.' : 'You can view these settings but not change them.'}</p>
        </div>
      </header>
      <SettingsForm key={program.version} program={program} editable={can('program.manage')} saved={saved} setSaved={setSaved} />
    </>
  );
}

function SettingsForm({ program, editable, saved, setSaved }: { program: Program; editable: boolean; saved: boolean; setSaved: (v: boolean) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(() => toForm(program));
  const cur = program.currency;
  const start = toForm(program);
  const dirty = (Object.keys(f) as (keyof Form)[]).some((k) => f[k] !== start[k]);
  useUnsavedChanges(dirty, { baseline: false });

  const values = {
    contingencyBudget: amount(f.contingencyBudget),
    managementReservePct: amount(f.managementReservePct),
    drawdownApprovalThreshold: amount(f.drawdownApprovalThreshold),
  };
  const invalid = {
    code: !/^[A-Za-z0-9_-]{2,32}$/.test(f.code.trim()),
    name: !f.name.trim(),
    asOfDate: !/^\d{4}-\d{2}-\d{2}$/.test(f.asOfDate),
    contingencyBudget: values.contingencyBudget === null,
    managementReservePct: values.managementReservePct === null || values.managementReservePct > 100,
    drawdownApprovalThreshold: values.drawdownApprovalThreshold === null,
  };
  const hasErrors = Object.values(invalid).some(Boolean);

  const save = useMutation({
    mutationFn: () =>
      api<Program>(`/programs/${program.id}`, {
        method: 'PATCH',
        body: {
          version: program.version,
          ...(f.code.trim() !== program.code ? { code: f.code.trim() } : {}),
          name: f.name.trim(),
          client: f.client.trim(),
          stage: f.stage,
          asOfDate: f.asOfDate,
          contingencyBudget: values.contingencyBudget,
          managementReservePct: values.managementReservePct! / 100,
          drawdownApprovalThreshold: values.drawdownApprovalThreshold,
        },
      }),
    onSuccess: async () => {
      setSaved(true);
      await Promise.all([...new Set(['programs', ...FORECAST_KEYS, ...RISK_KEYS])].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });

  const set = (k: keyof Form) => (e: { target: { value: string } }) => {
    setSaved(false);
    setF({ ...f, [k]: e.target.value });
  };
  const threshold = values.drawdownApprovalThreshold;

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!hasErrors && dirty) save.mutate();
      }}
    >
      <section className="card" aria-label="Program">
        <div className="card-head">
          <h2>Program</h2>
          <span className="hint">{cur}</span>
        </div>
        <div className="form-grid">
          <Field label="Name" wide invalid={invalid.name}>
            <input value={f.name} onChange={set('name')} disabled={!editable} />
          </Field>
          <Field label="Short code" hint="Letters, digits, - or _. Changing it does not affect anything the program holds." invalid={invalid.code}>
            <input value={f.code} onChange={set('code')} maxLength={32} disabled={!editable} />
          </Field>
          <Field label="Client">
            <input value={f.client} onChange={set('client')} disabled={!editable} />
          </Field>
          <Field label="Stage" hint={STAGE_HINTS[f.stage]}>
            <select value={f.stage} onChange={set('stage')} disabled={!editable}>
              {PROGRAM_STAGES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
          <Field label="As-of date" hint="Actuals and commitments are read up to this date" invalid={invalid.asOfDate}>
            <input type="date" value={f.asOfDate} onChange={set('asOfDate')} disabled={!editable} />
          </Field>
        </div>
      </section>

      <section className="card" aria-label="Risk and contingency">
        <div className="card-head">
          <h2>Risk and contingency</h2>
        </div>
        <div className="form-grid">
          <Field label={`Contingency budget (${cur})`} hint={values.contingencyBudget !== null ? money(values.contingencyBudget, cur) : 'Enter an amount'} invalid={invalid.contingencyBudget}>
            <input inputMode="decimal" value={f.contingencyBudget} onChange={set('contingencyBudget')} disabled={!editable} />
          </Field>
          <Field label="Management reserve (% of revenue)" hint="Held back from risk-adjusted gross profit" invalid={invalid.managementReservePct}>
            <input inputMode="decimal" value={f.managementReservePct} onChange={set('managementReservePct')} disabled={!editable} />
          </Field>
          <Field
            label={`Drawdown approval limit (${cur})`}
            hint={threshold === null ? 'Enter an amount' : threshold === 0 ? 'Every drawdown needs approval' : `Drawdowns above ${money(threshold, cur)} need approval; smaller ones are approved when logged`}
            invalid={invalid.drawdownApprovalThreshold}
          >
            <input inputMode="decimal" value={f.drawdownApprovalThreshold} onChange={set('drawdownApprovalThreshold')} disabled={!editable} />
          </Field>
        </div>
      </section>

      {editable && (
        <div className="action-bar">
          <button type="submit" className="btn primary" disabled={!dirty || hasErrors || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save changes'}
          </button>
          {dirty && (
            <button type="button" className="btn" onClick={() => setF(start)}>
              Undo changes
            </button>
          )}
          {saved && !dirty && (
            <span className="hint" role="status">
              Saved.
            </span>
          )}
        </div>
      )}
      {save.error && <ErrorBox error={save.error} />}
    </form>
  );
}

type Control = ReactElement<{ id?: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }>;

function Field({ label, hint, wide, invalid, children }: { label: string; hint?: string; wide?: boolean; invalid?: boolean; children: Control }) {
  const id = useId();
  return (
    <div className={`form-field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id, 'aria-invalid': invalid || undefined, 'aria-describedby': hint ? `${id}-hint` : undefined })}
      {hint && (
        <span className="hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
    </div>
  );
}
