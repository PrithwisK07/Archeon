import { StateCreator } from 'zustand';
import { deleteRows, findEntity } from '@zero-dollar/ir-core';
import { rowReference } from '../../lib/rowReference';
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
        let result = { added: 0, parents: [] as string[] };
        get().changeDesign((current) => {
          const { ir, ...rest } = seedTable(current, name, count);
          result = rest;
          return rest.added > 0 ? ir : current;
        });
        const { added, parents } = result;
        const also = parents.length > 0 ? ` Also filled ${parents.join(', ')}.` : '';
        get().showToast(
          added === 0
            ? `No more valid rows are possible in ${name}.`
            : `Added ${added} row${added === 1 ? '' : 's'} to ${name}.${also}`
        );
      }),

    updateTableRow: (name, index, column, text) =>
      attempt(() => {
        const find = rowReference(get().present, name, index);
        get().changeDesign((ir) => editCell(ir, name, find(ir), column, text));
      }),

    deleteTableRow: (name, index) =>
      void attempt(() => {
        const find = rowReference(get().present, name, index);
        let cascaded = 0;
        get().changeDesign((current) => {
          const result = deleteRows(current, name, [find(current)]);
          cascaded = result.cascaded;
          return result.ir;
        });
        get().showToast(cascaded > 0 ? `Row deleted, with ${cascaded} linked row(s).` : 'Row deleted.');
      }),

    clearTableData: (name) =>
      void attempt(() => {
        let cascaded = 0;
        get().changeDesign((current) => {
          const rows = findEntity(current, name)?.seedData ?? [];
          if (rows.length === 0) return current;
          const result = deleteRows(current, name, rows.map((_, i) => i));
          cascaded = result.cascaded;
          return result.ir;
        });
        get().showToast(cascaded > 0 ? `Cleared ${name}, with ${cascaded} linked row(s).` : `Cleared ${name}.`);
      }),

    repairTableRows: (name) =>
      void attempt(() => {
        get().changeDesign((ir) => repairRows(ir, name));
        get().showToast(`Replaced the invalid values in ${name}.`);
      }),
  };
};
