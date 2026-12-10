// Server state. Every forecast read is recalculated by the API, so queries
// are keyed by program and by Active / preview.

import { useQuery } from '@tanstack/react-query';
import { api, type Cockpit, type Line, type LineDetail, type Me, type Program } from './api';

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), retry: false });
export const usePrograms = (enabled = true) => useQuery({ queryKey: ['programs'], queryFn: () => api<Program[]>('/programs'), enabled });

export const setParam = (preview: boolean) => (preview ? '?set=preview' : '');

export const useCockpit = (programId: string, preview: boolean, enabled = true) =>
  useQuery({ enabled, queryKey: ['cockpit', programId, preview], queryFn: () => api<Cockpit>(`/programs/${programId}/cockpit${setParam(preview)}`), placeholderData: (prev) => prev });

export const useLines = (programId: string, preview: boolean) =>
  useQuery({ queryKey: ['lines', programId, preview], queryFn: () => api<Line[]>(`/programs/${programId}/lines${setParam(preview)}`), placeholderData: (prev) => prev });

export const useLine = (programId: string, lineId: string, preview: boolean) =>
  useQuery({ queryKey: ['line', programId, lineId, preview], queryFn: () => api<LineDetail>(`/programs/${programId}/lines/${lineId}${setParam(preview)}`), placeholderData: (prev) => prev });
