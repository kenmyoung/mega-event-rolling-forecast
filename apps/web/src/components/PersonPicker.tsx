// Picks a program team member for a named job on a venue. Anyone on the team
// can be picked; people who hold the matching role are listed first.

import { ROLE_LABELS, type Role } from '@rolling-forecast/domain';
import type { Member } from '../api';

export function PersonPicker({ id, value, onChange, members, preferRole }: { id: string; value: string; onChange: (userId: string) => void; members: Member[]; preferRole?: Role }) {
  const people = [...new Map(members.map((m) => [m.userId, m])).values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  const preferred = preferRole ? people.filter((p) => members.some((m) => m.userId === p.userId && m.role === preferRole)) : [];
  const others = people.filter((p) => !preferred.includes(p));
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Nobody yet</option>
      {preferred.length > 0 && (
        <optgroup label={ROLE_LABELS[preferRole!]}>
          {preferred.map((p) => (
            <option key={p.userId} value={p.userId}>
              {p.displayName}
            </option>
          ))}
        </optgroup>
      )}
      {others.length > 0 && (
        <optgroup label={preferred.length ? 'Other team members' : 'Program team'}>
          {others.map((p) => (
            <option key={p.userId} value={p.userId}>
              {p.displayName}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}
