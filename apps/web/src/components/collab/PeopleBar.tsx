import { useOnlinePeople } from '../../hooks/usePeople';
import { initials, personColor } from '../../lib/collab/personColor';
import { useArchitectureStore } from '../../store/architectureStore';
import { useLiveStore } from '../../store/liveStore';
import type { Person } from '../../store/types';

const SHOWN = 4;

function Avatar({ person, title, onClick }: { person: Person; title: string; onClick?: () => void }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={!onClick}
      className="-ml-1.5 h-[27px] w-[27px] flex-none rounded-full border-2 border-[#14161d] text-[10px] font-bold text-[#12131a] transition-transform enabled:hover:-translate-y-0.5 enabled:cursor-pointer first:ml-0"
      style={{ backgroundColor: personColor(person.color) }}
    >
      {initials(person.name)}
    </button>
  );
}

/** Who is here now. Clicking someone moves the canvas to their cursor. */
export function PeopleBar({ onFind }: { onFind: (clientId: string) => void }) {
  const me = useArchitectureStore((s) => s.me);
  const connected = useLiveStore((s) => s.connected);
  const others = useOnlinePeople();
  if (!me) return null;
  return (
    <div className="flex items-center pl-1.5" data-testid="people-bar">
      {!connected && (
        <span title="Edits still arrive every few seconds. Cursors come back with the connection." className="mr-3 text-[11px] text-[#e08a3c]">
          connecting live…
        </span>
      )}
      {others.slice(0, SHOWN).map(({ person, clientId }) => (
        <Avatar key={person.id} person={person} title={`Go to ${person.name}`} onClick={() => onFind(clientId)} />
      ))}
      {others.length > SHOWN && (
        <span
          title={others.slice(SHOWN).map((o) => o.person.name).join(', ')}
          className="-ml-1.5 flex h-[27px] min-w-[27px] items-center justify-center rounded-full border-2 border-[#14161d] bg-[#2a2d38] px-1 text-[10px] font-semibold"
        >
          +{others.length - SHOWN}
        </span>
      )}
      <Avatar person={me} title={`${me.name} (you)`} />
    </div>
  );
}
