// Server state. Every forecast read is recalculated by the API, so queries
// are keyed by program and by Active / preview.

import { useQuery } from '@tanstack/react-query';
import { api, type Supplier, type Cockpit, type Line, type LineDetail, type Me, type Member, type RolesView, type CatalogItem, type Contingency, type Drawdown, type RiskRow, type CompareLevel, type CompareResult, type Snapshot, type MixProfile, type DayRatesView, type Program, type ReferenceItem, type Venue, type VenuePlan } from './api';

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), retry: false });
export const usePrograms = (enabled = true) => useQuery({ queryKey: ['programs'], queryFn: () => api<Program[]>('/programs'), enabled });

export const setParam = (preview: boolean) => (preview ? '?set=preview' : '');

export const useCockpit = (programId: string, preview: boolean, enabled = true) =>
  useQuery({ enabled, queryKey: ['cockpit', programId, preview], queryFn: () => api<Cockpit>(`/programs/${programId}/cockpit${setParam(preview)}`), placeholderData: (prev) => prev });

export const useLines = (programId: string, preview: boolean) =>
  useQuery({ queryKey: ['lines', programId, preview], queryFn: () => api<Line[]>(`/programs/${programId}/lines${setParam(preview)}`), placeholderData: (prev) => prev });

export const useLine = (programId: string, lineId: string, preview: boolean) =>
  useQuery({ queryKey: ['line', programId, lineId, preview], queryFn: () => api<LineDetail>(`/programs/${programId}/lines/${lineId}${setParam(preview)}`), placeholderData: (prev) => prev });

export const useVenues = (programId: string) => useQuery({ queryKey: ['venues', programId], queryFn: () => api<Venue[]>(`/programs/${programId}/venues`) });

export const useVenuePlan = (programId: string, venueId: string, preview: boolean) =>
  useQuery({ queryKey: ['venue-plan', programId, venueId, preview], queryFn: () => api<VenuePlan>(`/programs/${programId}/venues/${venueId}/plan${setParam(preview)}`), placeholderData: (prev) => prev });

export const useRoles = (programId: string) => useQuery({ queryKey: ['roles', programId], queryFn: () => api<RolesView>(`/programs/${programId}/roles`) });
/** The program's suppliers, retired ones included. Needs the right to see costs. */
export const useSuppliers = (programId: string) => useQuery({ queryKey: ['suppliers', programId], queryFn: () => api<Supplier[]>(`/programs/${programId}/suppliers`) });
export const useMembers = (programId: string) => useQuery({ queryKey: ['members', programId], queryFn: () => api<Member[]>(`/programs/${programId}/members`) });

export const useReference = (programId: string) => useQuery({ queryKey: ['reference', programId], queryFn: () => api<ReferenceItem[]>(`/programs/${programId}/reference`), staleTime: 60_000 });
/** The lists with where each value is used, for the setup screen. */
export const useReferenceUsage = (programId: string) => useQuery({ queryKey: ['reference', programId, 'usage'], queryFn: () => api<ReferenceItem[]>(`/programs/${programId}/reference?usage=1`) });

export const useCatalog = (programId: string, enabled = true) =>
  useQuery({ enabled, queryKey: ['catalog', programId], queryFn: () => api<CatalogItem[]>(`/programs/${programId}/catalog`), staleTime: 60_000 });

export const useMixes = (programId: string, enabled = true) =>
  useQuery({ enabled, queryKey: ['mixes', programId], queryFn: () => api<MixProfile[]>(`/programs/${programId}/mixes`), staleTime: 60_000 });

/** The program's labor day types and holidays. */
export const useDayRates = (programId: string) => useQuery({ queryKey: ['day-rates', programId], queryFn: () => api<DayRatesView>(`/programs/${programId}/day-rates`), staleTime: 60_000 });

/** Query keys whose data changes when lines or quantities change. */
export const FORECAST_KEYS = ['venue-plan', 'venues', 'lines', 'line', 'cockpit', 'compare'];

export const useSnapshots = (programId: string, enabled = true) => useQuery({ enabled, queryKey: ['snapshots', programId], queryFn: () => api<Snapshot[]>(`/programs/${programId}/snapshots`) });

export const useCompare = (programId: string, from: string | undefined, to: string, level: CompareLevel) =>
  useQuery({
    enabled: !!from && from !== to,
    queryKey: ['compare', programId, from, to, level],
    queryFn: () => api<CompareResult>(`/programs/${programId}/snapshots/compare?from=${from}&to=${to}&level=${level}`),
    placeholderData: (prev) => prev,
  });

export const useRisks = (programId: string) => useQuery({ queryKey: ['risks', programId], queryFn: () => api<RiskRow[]>(`/programs/${programId}/risks`) });
export const useDrawdowns = (programId: string) => useQuery({ queryKey: ['drawdowns', programId], queryFn: () => api<Drawdown[]>(`/programs/${programId}/drawdowns`) });
export const useContingency = (programId: string) => useQuery({ queryKey: ['contingency', programId], queryFn: () => api<Contingency>(`/programs/${programId}/contingency`) });

/** Query keys whose data changes when risks or drawdowns change. */
export const RISK_KEYS = ['risks', 'drawdowns', 'contingency', 'cockpit', 'compare'];
