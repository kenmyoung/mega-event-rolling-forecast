// Picks a program team member for a named job on a venue. Anyone on the
// program team can be picked, whatever roles they hold.

import type { Member } from '../api';

export function PersonPicker({ id, value, onChange, members }: { id: string; value: string; onChange: (userId: string) => void; members: Member[] }) {
  const people = [...new Map(members.map((m) => [m.userId, m])).values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Nobody yet</option>
      {people.map((p) => (
        <option key={p.userId} value={p.userId}>
          {p.displayName}
        </option>
      ))}
    </select>
  );
}
