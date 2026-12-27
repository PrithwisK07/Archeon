import type { CanonicalIR, SchemaAction, StickyNote, StickyNoteColor } from '@zero-dollar/ir-core';
import type { Node, NodeChange } from 'reactflow';
import type { UINodeData } from '../lib/reactFlowAdapter';
import type { Edit, SyncEngine, SyncStatus } from '../lib/collab/syncEngine';
import type { Point, ProjectDocument, ReadyDocument } from './projectDocument';

export type ProjectRole = 'owner' | 'editor' | 'viewer';

/** Someone with access to the project. The database assigns the colour, so it is the same for everyone. */
export interface Person {
  id: string;
  name: string;
  color: number;
  role: ProjectRole;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'ai' | 'warn';
  content: string;
  /** Who wrote it, or for Copilot's messages who asked. Missing in older messages. */
  author?: Pick<Person, 'id' | 'name' | 'color'>;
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

/** Actions, or a function that makes them for the current design, for example with a name that is free. */
export type ActionSource = SchemaAction[] | ((ir: CanonicalIR) => SchemaAction[]);

export type Session = SyncEngine<ProjectDocument>;

export interface HistorySlice {
  projectName: string;
  /** Your own steps. Others' changes are never undone from here. */
  past: Step[];
  future: Step[];
  present: CanonicalIR;
  layout: ProjectDocument['layout'];
  syncStatus: SyncStatus;
  setSyncStatus: (status: SyncStatus) => void;
  session: Session | null;
  /** Replaces everything that belongs to a project, so nothing leaks from the last one. */
  startSession: (session: Session, name: string) => void;
  /** Shows the shared document. Called by the session after every change, whoever made it. */
  showDocument: (document: ProjectDocument) => void;
  /**
   * The only way shared state changes. `edit` runs now, and again if someone else's change
   * arrives first, so it must work from the document it is given. Throws if it is refused.
   */
  change: (edit: Edit<ReadyDocument>, options?: { undoable?: boolean; delay?: number }) => void;
  /** `change` for edits to the design alone. */
  changeDesign: (edit: Edit<CanonicalIR>) => void;
  /** Applies schema actions as one step. Throws, changing nothing, if any is refused. */
  applySchema: (actions: ActionSource) => string[];
  undo: () => void;
  redo: () => void;
  /** `applySchema` for buttons: shows `success` or the reason it failed, and returns which. */
  dispatch: (actions: SchemaAction | ActionSource, success?: string) => boolean;
}

export interface Step {
  before: ReadyDocument;
  after: ReadyDocument;
}

export interface CanvasSlice {
  nodes: Node<UINodeData>[];
  canvasMode: 'select' | 'pan';
  setCanvasMode: (mode: 'select' | 'pan') => void;
  notes: StickyNote[];
  addNote: () => void;
  /** `original` is the text that was edited to get `patch.text`. */
  updateNote: (id: string, patch: Partial<StickyNote>, original?: string) => void;
  deleteNote: (id: string) => void;
  autoArrangeNodes: () => void;
  onNodesChange: (changes: NodeChange[]) => void;
  /** Tables and notes that someone is dragging right now, by table ID or note ID. */
  dragging: Record<string, Point>;
  setDragging: (positions: Record<string, Point | null>) => void;
  /** Stores where tables were dropped. */
  moveTables: (positions: Record<string, Point>) => void;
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
  addChatMessage: (message: Omit<ChatMessage, 'id' | 'author'>) => void;
  me: Person | null;
  people: Person[];
  canEdit: boolean;
  setAccess: (people: Person[], me: Person) => void;
  /** `original` is the text that was edited to get `content`. */
  updateCustomFile: (path: string, content: string, original: string) => void;
  /** Goes back to the generated version. */
  resetCustomFile: (path: string) => void;
}

export type StoreState = UISlice & HistorySlice & CanvasSlice & DataEngineSlice & ProjectSlice;
