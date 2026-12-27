import { StateCreator } from 'zustand';
import { applyNodeChanges } from 'reactflow';
import type { CanonicalIR } from '@zero-dollar/ir-core';
import { mergeText } from '../../lib/collab/merge';
import { gridPosition } from '../projectDocument';
import type { CanvasSlice, StickyNote, StickyNoteColor, StoreState } from '../types';

const NOTE_COLORS: StickyNoteColor[] = ['yellow', 'amber', 'rose', 'violet', 'cyan', 'lime'];

export const createCanvasSlice: StateCreator<StoreState, [], [], CanvasSlice> = (set, get) => {
  const changeNotes = (edit: (notes: StickyNote[]) => StickyNote[], delay?: number) => {
    try {
      get().change((document) => ({ ...document, ir: { ...document.ir, notes: edit(document.ir.notes ?? []) } as CanonicalIR }), { delay });
      return true;
    } catch (error) {
      get().showToast(error instanceof Error ? error.message : 'That change was not possible.');
      return false;
    }
  };

  return {
    nodes: [],
    canvasMode: 'select',
    notes: [],
    dragging: {},

    setCanvasMode: (mode) => set({ canvasMode: mode }),

    addNote: () => {
      const note = {
        id: `note_${crypto.randomUUID()}`,
        x: 220 + Math.round(Math.random() * 80),
        y: 160 + Math.round(Math.random() * 80),
        text: 'New note — click to edit',
      };
      if (changeNotes((notes) => [...notes, { ...note, color: NOTE_COLORS[notes.length % NOTE_COLORS.length] }])) {
        get().showToast('Note added to canvas');
      }
    },

    updateNote: (id, { text, ...patch }, original = '') => {
      changeNotes(
        (notes) =>
          notes.map((n) => (n.id === id ? { ...n, ...patch, text: text === undefined ? n.text : mergeText(original, text, n.text) } : n)),
        text === undefined ? 0 : 250
      );
    },

    deleteNote: (id) => {
      if (changeNotes((notes) => notes.filter((n) => n.id !== id))) get().showToast('Note deleted');
    },

    autoArrangeNodes: () => {
      const { change, showToast } = get();
      try {
        change((document) => ({
          ...document,
          layout: Object.fromEntries(document.ir.entities.map((e, i) => [e.id, gridPosition(i)])),
        }));
        showToast('Tables auto-arranged');
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'That change was not possible.');
      }
    },

    onNodesChange: (changes) => set({ nodes: applyNodeChanges(changes, get().nodes) }),

    setDragging: (positions) =>
      set((state) => {
        const dragging = { ...state.dragging };
        for (const [id, position] of Object.entries(positions)) {
          if (position) dragging[id] = position;
          else delete dragging[id];
        }
        return {
          dragging,
          nodes: state.nodes.map((node) => {
            const id = node.data.entity.id!;
            // Whoever holds the table here decides where it is until they let go.
            if (!(id in positions) || node.dragging) return node;
            return { ...node, position: dragging[id] ?? state.layout[id] ?? node.position };
          }),
        };
      }),

    moveTables: (positions) =>
      get().change((document) => {
        const known = Object.entries(positions).filter(([id]) => document.ir.entities.some((e) => e.id === id));
        return { ...document, layout: { ...document.layout, ...Object.fromEntries(known) } };
      }),
  };
};
