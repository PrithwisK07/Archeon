import { create } from 'zustand';
import type { Point } from './projectDocument';

/** One open tab of someone on this project. One person can have several. */
export interface Peer {
  clientId: string;
  userId: string;
  /** The table they have selected, by table ID. */
  selected: string | null;
  /** They are waiting for Copilot. */
  asking: boolean;
}

export interface Cursor extends Point {
  /** Milliseconds since their previous message, so the movement can be drawn just as slowly. */
  glide: number;
}

export interface Caret {
  path: string;
  offset: number;
}

interface LiveState {
  connected: boolean;
  /** Everyone else, without this tab. */
  peers: Record<string, Peer>;
  cursors: Record<string, Cursor>;
  carets: Record<string, Caret>;
  /** Tables that Copilot has just changed, and for whom. */
  copilotMarks: Record<string, string>;
  reset: () => void;
}

const EMPTY = { connected: false, peers: {}, cursors: {}, carets: {}, copilotMarks: {} };

/**
 * What only matters while people are online. It is kept apart from the project, because a
 * cursor that moves twenty times a second must not redraw everything that shows the design.
 */
export const useLiveStore = create<LiveState>()((set) => ({ ...EMPTY, reset: () => set(EMPTY) }));
