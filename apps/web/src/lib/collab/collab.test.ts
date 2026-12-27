import { describe, expect, it, vi } from 'vitest';
import { FakeServer, offline } from './fakeServer';
import { mergeJson, mergeText } from './merge';
import { applyPatch, diff, sameJson } from './patch';
import { SyncEngine, TransportError, type Change, type EngineOptions } from './syncEngine';

/** Repeatable random numbers. */
function random(seed: number) {
  let s = seed + 1;
  const next = () => ((s = Math.imul(s ^ (s >>> 15), 2246822519) + 0x6d2b79f5), ((s ^ (s >>> 13)) >>> 0) / 2 ** 32);
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(list: T[]) => list[int(list.length)] };
}
type Random = ReturnType<typeof random>;

function value(r: Random, depth = 0): unknown {
  switch (r.int(depth > 3 ? 4 : 7)) {
    case 0: return r.int(5);
    case 1: return r.pick([null, true, false, undefined]);
    case 2: return 'ab'.repeat(r.int(4));
    case 3: return Array.from({ length: 80 + r.int(9) }, () => r.pick(['x', 'y', '\n'])).join('');
    case 4: return Array.from({ length: r.int(5) }, () => value(r, depth + 1) ?? null);
    default: return Object.fromEntries(Array.from({ length: r.int(5) }, () => [r.pick(['a', 'b', 'c', '__proto__x', 'id']), value(r, depth + 1)]));
  }
}
function mutate(r: Random, v: unknown, depth = 0): unknown {
  if (depth > 0 && r.next() < 0.15) return value(r, depth);
  if (Array.isArray(v)) {
    const copy = v.map((x) => (r.next() < 0.3 ? (mutate(r, x, depth + 1) ?? null) : x));
    if (r.next() < 0.4) copy.splice(r.int(copy.length + 1), r.int(3), ...(r.next() < 0.7 ? [value(r, 3) ?? 1] : []));
    return copy;
  }
  if (typeof v === 'object' && v) return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (r.next() < 0.1 ? [] : [[k, r.next() < 0.4 ? mutate(r, x, depth + 1) : x]])));
  if (typeof v === 'string') return v.slice(0, r.int(v.length + 1)) + 'Z' + v.slice(r.int(v.length + 1));
  return v;
}

describe('patches', () => {
  it('turn one document into the other, and survive the network', () => {
    for (let seed = 0; seed < 3000; seed++) {
      const r = random(seed);
      const a = { root: value(r) };
      const b = mutate(r, a);
      const patch = JSON.parse(JSON.stringify(diff(a, b)));
      expect(sameJson(applyPatch(JSON.parse(JSON.stringify(a)), patch), b), `seed ${seed}`).toBe(true);
    }
  });

  it('stay small, and leave the old document alone', () => {
    const file = 'const a = 1;\n'.repeat(500);
    const before = { files: { x: file }, rows: Array.from({ length: 500 }, (_, id) => ({ id })) };
    const copy = structuredClone(before);
    const after = { files: { x: file.replace('1;', '12;') }, rows: before.rows.filter((r) => r.id !== 250) };
    const patch = diff(before, after);
    expect(JSON.stringify(patch).length).toBeLessThan(120);
    expect(applyPatch(before, patch)).toEqual(after);
    expect(before).toEqual(copy);
  });

  it('refuse a document they were not made for, and can not reach prototypes', () => {
    expect(() => applyPatch({ a: 1 }, [{ p: ['a', 'b'], v: 1 }])).toThrow(/another version/);
    expect(() => applyPatch({ a: {} }, [{ p: ['a'], s: [0, 1] }])).toThrow(/another version/);
    expect(() => applyPatch({ a: {} }, [{ p: ['a', '__proto__', 'hacked'], v: true }])).toThrow(/another version/);
    expect(({} as Record<string, unknown>).hacked).toBeUndefined();
  });
});

describe('merging', () => {
  it('keeps text typed in two places, and both texts in the same place', () => {
    expect(mergeText('one two three', 'one 2 three', 'one two three four')).toBe('one 2 three four');
    expect(mergeText('one two', 'zero one two', 'one two three')).toBe('zero one two three');
    expect(mergeText('ab', 'aXb', 'aYb')).toBe('aYXb');
    expect(mergeText('hello', '', 'hello world')).toBe(' world');
  });

  it('takes back one change and leaves what others did since', () => {
    const before = { notes: [{ id: '1', x: 0, text: 'a' }, { id: '2', x: 0, text: 'b' }], tag: 'old' };
    const after = { notes: [{ id: '1', x: 50, text: 'a' }], tag: 'new' };
    const now = { notes: [{ id: '3', x: 9, text: 'c' }, { id: '1', x: 50, text: 'edited' }], tag: 'theirs' };
    expect(mergeJson(after, before, now)).toEqual({
      notes: [{ id: '3', x: 9, text: 'c' }, { id: '1', x: 0, text: 'edited' }, { id: '2', x: 0, text: 'b' }],
      tag: 'theirs',
    });
  });
});

type Doc = { items: { id: string; n: number }[]; text: string };
const start: Doc = { items: [], text: 'start' };
const MAX_ITEMS = 6;

/** A rule that two valid edits can break together, like a unique name in a schema. */
const add = (id: string) => (doc: Doc): Doc => {
  if (doc.items.some((i) => i.id === id)) throw new Error(`${id} exists.`);
  if (doc.items.length >= MAX_ITEMS) throw new Error('Full.');
  return { ...doc, items: [...doc.items, { id, n: 0 }] };
};
const remove = (id: string) => (doc: Doc): Doc => {
  if (!doc.items.some((i) => i.id === id)) throw new Error(`${id} is gone.`);
  return { ...doc, items: doc.items.filter((i) => i.id !== id) };
};
const bump = (id: string) => (doc: Doc): Doc => {
  if (!doc.items.some((i) => i.id === id)) throw new Error(`${id} is gone.`);
  return { ...doc, items: doc.items.map((i) => (i.id === id ? { ...i, n: i.n + 1 } : i)) };
};
const type = (before: string, after: string) => (doc: Doc): Doc => ({ ...doc, text: mergeText(before, after, doc.text) });

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
function client(server: FakeServer<Doc>, options: Partial<EngineOptions<Doc>> = {}) {
  const dropped: string[] = [];
  const engine = new SyncEngine<Doc>(server.open(), {
    transport: server.connect(), onDocument: () => {}, onStatus: () => {}, onDenied: () => {}, onDropped: (r) => dropped.push(r),
    canEdit: true, snapshotDelayMs: 5, maxRetryMs: 4, ...options,
  });
  return { engine, dropped };
}

describe('the sync engine', () => {
  it('shows an edit at once and sends it', async () => {
    const server = new FakeServer(start);
    const { engine } = client(server);
    engine.edit(add('a'));
    expect(engine.document.items).toHaveLength(1);
    expect(engine.hasUnsavedChanges()).toBe(true);
    await engine.flush();
    expect(server.document).toEqual(engine.document);
  });

  it('refuses an edit that someone else made impossible, and says so', async () => {
    const server = new FakeServer(start);
    const [a, b] = [client(server), client(server)];
    a.engine.edit(add('x'));
    b.engine.edit(add('x'));
    b.engine.edit(add('y'));
    await a.engine.flush();
    await b.engine.flush();
    await a.engine.catchUp();
    expect(b.dropped).toEqual(['x exists.']);
    expect(server.document.items.map((i) => i.id)).toEqual(['x', 'y']);
    expect(a.engine.document).toEqual(b.engine.document);
  });

  it('does not repeat an edit when the answer is lost', async () => {
    const server = new FakeServer(start);
    let fail = true;
    const { engine } = client(server, {
      transport: server.connect(async (when) => {
        if (when === 'after' && fail) { fail = false; throw offline(); }
      }),
    });
    engine.edit(add('a'));
    engine.edit(bump('a'));
    expect(await engine.flush()).toBe(false);
    await tick(20);
    expect(server.document.items).toEqual([{ id: 'a', n: 1 }]);
    expect(engine.hasUnsavedChanges()).toBe(false);
  });

  it('turns read-only when access is taken away, without pretending the edit was saved', async () => {
    const server = new FakeServer(start);
    const onDenied = vi.fn();
    const transport = { ...server.connect(), commit: async () => { throw new TransportError('denied', 'no'); } };
    const { engine } = client(server, { transport, onDenied });
    engine.edit(add('a'));
    await tick(5);
    expect(onDenied).toHaveBeenCalledOnce();
    expect(engine.document).toEqual(start);
    expect(engine.hasUnsavedChanges()).toBe(false);
  });

  it('gives up on an edit that the server will never take', async () => {
    const server = new FakeServer(start);
    const transport = { ...server.connect(), commit: async () => { throw new TransportError('refused', 'Too large.'); } };
    const { engine, dropped } = client(server, { transport });
    engine.edit(add('a'));
    await tick(5);
    expect(dropped).toEqual(['Too large.']);
    expect(engine.document).toEqual(start);
  });

  it('only shows a repaired document to a viewer, and never sends it', async () => {
    const server = new FakeServer(start);
    const { engine } = client(server, { canEdit: false });
    engine.edit(add('repair'));
    const editor = client(server);
    editor.engine.edit(add('b'));
    await editor.engine.flush();
    await engine.catchUp();
    expect(engine.document.items.map((i) => i.id)).toEqual(['b', 'repair']);
    expect(server.document.items.map((i) => i.id)).toEqual(['b']);
  });

  it('brings everyone to the same valid document, whatever the network does', async () => {
    let edits = 0;
    let refused = 0;
    for (let seed = 0; seed < 120; seed++) {
      const r = random(seed);
      const server = new FakeServer(start);
      let broken = true;
      const clients = Array.from({ length: 2 + r.int(3) }, () => {
        const c = client(server, {
          transport: server.connect(async () => {
            await tick(r.int(3));
            if (broken && r.next() < 0.1) throw offline();
          }),
        });
        // Live messages arrive late, twice, out of order or never.
        server.listeners.add((change: Change) => {
          if (r.next() < 0.15) return;
          for (let i = r.next() < 0.1 ? 2 : 1; i > 0; i--) setTimeout(() => c.engine.receive(r.next() < 0.1 ? { ...change, patch: null } : change), r.int(4));
        });
        return c;
      });
      const typed: string[] = [];
      for (let step = 0; step < 40; step++) {
        const { engine } = r.pick(clients);
        const before = engine.document.text;
        const at = r.int(before.length + 1);
        const word = `<${seed}.${step}>`;
        const isTyping = r.next() < 0.25;
        try {
          engine.edit(isTyping ? type(before, before.slice(0, at) + word + before.slice(at)) : r.pick([add, add, remove, bump, bump])(r.pick(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])), r.int(3));
          if (isTyping) typed.push(word);
          edits++;
        } catch { refused++; }
        if (r.next() < 0.4) await tick(r.int(3));
      }
      broken = false;
      for (let i = 0; i < 200 && clients.some((c) => c.engine.hasUnsavedChanges()); i++) await tick(2);
      await tick(8);
      await Promise.all(clients.map((c) => c.engine.catchUp()));

      const label = `seed ${seed}`;
      for (const { engine } of clients) expect(engine.document, label).toEqual(server.document);
      expect(client(server).engine.document, label).toEqual(server.document);
      const ids = server.document.items.map((i) => i.id);
      expect(new Set(ids).size, label).toBe(ids.length);
      expect(ids.length, label).toBeLessThanOrEqual(MAX_ITEMS);
      // Nothing typed is lost or doubled. Markers may be split by someone typing inside them, so count characters.
      const count = (text: string) => [...text].sort().join('');
      expect(count(server.document.text), label).toBe(count(start.text + typed.join('')));
      refused += clients.reduce((n, c) => n + c.dropped.length, 0);
      await Promise.all(clients.map((c) => c.engine.close()));
    }
    expect(edits).toBeGreaterThan(2000);
    expect(refused).toBeGreaterThan(100);
  }, 120_000);
});
