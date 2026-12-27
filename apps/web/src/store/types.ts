import type { CanonicalIR, SchemaAction, StickyNote, StickyNoteColor } from '@zero-dollar/ir-core';
import type { Node, NodeChange } from 'reactflow';
import type { UINodeData } from '../lib/reactFlowAdapter';
import type { SaveStatus } from '../lib/persistence/autosaver';

export interface ChatMessage {
  id: string;
  role: 'user' | 'ai' | 'warn';
  content: string;
}

export type { StickyNote, StickyNoteColor };

export interface InspectorTarget {
  entityName: string;
  fieldName: string;
}

export interface UISlice {
  isExplorerOpen: boolean;
  setIsExplorerOpen: (open: boolean) => void;
  isCopilotOpen: boolean;
  setIsCopilotOpen: (open: boolean) => void;
  inspectorTarget: InspectorTarget | null;
  openInspector: (entityName: string, fieldName: string) => void;
  closeInspector: () => void;
  activeRoutineId: string | null;
  setActiveRoutineId: (id: string | null) => void;
  activeTableName: string | null;
  setActiveTableName: (name: string | null) => void;
  isApiPlaygroundOpen: boolean;
  setIsApiPlaygroundOpen: (open: boolean) => void;
  toastMessage: string | null;
  showToast: (msg: string) => void;
}

export interface LoadedProject {
  ir: CanonicalIR | null;
  chatHistory: ChatMessage[] | null;
  customFiles: Record<string, string> | null;
  repoUrl: string | null;
  name: string | null;
}

export interface HistorySlice {
  projectName: string;
  past: CanonicalIR[];
  present: CanonicalIR;
  future: CanonicalIR[];
  syncStatus: SaveStatus;
  setSyncStatus: (status: SaveStatus) => void;
  /** Replaces everything that belongs to a project, so nothing leaks from the last one. */
  loadProjectState: (project: LoadedProject) => void;
  /** Makes `ir` the current state and adds an undo step. */
  commit: (ir: CanonicalIR) => void;
  /** Applies schema actions as one step. Throws, changing nothing, if any is refused. */
  applySchema: (actions: SchemaAction[]) => string[];
  undo: () => void;
  redo: () => void;
  /** `applySchema` for buttons: shows `success` or the reason it failed, and returns which. */
  dispatch: (actions: SchemaAction | SchemaAction[], success?: string) => boolean;
}

export interface CanvasSlice {
  nodes: Node<UINodeData>[];
  canvasMode: 'select' | 'pan';
  setCanvasMode: (mode: 'select' | 'pan') => void;
  notes: StickyNote[];
  addNote: () => void;
  updateNote: (id: string, patch: Partial<StickyNote>) => void;
  deleteNote: (id: string) => void;
  autoArrangeNodes: () => void;
  onNodesChange: (changes: NodeChange[]) => void;
}

export interface DataEngineSlice {
  seedTableData: (table: string, count?: number) => void;
  /** Returns false, leaving the row as it was, when the value is refused. */
  updateTableRow: (table: string, index: number, column: string, text: string) => boolean;
  deleteTableRow: (table: string, index: number) => void;
  clearTableData: (table: string) => void;
  repairTableRows: (table: string) => void;
}

export interface ProjectSlice {
  /** Files the user has written or changed, by path. Everything else is generated. */
  customFiles: Record<string, string>;
  exportedRepoUrl: string | null;
  chatHistory: ChatMessage[];
  setExportedRepoUrl: (url: string | null) => void;
  addChatMessage: (message: Omit<ChatMessage, 'id'>) => void;
  updateCustomFile: (path: string, content: string) => void;
  /** Goes back to the generated version. */
  resetCustomFile: (path: string) => void;
}

export type StoreState = UISlice & HistorySlice & CanvasSlice & DataEngineSlice & ProjectSlice;