// Audit trail (NFR-03): who changed what, when, with old and new values.
// Call inside the same transaction as the change it records.

import type { Db } from './db/client.js';
import { auditEvents } from './db/schema.js';

export type AuditAction =
  | 'create' | 'update' | 'delete' | 'add_member' | 'remove_member' | 'plan_submit' | 'plan_sign_off' | 'plan_reopen'
  // A line's own steps along the tiers.
  | 'line_ready' | 'line_unready' | 'line_submit' | 'line_approve' | 'line_revise'
  // A workstream team's steps, and a person moved to another position.
  | 'team_ready' | 'team_unready' | 'team_submit' | 'team_approve' | 'team_revise' | 'person_move';

export async function audit(
  tx: Db,
  e: { programId: string | null; actorId: string; entity: string; entityId: string; action: AuditAction; before?: unknown; after?: unknown },
) {
  await tx.insert(auditEvents).values({
    programId: e.programId,
    actorId: e.actorId,
    entity: e.entity,
    entityId: e.entityId,
    action: e.action,
    before: e.before ?? null,
    after: e.after ?? null,
  });
}

/** Strips bookkeeping columns so audit diffs show only business fields. */
export function businessFields<T extends Record<string, unknown>>(row: T): Partial<T> {
  const { createdAt, createdBy, updatedAt, updatedBy, version, ...rest } = row as Record<string, unknown>;
  void createdAt; void createdBy; void updatedAt; void updatedBy; void version;
  return rest as Partial<T>;
}
