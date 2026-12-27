import { useEffect, useRef } from 'react';
import { useReactFlow, useViewport } from 'reactflow';
import { liveChannel } from '../../lib/collab/liveChannel';
import {
  useArchitectureStore,
  type StickyNote,
  type StickyNoteColor,
} from '../../store/architectureStore';

const NOTE_THEMES: Record<
  StickyNoteColor,
  { bg: string; text: string; dot: string; swatch: string }
> = {
  yellow: {
    bg: 'bg-[#e0d199]',
    text: 'text-[#3a3320]',
    dot: 'bg-[#3a3320]/40',
    swatch: '#e0d199',
  },
  amber: {
    bg: 'bg-[#e6ad73]',
    text: 'text-[#2e1b09]',
    dot: 'bg-[#2e1b09]/40',
    swatch: '#e08a3c',
  },
  rose: {
    bg: 'bg-[#e39bb0]',
    text: 'text-[#33111c]',
    dot: 'bg-[#33111c]/40',
    swatch: '#e0708f',
  },
  violet: {
    bg: 'bg-[#b5adf2]',
    text: 'text-[#1c163b]',
    dot: 'bg-[#1c163b]/40',
    swatch: '#8b7ff0',
  },
  cyan: {
    bg: 'bg-[#8fd9e3]',
    text: 'text-[#0e2d33]',
    dot: 'bg-[#0e2d33]/40',
    swatch: '#3fc6d8',
  },
  lime: {
    bg: 'bg-[#b2d498]',
    text: 'text-[#1b2e10]',
    dot: 'bg-[#1b2e10]/40',
    swatch: '#8fbf6b',
  },
};

export function ZoomHud() {
  const { zoomIn, zoomOut } = useReactFlow();
  const { zoom } = useViewport();

  return (
    <div className="absolute bottom-5 right-5 z-25 flex items-center bg-[#14161d] border border-white/[0.09] rounded-full p-1 gap-0.5 shadow-xl">
      <button
        type="button"
        onClick={() => zoomOut({ duration: 200 })}
        className="w-7 h-7 rounded-full flex items-center justify-center text-[#8a8b9a] hover:bg-white/[0.045] hover:text-[#e8e8ee] cursor-pointer"
      >
        −
      </button>
      <span className="font-mono text-[11px] text-[#8a8b9a] w-[42px] text-center select-none">
        {Math.round(zoom * 100)}%
      </span>
      <button
        type="button"
        onClick={() => zoomIn({ duration: 200 })}
        className="w-7 h-7 rounded-full flex items-center justify-center text-[#8a8b9a] hover:bg-white/[0.045] hover:text-[#e8e8ee] cursor-pointer"
      >
        +
      </button>
    </div>
  );
}

/**
 * The text of a note. React does not control it: a new text from someone else would move the
 * cursor, so it is written in only while nobody types here, and merged with what was typed.
 */
function NoteText({ note, canEdit }: { note: StickyNote; canEdit: boolean }) {
  const updateNote = useArchitectureStore((s) => s.updateNote);
  const ref = useRef<HTMLDivElement>(null);
  /** The text in the element, before the edit that is being made. */
  const shown = useRef('');

  const show = () => {
    if (!ref.current || ref.current.textContent === note.text) return;
    ref.current.textContent = note.text;
    shown.current = note.text;
  };
  useEffect(() => {
    if (document.activeElement !== ref.current) show();
  }, [note.text]);

  return (
    <div
      ref={ref}
      contentEditable={canEdit}
      suppressContentEditableWarning
      spellCheck={false}
      onPointerDown={(e) => e.stopPropagation()}
      onInput={(e) => {
        const text = e.currentTarget.textContent ?? '';
        updateNote(note.id, { text }, shown.current);
        shown.current = text;
      }}
      onBlur={show}
      className="min-h-[1.45em] px-3 pb-3 pt-0.5 outline-none break-words select-text"
    />
  );
}

function StickyNoteCard({ note }: { note: StickyNote }) {
  const { updateNote, deleteNote, setDragging, canEdit } = useArchitectureStore();
  const place = useArchitectureStore((s) => s.dragging[note.id]) ?? note;
  const { getZoom } = useReactFlow();
  const theme = NOTE_THEMES[note.color ?? 'yellow'] ?? NOTE_THEMES.yellow;

  const startDrag = (e: React.PointerEvent) => {
    if (!canEdit || (e.target as HTMLElement).closest('button')) return;
    e.stopPropagation();
    const start = { x: e.clientX, y: e.clientY };
    const zoom = getZoom() || 1;
    let position = { x: note.x, y: note.y };

    const move = (ev: PointerEvent) => {
      position = {
        x: Math.round(note.x + (ev.clientX - start.x) / zoom),
        y: Math.round(note.y + (ev.clientY - start.y) / zoom),
      };
      setDragging({ [note.id]: position });
      liveChannel()?.setDrag({ [note.id]: position });
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      liveChannel()?.setDrag(null);
      if (position.x !== note.x || position.y !== note.y) updateNote(note.id, position);
      setDragging({ [note.id]: null });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  return (
    <div
      style={{ left: place.x, top: place.y }}
      className={`group/note pointer-events-auto absolute w-[190px] min-h-[108px] ${theme.bg} ${theme.text} rounded-lg shadow-[0_14px_28px_-14px_rgba(0,0,0,0.5)] text-[12.5px] leading-[1.45] transition-colors duration-150`}
    >
      <div
        onPointerDown={startDrag}
        className={`h-[22px] px-2 flex items-center justify-end relative ${canEdit ? 'cursor-grab active:cursor-grabbing' : ''}`}
      >
        <span className="absolute inset-0 flex items-center justify-center gap-[3px] pointer-events-none">
          <span className={`w-[3px] h-[3px] rounded-full ${theme.dot}`} />
          <span className={`w-[3px] h-[3px] rounded-full ${theme.dot}`} />
          <span className={`w-[3px] h-[3px] rounded-full ${theme.dot}`} />
        </span>
        {canEdit && (
          <button
            type="button"
            onClick={() => deleteNote(note.id)}
            className="w-4 h-4 rounded-[5px] opacity-0 group-hover/note:opacity-60 hover:!opacity-100 hover:bg-black/10 flex items-center justify-center transition-opacity cursor-pointer"
            title="Delete note"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-[11px] h-[11px]">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        )}
      </div>
      <NoteText note={note} canEdit={canEdit} />
    </div>
  );
}

export function StickyNotesLayer({ onAddTable }: { onAddTable: () => void }) {
  const notes = useArchitectureStore((s) => s.notes);
  const canEdit = useArchitectureStore((s) => s.canEdit);
  const { x: vpX, y: vpY, zoom } = useViewport();

  return (
    <>
      {/* World-Space Container: Pans and zooms together with the ReactFlow canvas */}
      <div
        style={{
          transform: `translate(${vpX}px, ${vpY}px) scale(${zoom})`,
          transformOrigin: '0 0',
        }}
        className="absolute inset-0 pointer-events-none z-20"
      >
        {notes.map((note) => (
          <StickyNoteCard key={note.id} note={note} />
        ))}
      </div>

      {/* Bottom-Center "+ Add table" Pill */}
      <button
        type="button"
        hidden={!canEdit}
        onClick={onAddTable}
        className="absolute bottom-5 left-1/2 -translate-x-1/2 z-25 flex items-center gap-2 pl-3.5 pr-4 py-[9px] rounded-full bg-[#14161d] border border-white/[0.09] hover:border-[#e08a3c]/40 shadow-[0_10px_26px_-10px_rgba(0,0,0,0.6)] text-[13px] transition-colors cursor-pointer"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="#e08a3c"
          strokeWidth="1.8"
          className="w-[15px] h-[15px]"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
        Add table
      </button>

      {/* Bottom-Right Zoom HUD */}
      <ZoomHud />
    </>
  );
}
