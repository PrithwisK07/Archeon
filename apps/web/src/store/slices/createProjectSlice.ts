import { StateCreator } from 'zustand';
import type { ProjectSlice, StoreState } from '../types';

export const createProjectSlice: StateCreator<StoreState, [], [], ProjectSlice> = (set) => ({
  customFiles: {},
  exportedRepoUrl: null,
  chatHistory: [],

  setExportedRepoUrl: (url) => set({ exportedRepoUrl: url }),

  addChatMessage: (message) =>
    set((state) => ({
      chatHistory: [...state.chatHistory, { ...message, id: crypto.randomUUID() }],
    })),

  updateCustomFile: (path, content) =>
    set((state) =>
      state.customFiles[path] === content
        ? state
        : { customFiles: { ...state.customFiles, [path]: content } }
    ),

  resetCustomFile: (path) =>
    set((state) => {
      const { [path]: _, ...customFiles } = state.customFiles;
      return { customFiles };
    }),
});
