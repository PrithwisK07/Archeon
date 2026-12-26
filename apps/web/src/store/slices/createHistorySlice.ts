import { StateCreator } from 'zustand';
import {
  EMPTY_IR,
  applyActions,
  normalizeIR,
  validateIR,
  type CanonicalIR,
} from '@zero-dollar/ir-core';
import { moveCustomFiles } from '@zero-dollar/compiler';
import { ReactFlowAdapter } from '../../lib/reactFlowAdapter';
import { carryRows } from '../../lib/sampleData';
import type { HistorySlice, StoreState } from '../types';
import { normalizeNotes, syncUINodes } from '../utils';

const HISTORY_LIMIT = 50;

export const createHistorySlice: StateCreator<StoreState, [], [], HistorySlice> = (set, get) => {
  /** Shows `ir` everywhere without touching the undo history. */
  const show = (ir: CanonicalIR) => ({
    present: ir,
    customFiles: moveCustomFiles(get().customFiles, get().present, ir),
    notes: normalizeNotes(ir.notes),
    nodes: syncUINodes(ir, get().nodes),
  });

  return {
    projectName: 'untitled-workspace',
    past: [],
    present: EMPTY_IR,
    future: [],
    syncStatus: 'synced',

    setSyncStatus: (status) => set({ syncStatus: status }),

    loadProjectState: ({ ir, chatHistory, customFiles, repoUrl, name }) => {
      const { ir: normalized, changes } = normalizeIR(ir);
      const loaded = carryRows({ ...normalized, notes: normalizeNotes(normalized.notes) });
      set({
        present: loaded,
        nodes: ReactFlowAdapter.generateNodes(loaded),
        notes: normalizeNotes(loaded.notes),
        past: [],
        future: [],
        syncStatus: 'synced',
        chatHistory: chatHistory || [],
        customFiles: customFiles || {},
        exportedRepoUrl: repoUrl || null,
        projectName: name || 'untitled-workspace',
        inspectorTarget: null,
        activeRoutineId: null,
        activeTableName: null,
        isApiPlaygroundOpen: false,
        isCopilotOpen: false,
        toastMessage: null,
      });
      const problems = validateIR(loaded).length;
      if (problems > 0) get().showToast(`This project has ${problems} schema problem(s) to fix before export.`);
      else if (changes.length > 0) get().showToast(changes.length === 1 ? changes[0] : `Updated this project: ${changes.length} changes.`);
    },

    commit: (ir) => {
      const { past, present } = get();
      if (ir === present) return;
      set({ ...show(ir), past: [...past, present].slice(-HISTORY_LIMIT), future: [] });
    },

    applySchema: (actions) => {
      const { present, commit, inspectorTarget, activeTableName } = get();
      const { ir, notes } = applyActions(present, actions);
      if (ir === present) return notes;
      commit(carryRows(ir));

      // IDs survive renames, so open panels follow the table or column they show.
      const follow = (table: string | undefined) => {
        const before = present.entities.find((e) => e.name === table);
        return ir.entities.find((e) => e.id === before?.id);
      };
      const inspected = follow(inspectorTarget?.entityName);
      const fieldId = present.entities
        .find((e) => e.name === inspectorTarget?.entityName)
        ?.fields.find((f) => f.name === inspectorTarget?.fieldName)?.id;
      const inspectedField = inspected?.fields.find((f) => f.id === fieldId);
      set({
        activeTableName: activeTableName ? (follow(activeTableName)?.name ?? null) : null,
        inspectorTarget:
          inspected && inspectedField ? { entityName: inspected.name, fieldName: inspectedField.name } : null,
      });
      return notes;
    },

    dispatch: (actions, success) => {
      const { applySchema, showToast } = get();
      try {
        const notes = applySchema(Array.isArray(actions) ? actions : [actions]);
        const message = [success, ...notes].filter(Boolean).join(' ');
        if (message) showToast(message);
        return true;
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'That change was not possible.');
        return false;
      }
    },

    undo: () => {
      const { past, present, future, showToast } = get();
      const previous = past.at(-1);
      if (!previous) return showToast('Nothing to undo');
      set({ ...show(previous), past: past.slice(0, -1), future: [present, ...future] });
    },

    redo: () => {
      const { past, present, future, showToast } = get();
      if (future.length === 0) return showToast('Nothing to redo');
      set({ ...show(future[0]), past: [...past, present], future: future.slice(1) });
    },
  };
};
