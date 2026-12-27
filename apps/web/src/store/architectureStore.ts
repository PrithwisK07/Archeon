import { create } from 'zustand';
import { StoreState } from './types';
import { createUISlice } from './slices/createUISlice';
import { createCanvasSlice } from './slices/createCanvasSlice';
import { createProjectSlice } from './slices/createProjectSlice';
import { createDataEngineSlice } from './slices/createDataEngineSlice';
import { createHistorySlice } from './slices/createHistorySlice';

export const createArchitectureStore = () => create<StoreState>()((...a) => ({
  ...createUISlice(...a),
  ...createCanvasSlice(...a),
  ...createProjectSlice(...a),
  ...createDataEngineSlice(...a),
  ...createHistorySlice(...a),
}));

export const useArchitectureStore = createArchitectureStore();

export * from './types'; 