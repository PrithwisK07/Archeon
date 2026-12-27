import { Node } from 'reactflow';
import type { CanonicalIR } from '@zero-dollar/ir-core';
import type { Point } from './projectDocument';
import { ReactFlowAdapter, UINodeData } from '../lib/reactFlowAdapter';
import type { StickyNote, StickyNoteColor } from './types';

export const normalizeNotes = (rawNotes?: any[]): StickyNote[] =>
  (rawNotes || []).map((n, i) => ({
    id: String(n?.id || `note_${Date.now()}_${i}`),
    x: typeof n?.x === 'number' ? n.x : 220,
    y: typeof n?.y === 'number' ? n.y : 160,
    text: String(n?.text ?? ''),
    color: (n?.color as StickyNoteColor) || 'yellow',
  }));

/** The canvas nodes for a design, keeping what the canvas knows about each table. */
export const syncUINodes = (
  ir: CanonicalIR,
  layout: Record<string, Point>,
  dragging: Record<string, Point>,
  currentNodes: Node<UINodeData>[]
): Node<UINodeData>[] => {
  // A renamed table has a new node ID, but the same table ID.
  const current = new Map(currentNodes.map((n) => [n.data.entity.id, n]));
  return ReactFlowAdapter.generateNodes(ir).map((node) => {
    const id = node.data.entity.id!;
    const existing = current.get(id);
    return {
      ...node,
      position: existing?.dragging ? existing.position : (dragging[id] ?? layout[id] ?? node.position),
      selected: existing?.selected,
      dragging: existing?.dragging,
    };
  });
};
