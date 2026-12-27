import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabase } from '../supabase/client';
import { useArchitectureStore } from '../../store/architectureStore';
import { useLiveStore, type Caret, type Peer } from '../../store/liveStore';
import type { Point } from '../../store/projectDocument';
import { sendInterval, throttle } from './messageBudget';
import type { Change } from './syncEngine';

/** Sent often, so the keys are short: client, cursor, and what is being dragged. */
interface MoveMessage {
  c: string;
  at: [number, number] | null;
  drag?: Record<string, [number, number]>;
}
type Presence = Pick<Peer, 'userId' | 'selected' | 'asking'>;

const PRESENCE_INTERVAL_MS = 1000;
const STILL_MOVING_MS = 1500;
/** Someone who closed their laptop in the middle of a drag must not hold a table forever. */
const DRAG_TIMEOUT_MS = 4000;
const COPILOT_MARK_MS = 5000;
const FASTEST_GLIDE_MS = 50;
const SLOWEST_GLIDE_MS = 400;

export interface LiveHandlers {
  onChange: (change: Change) => void;
  onAccess: () => void;
  /** Runs each time the connection is there again, when edits may have been missed. */
  onConnected: () => void;
}

/**
 * The live connection of one tab. Edits arrive on a channel that only the database can write
 * to. Cursors, drags and presence go straight from browser to browser and are never stored.
 */
export class LiveChannel {
  readonly clientId = crypto.randomUUID();
  private channels: RealtimeChannel[] = [];
  private live: RealtimeChannel | null = null;
  private presence: Presence;
  private move: MoveMessage;
  private lastMove = new Map<string, number>();
  private dragTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private disposed = false;
  private connection = 0;

  private readonly sendMove = throttle<null>(
    () => this.send('move', this.move),
    () => {
      const now = Date.now();
      const moving = [...this.lastMove.values()].filter((at) => now - at < STILL_MOVING_MS).length;
      return sendInterval(this.peerCount() + 1, moving + 1);
    }
  );
  private readonly sendCaret = throttle<Caret | null>(
    (caret) => this.send('caret', { c: this.clientId, caret }),
    () => 2 * sendInterval(this.peerCount() + 1, 1)
  );
  private readonly sendPresence = throttle<null>(
    () => void this.live?.track(this.presence),
    () => PRESENCE_INTERVAL_MS
  );

  constructor(
    private readonly projectId: string,
    userId: string,
    private readonly handlers: LiveHandlers
  ) {
    this.presence = { userId, selected: null, asking: false };
    this.move = { c: this.clientId, at: null };
  }

  /** Joins the channels of this access version, leaving any earlier ones. */
  async connect(version: number): Promise<void> {
    const connection = ++this.connection;
    await this.leave();
    const supabase = getSupabase();
    // Private channels check the user's token, which the client may not have passed on yet.
    await supabase.realtime.setAuth();
    if (this.disposed || connection !== this.connection) return;

    const topic = `project:${this.projectId}:${version}`;
    const changes = supabase
      .channel(`${topic}:changes`, { config: { private: true } })
      .on('broadcast', { event: 'change' }, ({ payload }) => this.handlers.onChange(payload as Change))
      .on('broadcast', { event: 'access' }, () => this.handlers.onAccess());
    const live = supabase
      .channel(`${topic}:live`, { config: { private: true, presence: { key: this.clientId } } })
      .on('presence', { event: 'sync' }, () => this.readPresence(live))
      .on('broadcast', { event: 'move' }, ({ payload }) => this.receiveMove(payload as MoveMessage))
      .on('broadcast', { event: 'caret' }, ({ payload }) => this.receiveCaret(payload as { c: string; caret: Caret | null }))
      .on('broadcast', { event: 'copilot' }, ({ payload }) => this.receiveCopilot(payload as { c: string; tables: string[] }));
    this.channels = [changes, live];

    changes.subscribe((status) => {
      if (this.disposed || this.channels[0] !== changes) return;
      const connected = status === 'SUBSCRIBED';
      useLiveStore.setState({ connected });
      if (connected) this.handlers.onConnected();
    });
    live.subscribe((status) => {
      if (this.disposed || this.channels[1] !== live) return;
      this.live = status === 'SUBSCRIBED' ? live : null;
      if (this.live) void live.track(this.presence);
      else useLiveStore.setState({ peers: {}, cursors: {}, carets: {} });
    });
  }

  dispose(): void {
    this.disposed = true;
    this.sendMove.cancel();
    this.sendCaret.cancel();
    this.sendPresence.cancel();
    this.dragTimers.forEach(clearTimeout);
    void this.leave();
    useLiveStore.getState().reset();
  }

  /** `at` is in canvas coordinates, or null when the pointer has left the canvas. */
  setCursor(at: Point | null): void {
    this.move = { ...this.move, at: at && [Math.round(at.x), Math.round(at.y)] };
    this.sendMove.send(null);
  }

  /** Shows others a drag as it happens. Null ends it; the final place arrives as an edit. */
  setDrag(positions: Record<string, Point> | null): void {
    const { drag: _, ...rest } = this.move;
    this.move = positions
      ? { ...rest, drag: Object.fromEntries(Object.entries(positions).map(([id, p]) => [id, [Math.round(p.x), Math.round(p.y)]])) }
      : rest;
    if (positions) this.sendMove.send(null);
  }

  setCaret(caret: Caret | null): void {
    this.sendCaret.send(caret);
  }

  setPresence(update: Partial<Omit<Presence, 'userId'>>): void {
    const next = { ...this.presence, ...update };
    if (next.selected === this.presence.selected && next.asking === this.presence.asking) return;
    this.presence = next;
    this.sendPresence.send(null);
  }

  /** Marks the tables that Copilot changed for this user, here and for everyone else. */
  markCopilotChanges(tables: string[]): void {
    if (tables.length === 0) return;
    const message = { c: this.clientId, tables };
    this.showCopilotMarks(this.presence.userId, tables);
    this.send('copilot', message);
  }

  private peerCount(): number {
    return Object.keys(useLiveStore.getState().peers).length;
  }

  private send(event: string, payload: object): void {
    // Nobody is there to see it, and messages are limited.
    if (this.live && this.peerCount() > 0) void this.live.send({ type: 'broadcast', event, payload });
  }

  private async leave(): Promise<void> {
    const old = this.channels;
    this.channels = [];
    this.live = null;
    await Promise.all(old.map((channel) => getSupabase().removeChannel(channel)));
  }

  private readPresence(channel: RealtimeChannel): void {
    const known = new Set(useArchitectureStore.getState().people.map((p) => p.id));
    const peers: Record<string, Peer> = {};
    let hasStranger = false;
    for (const [clientId, entries] of Object.entries(channel.presenceState<Presence>())) {
      const latest = entries.at(-1);
      if (!latest || clientId === this.clientId) continue;
      hasStranger ||= !known.has(latest.userId);
      peers[clientId] = { clientId, userId: latest.userId, selected: latest.selected, asking: latest.asking };
    }
    const online = <T>(entries: Record<string, T>) => Object.fromEntries(Object.entries(entries).filter(([id]) => id in peers));
    useLiveStore.setState((s) => ({ peers, cursors: online(s.cursors), carets: online(s.carets) }));
    for (const id of this.lastMove.keys()) if (!(id in peers)) this.lastMove.delete(id);
    // Names come from the database, never from what a browser says about itself.
    if (hasStranger) this.handlers.onAccess();
  }

  private receiveMove({ c, at, drag }: MoveMessage): void {
    if (c === this.clientId) return;
    const now = Date.now();
    const glide = Math.min(Math.max(now - (this.lastMove.get(c) ?? 0), FASTEST_GLIDE_MS), SLOWEST_GLIDE_MS);
    this.lastMove.set(c, now);
    useLiveStore.setState(({ cursors: { [c]: _, ...others } }) => ({
      cursors: at ? { ...others, [c]: { x: at[0], y: at[1], glide } } : others,
    }));
    if (!drag) return;
    useArchitectureStore.getState().setDragging(Object.fromEntries(Object.entries(drag).map(([id, [x, y]]) => [id, { x, y }])));
    for (const id of Object.keys(drag)) {
      clearTimeout(this.dragTimers.get(id));
      this.dragTimers.set(id, setTimeout(() => useArchitectureStore.getState().setDragging({ [id]: null }), DRAG_TIMEOUT_MS));
    }
  }

  private receiveCaret({ c, caret }: { c: string; caret: Caret | null }): void {
    if (c === this.clientId) return;
    useLiveStore.setState(({ carets: { [c]: _, ...others } }) => ({ carets: caret ? { ...others, [c]: caret } : others }));
  }

  private receiveCopilot({ c, tables }: { c: string; tables: string[] }): void {
    const peer = useLiveStore.getState().peers[c];
    if (peer) this.showCopilotMarks(peer.userId, tables);
  }

  private showCopilotMarks(userId: string, tables: string[]): void {
    useLiveStore.setState((s) => ({ copilotMarks: { ...s.copilotMarks, ...Object.fromEntries(tables.map((id) => [id, userId])) } }));
    setTimeout(() => {
      useLiveStore.setState((s) => ({
        copilotMarks: Object.fromEntries(Object.entries(s.copilotMarks).filter(([id]) => !tables.includes(id))),
      }));
    }, COPILOT_MARK_MS);
  }
}

let current: LiveChannel | null = null;

/** The connection of the open project. Components use it without knowing whether there is one. */
export const liveChannel = () => current;
export const setLiveChannel = (channel: LiveChannel | null) => {
  current = channel;
};
