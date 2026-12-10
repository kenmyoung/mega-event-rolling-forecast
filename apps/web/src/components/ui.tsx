import type { ReactNode } from 'react';
import { ApiError } from '../api';

export function Kpi({ label, value, note, delta, small }: { label: string; value: string; note?: ReactNode; delta?: boolean; small?: boolean }) {
  return (
    <div className="kpi">
      <span className="kpi-label">{label}</span>
      <span className={`kpi-value${small ? ' sm' : ''}`}>{value}</span>
      {note !== undefined && <span className={`kpi-note${delta ? ' delta' : ''}`}>{note}</span>}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  const message =
    error instanceof ApiError
      ? error.status === 403
        ? 'Your role does not include this view.'
        : error.message
      : 'Something went wrong loading this page. Check that the API is running, then reload.';
  return (
    <div className="error" role="alert">
      {message}
    </div>
  );
}

export function Skeletons({ count = 4, height = 96 }: { count?: number; height?: number }) {
  return (
    <div className="grid-4" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skeleton" style={{ minHeight: height }} />
      ))}
    </div>
  );
}
