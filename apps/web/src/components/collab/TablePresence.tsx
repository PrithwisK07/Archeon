import { useShallow } from 'zustand/react/shallow';
import { personColor } from '../../lib/collab/personColor';
import { usePersonById } from '../../hooks/usePeople';
import { useLiveStore } from '../../store/liveStore';
import { NameBadge } from './NameBadge';

/** Around a table: who has it selected, and whether Copilot has just changed it and for whom. */
export function TablePresence({ tableId }: { tableId: string }) {
  const personById = usePersonById();
  const userIds = useLiveStore(
    useShallow((s) => [...new Set(Object.values(s.peers).filter((p) => p.selected === tableId).map((p) => p.userId))])
  );
  const copilotFor = useLiveStore((s) => s.copilotMarks[tableId]);
  const people = userIds.flatMap((id) => personById(id) ?? []);
  const asker = copilotFor ? personById(copilotFor) : undefined;
  if (people.length === 0 && !asker) return null;

  const outline = asker ? '#8b7ff0' : personColor(people[0].color);
  return (
    <div
      data-testid="table-presence"
      className="pointer-events-none absolute -inset-[3px] rounded-[14px] border-2"
      style={{ borderColor: outline, boxShadow: asker ? `0 0 22px ${outline}55` : undefined }}
    >
      <div className="absolute -top-[22px] left-0 flex gap-1 whitespace-nowrap">
        {asker && (
          <span className="rounded-[5px] bg-[#8b7ff0] px-1.5 py-[1.5px] text-[10.5px] font-semibold leading-[1.35] text-[#12131a]">
            Copilot · for {asker.name}
          </span>
        )}
        {people.map((person) => (
          <NameBadge key={person.id} person={person} />
        ))}
      </div>
    </div>
  );
}
