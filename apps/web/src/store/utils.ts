import { Node } from 'reactflow';
import type { CanonicalIR } from '@zero-dollar/ir-core';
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

export const syncUINodes = (newIR: CanonicalIR, currentNodes: Node<UINodeData>[]): Node<UINodeData>[] => {
  const nodeMap = new Map(currentNodes.map((n) => [n.id, n]));
  const generatedNodes = ReactFlowAdapter.generateNodes(newIR);

  return generatedNodes.map((newNode) => {
    const existingNode =
      nodeMap.get(newNode.id) ??
      // A renamed table has a new node ID but keeps its place.
      currentNodes.find((n) => n.data.entity.id === newNode.data.entity.id);
    return existingNode
      ? {
          ...newNode,
          position: existingNode.position,
          selected: existingNode.selected,
        }
      : newNode;
  });
};
