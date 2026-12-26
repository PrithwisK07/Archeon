import { StateCreator } from 'zustand';
import { deleteRows, findEntity } from '@zero-dollar/ir-core';
import { editCell, repairRows, seedTable } from '../../lib/sampleData';
import type { DataEngineSlice, StoreState } from '../types';

export const createDataEngineSlice: StateCreator<StoreState, [], [], DataEngineSlice> = (_set, get) => {
  /** Runs a row operation, and shows the reason when a constraint refuses it. */
  const attempt = (run: () => void): boolean => {
    try {
      run();
      return true;
    } catch (error) {
      get().showToast(error instanceof Error ? error.message : 'That change was not possible.');
      return false;
    }
  };

  return {
    seedTableData: (name, count = 5) =>
      void attempt(() => {
        const { present, commit, showToast } = get();
        const { ir, added, parents } = seedTable(present, name, count);
        if (added > 0) commit(ir);
        const also = parents.length > 0 ? ` Also filled ${parents.join(', ')}.` : '';
        showToast(
          added === 0
            ? `No more valid rows are possible in ${name}.`
            : `Added ${added} row${added === 1 ? '' : 's'} to ${name}.${also}`
        );
      }),

    updateTableRow: (name, index, column, text) =>
      attempt(() => {
        const { present, commit } = get();
        commit(editCell(present, name, index, column, text));
      }),

    deleteTableRow: (name, index) =>
      void attempt(() => {
        const { present, commit, showToast } = get();
        const { ir, cascaded } = deleteRows(present, name, [index]);
        commit(ir);
        showToast(cascaded > 0 ? `Row deleted, with ${cascaded} linked row(s).` : 'Row deleted.');
      }),

    clearTableData: (name) =>
      void attempt(() => {
        const { present, commit, showToast } = get();
        const rows = findEntity(present, name)?.seedData ?? [];
        if (rows.length === 0) return;
        const { ir, cascaded } = deleteRows(present, name, rows.map((_, i) => i));
        commit(ir);
        showToast(cascaded > 0 ? `Cleared ${name}, with ${cascaded} linked row(s).` : `Cleared ${name}.`);
      }),

    repairTableRows: (name) =>
      void attempt(() => {
        const { present, commit, showToast } = get();
        commit(repairRows(present, name));
        showToast(`Replaced the invalid values in ${name}.`);
      }),
  };
};
