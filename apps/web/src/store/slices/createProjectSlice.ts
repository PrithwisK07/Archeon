import { StateCreator } from 'zustand';
import { mergeText } from '../../lib/collab/merge';
import type { ChatMessage, Person, ProjectSlice, StoreState } from '../types';

/** Typing is sent in small batches, so a fast typist does not send every key. */
const TYPING_DELAY = 250;

/** A chat message with its author, so everyone sees who asked. */
export const signMessage = (message: Omit<ChatMessage, 'id' | 'author'>, me: Person | null): ChatMessage => ({
  ...message,
  id: crypto.randomUUID(),
  author: me ? { id: me.id, name: me.name, color: me.color } : undefined,
});

export const createProjectSlice: StateCreator<StoreState, [], [], ProjectSlice> = (set, get) => ({
  customFiles: {},
  exportedRepoUrl: null,
  chatHistory: [],
  me: null,
  people: [],
  canEdit: false,

  setAccess: (people, me) => set({ people, me, canEdit: me.role !== 'viewer' }),

  setExportedRepoUrl: (repoUrl) => get().change((document) => ({ ...document, repoUrl }), { undoable: false }),

  addChatMessage: (message) => {
    const { me, canEdit, change } = get();
    if (!canEdit) return;
    const added = signMessage(message, me);
    change((document) => ({ ...document, chat: [...document.chat, added] }), { undoable: false });
  },

  updateCustomFile: (path, content, original) =>
    get().change(
      (document) => ({
        ...document,
        // Others may be typing in this file too. Until its first edit, everyone starts from the generated text.
        files: { ...document.files, [path]: mergeText(original, content, document.files[path] ?? original) },
      }),
      { undoable: false, delay: TYPING_DELAY }
    ),

  resetCustomFile: (path) =>
    get().change((document) => {
      const { [path]: _, ...files } = document.files;
      return { ...document, files };
    }),
});
