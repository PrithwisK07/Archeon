import { memo } from 'react';
import { useViewport } from 'reactflow';
import { useShallow } from 'zustand/react/shallow';
import { personColor } from '../../lib/collab/personColor';
import { usePersonById } from '../../hooks/usePeople';
import { useLiveStore } from '../../store/liveStore';
import type { Person } from '../../store/types';
import { NameBadge } from './NameBadge';

const LiveCursor = memo(function LiveCursor({ clientId, person }: { clientId: string; person: Person }) {
  const cursor = useLiveStore((s) => s.cursors[clientId]);
  const { zoom } = useViewport();
  if (!cursor) return null;
  const color = personColor(person.color);
  return (
    // Gliding for as long as the sender's pause hides that positions arrive in steps.
    <div
      data-testid="live-cursor"
      className="absolute left-0 top-0 will-change-transform"
      style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)`, transition: `transform ${cursor.glide}ms linear` }}
    >
      <div style={{ transform: `scale(${1 / zoom})`, transformOrigin: '0 0' }}>
        <svg width="20" height="22" viewBox="0 0 20 22" className="block drop-shadow-[0_2px_3px_rgba(0,0,0,0.55)]">
          <path d="M1.5 1.5 L17.5 9.2 L10 11.6 L6.8 19 Z" fill={color} stroke="#0b0c10" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
        <div className="absolute left-[14px] top-[18px] whitespace-nowrap shadow-[0_3px_8px_rgba(0,0,0,0.45)]">
          <NameBadge person={person} />
        </div>
      </div>
    </div>
  );
});

/** Everyone else's pointer, in canvas coordinates, so it points at the same table for all. */
export function LiveCursors() {
  const { x, y, zoom } = useViewport();
  const personById = usePersonById();
  const clientIds = useLiveStore(useShallow((s) => Object.keys(s.cursors)));
  const peers = useLiveStore((s) => s.peers);

  return (
    <div className="pointer-events-none absolute inset-0 z-26 overflow-hidden" aria-hidden>
      <div style={{ transform: `translate(${x}px, ${y}px) scale(${zoom})`, transformOrigin: '0 0' }}>
        {clientIds.map((id) => {
          const person = peers[id] && personById(peers[id].userId);
          return person && <LiveCursor key={id} clientId={id} person={person} />;
        })}
      </div>
    </div>
  );
}
