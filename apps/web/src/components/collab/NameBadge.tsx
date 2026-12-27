import { personColor } from '../../lib/collab/personColor';
import type { Person } from '../../store/types';

/** A person's name in their colour. Everything they do carries the same one. */
export function NameBadge({ person, children, className = '' }: { person: Pick<Person, 'name' | 'color'>; children?: React.ReactNode; className?: string }) {
  return (
    <span
      style={{ backgroundColor: personColor(person.color) }}
      className={`inline-block max-w-[180px] truncate rounded-[5px] px-1.5 py-[1.5px] align-middle text-[10.5px] font-semibold leading-[1.35] text-[#12131a] ${className}`}
    >
      {person.name}
      {children}
    </span>
  );
}
