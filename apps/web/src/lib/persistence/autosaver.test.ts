import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Autosaver, type SaveResult, type SaveStatus } from './autosaver';

interface Doc {
  ir: object;
}

/** A project row that enforces revisions the way the database does. */
function createServer() {
  const server = {
    doc: null as Doc | null,
    revision: 0,
    latencyMs: 400,
    failing: false,
    saves: 0,
    async save(snapshot: Doc, revision: number): Promise<SaveResult> {
      await new Promise((r) => setTimeout(r, server.latencyMs));
      server.saves++;
      if (server.failing) throw new Error('offline');
      if (revision !== server.revision) return { ok: false, conflict: true };
      server.doc = snapshot;
      server.revision++;
      return { ok: true, revision: server.revision };
    },
  };
  return server;
}

function openTab(server: ReturnType<typeof createServer>) {
  let state: Doc = { ir: { v: 0 } };
  const statuses: SaveStatus[] = [];
  const saver = new Autosaver<Doc>({
    revision: server.revision,
    read: () => state,
    save: server.save,
    onStatus: (s) => statuses.push(s),
  });
  return {
    saver,
    statuses,
    get state() {
      return state;
    },
    edit(v: number) {
      state = { ir: { v } };
      saver.notify();
    },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('Autosaver', () => {
  it('batches quick edits into one save of the latest state', async () => {
    const server = createServer();
    const tab = openTab(server);
    tab.edit(1);
    tab.edit(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.saves).toBe(1);
    expect(server.doc).toEqual({ ir: { v: 2 } });
    expect(tab.statuses.at(-1)).toBe('synced');
  });

  // Regression: finishing a save used to mark newer edits as saved too.
  it.each([1050, 1200, 1399])('saves an edit made %ims in, while a save is in flight', async (at) => {
    const server = createServer();
    const tab = openTab(server);
    tab.edit(1);
    await vi.advanceTimersByTimeAsync(at);
    tab.edit(2);
    await vi.advanceTimersByTimeAsync(1400 - at);
    expect(server.doc).toEqual({ ir: { v: 1 } });
    expect(tab.statuses.at(-1)).toBe('syncing');
    await vi.advanceTimersByTimeAsync(3000);
    expect(server.doc).toEqual({ ir: { v: 2 } });
    expect(tab.statuses.at(-1)).toBe('synced');
  });

  it('retries a failed save without needing another edit', async () => {
    const server = createServer();
    server.failing = true;
    const tab = openTab(server);
    tab.edit(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(tab.statuses.at(-1)).toBe('error');
    server.failing = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.doc).toEqual({ ir: { v: 1 } });
    expect(tab.statuses.at(-1)).toBe('synced');
  });

  it('stops instead of overwriting a newer save from another tab', async () => {
    const server = createServer();
    const first = openTab(server);
    const second = openTab(server);
    first.edit(1);
    await vi.advanceTimersByTimeAsync(2000);
    second.edit(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.doc).toEqual({ ir: { v: 1 } });
    expect(second.statuses.at(-1)).toBe('conflict');

    second.edit(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.doc).toEqual({ ir: { v: 1 } });

    const done = second.saver.overwrite(server.revision);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await done).toBe(true);
    expect(server.doc).toEqual({ ir: { v: 3 } });
  });

  // Regression: the editor keeps the status in the same store it saves from.
  it('does not loop when a status update triggers notify', async () => {
    const server = createServer();
    let state: Doc = { ir: { v: 0 } };
    const saver: Autosaver<Doc> = new Autosaver<Doc>({
      revision: 0,
      read: () => state,
      save: server.save,
      onStatus: () => saver.notify(),
    });
    saver.notify();
    state = { ir: { v: 1 } };
    saver.notify();
    await vi.advanceTimersByTimeAsync(3000);
    expect(server.saves).toBe(1);
  });

  it('flushes everything, including edits made during the flush', async () => {
    const server = createServer();
    const tab = openTab(server);
    tab.edit(1);
    const done = tab.saver.flush();
    await vi.advanceTimersByTimeAsync(100);
    tab.edit(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await done).toBe(true);
    expect(server.doc).toEqual({ ir: { v: 2 } });
  });

  it('reports a failed flush and does nothing after being disposed', async () => {
    const server = createServer();
    server.failing = true;
    const tab = openTab(server);
    tab.edit(1);
    const done = tab.saver.flush();
    await vi.advanceTimersByTimeAsync(500);
    expect(await done).toBe(false);
    tab.saver.dispose();
    const { saves } = server;
    tab.edit(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.saves).toBe(saves);
  });
});
