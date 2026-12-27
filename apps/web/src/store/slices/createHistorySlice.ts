import { StateCreator } from 'zustand';
import { EMPTY_IR, applyActions, validateIR, type CanonicalIR } from '@zero-dollar/ir-core';
import { sameJson } from '../../lib/collab/patch';
import { carryRows } from '../../lib/sampleData';
import { prepareDocument, replayStep, withDesign, type ReadyDocument } from '../projectDocument';
import type { HistorySlice, StoreState } from '../types';
import { syncUINodes } from '../utils';

const HISTORY_LIMIT = 50;

export const createHistorySlice: StateCreator<StoreState, [], [], HistorySlice> = (set, get) => {
  /** Takes the last step of `from` back, and puts its opposite on the other stack. */
  const replay = (from: 'past' | 'future', to: 'past' | 'future', nothing: string) => {
    const { [from]: steps, [to]: others, change, session, showToast } = get();
    const step = steps.at(-1);
    if (!step) return showToast(nothing);
    const before = session!.document as ReadyDocument;
    set({ [from]: steps.slice(0, -1) });
    try {
      const [start, end] = from === 'past' ? [step.after, step.before] : [step.before, step.after];
      change((document) => replayStep(start, end, document), { undoable: false });
    } catch (error) {
      return showToast(error instanceof Error ? error.message : 'That change was not possible.');
    }
    const after = session!.document as ReadyDocument;
    if (after === before) return showToast('Someone has changed this since. Nothing was undone.');
    set({ [to]: [...others, from === 'past' ? { before: after, after: before } : { before, after }] });
  };

  return {
    projectName: 'untitled-workspace',
    past: [],
    future: [],
    present: EMPTY_IR,
    layout: {},
    syncStatus: 'synced',
    session: null,

    setSyncStatus: (status) => set({ syncStatus: status }),

    startSession: (session, name) => {
      const { document, changes } = prepareDocument(session.document);
      set({
        session,
        projectName: name,
        nodes: [],
        dragging: {},
        past: [],
        future: [],
        syncStatus: 'synced',
        inspectorTarget: null,
        activeRoutineId: null,
        activeTableName: null,
        isApiPlaygroundOpen: false,
        isCopilotOpen: false,
        toastMessage: null,
      });
      get().showDocument(document);
      // Not `change`: a viewer sees the repaired project too, but only an editor's copy is saved.
      session.edit((stored) => prepareDocument(stored).document);

      const problems = validateIR(document.ir).length;
      if (problems > 0) get().showToast(`This project has ${problems} schema problem(s) to fix before export.`);
      else if (changes.length > 0) get().showToast(changes.length === 1 ? changes[0] : `Updated this project: ${changes.length} changes.`);
    },

    showDocument: (document) => {
      const { present, nodes, layout, notes, inspectorTarget, activeTableName } = get();
      const ir = document.ir ?? EMPTY_IR;
      const newNotes = ir.notes ?? [];

      // Once the final place of something dragged is known, it counts from then on.
      const place = (id: string, l: typeof layout, n: typeof notes) => l[id] ?? n.find((note) => note.id === id);
      const dragging = Object.fromEntries(
        Object.entries(get().dragging).filter(([id]) => {
          const [before, after] = [place(id, layout, notes), place(id, document.layout, newNotes)];
          return before?.x === after?.x && before?.y === after?.y;
        })
      );

      // IDs survive renames, so open panels follow the table or column they show, whoever renamed it.
      const follow = (table: string | null | undefined) => {
        const id = present.entities.find((e) => e.name === table)?.id;
        return ir.entities.find((e) => e.id === id);
      };
      const inspected = follow(inspectorTarget?.entityName);
      const fieldId = present.entities
        .find((e) => e.name === inspectorTarget?.entityName)
        ?.fields.find((f) => f.name === inspectorTarget?.fieldName)?.id;
      const inspectedField = inspected?.fields.find((f) => f.id === fieldId);

      set({
        present: ir,
        layout: document.layout,
        notes: newNotes,
        dragging,
        nodes: ir === present && document.layout === layout ? nodes : syncUINodes(ir, document.layout, dragging, nodes),
        chatHistory: document.chat,
        customFiles: document.files,
        exportedRepoUrl: document.repoUrl,
        activeTableName: activeTableName ? (follow(activeTableName)?.name ?? null) : null,
        inspectorTarget: inspected && inspectedField ? { entityName: inspected.name, fieldName: inspectedField.name } : null,
      });
    },

    change: (edit, { undoable = true, delay } = {}) => {
      const { session, canEdit } = get();
      if (!session) throw new Error('No project is open.');
      if (!canEdit) throw new Error('You can view this project, but not change it.');
      const before = session.document as ReadyDocument;
      session.edit((document) => edit(document as ReadyDocument), delay);
      const after = session.document as ReadyDocument;
      if (undoable && after !== before) {
        set((state) => ({ past: [...state.past, { before, after }].slice(-HISTORY_LIMIT), future: [] }));
      }
    },

    changeDesign: (edit) => get().change((document) => withDesign(document, edit(document.ir))),

    applySchema: (actions) => {
      let notes: string[] = [];
      get().changeDesign((current: CanonicalIR) => {
        const result = applyActions(current, typeof actions === 'function' ? actions(current) : actions);
        notes = result.notes;
        return sameJson(result.ir, current) ? current : carryRows(result.ir);
      });
      return notes;
    },

    dispatch: (actions, success) => {
      const { applySchema, showToast } = get();
      try {
        const notes = applySchema(Array.isArray(actions) || typeof actions === 'function' ? actions : [actions]);
        const message = [success, ...notes].filter(Boolean).join(' ');
        if (message) showToast(message);
        return true;
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'That change was not possible.');
        return false;
      }
    },

    undo: () => replay('past', 'future', 'Nothing to undo'),
    redo: () => replay('future', 'past', 'Nothing to redo'),
  };
};
