// The picker every field that names an assumption uses. It offers the live
// assumptions with the purpose the field takes, and nothing else.

import type { AssumptionUse } from '@rolling-forecast/domain';
import { useQuery } from '@tanstack/react-query';
import { api, type AssumptionRow } from '../api';
import { assumptionChoices } from '../assumption-choices';

/** The program's live assumptions, for people who see costs. */
export function useAssumptionRows(programId: string, enabled = true): AssumptionRow[] {
  return useQuery({ queryKey: ['assumptions', programId], queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions`), enabled }).data ?? [];
}

export function AssumptionSelect({
  id,
  rows,
  use,
  value,
  onChange,
  none = 'None',
  label,
  className,
  required,
  disabled,
}: {
  id?: string;
  rows: AssumptionRow[];
  use: AssumptionUse;
  value: string;
  onChange: (key: string) => void;
  /** What the empty choice says. */
  none?: string;
  /** For a picker with no visible label. */
  label?: string;
  className?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  return (
    <select id={id} className={className} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} required={required} disabled={disabled}>
      <option value="">{none}</option>
      {assumptionChoices(rows, use, value).map((c) => (
        <option key={c.key} value={c.key}>
          {c.label}
        </option>
      ))}
    </select>
  );
}
