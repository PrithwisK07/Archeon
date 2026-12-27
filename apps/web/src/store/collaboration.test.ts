import { PGlite } from '@electric-sql/pglite';
import { createDatabaseSql } from '@zero-dollar/compiler';
import { validateIR, type SchemaAction } from '@zero-dollar/ir-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SUPABASE_STUB, migrations, runAs } from '../../../../supabase/tests/supabaseStub';
import { newTableAction } from '../lib/newTable';
import { SyncEngine, type Transport } from '../lib/collab/syncEngine';
import { createArchitectureStore } from './architectureStore';
import type { ProjectDocument } from './projectDocument';
import type { Person } from './types';

const [ANA, BEN, CHI] = ['a', 'b', 'c'].map((x) => `00000000-0000-4000-8000-00000000000${x}`);

let db: PGlite;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const sql of migrations()) await db.exec(sql);
  await db.query(`insert into auth.users (id, email) values ($1, 'ana@x.com'), ($2, 'ben@x.com'), ($3, 'chi@x.com')`, [ANA, BEN, CHI]);
});
afterAll(() => db.close());

async function rpc<T = any>(user: string, name: string, ...args: unknown[]): Promise<T> {
  const list = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await runAs<{ result: T }>(db, user, `select public.${name}(${list}) as result`, args))[0].result;
}

async function newProject(): Promise<string> {
  const [{ id }] = await runAs<{ id: string }>(db, ANA, `insert into projects (user_id, name) values ('${ANA}', 'shop') returning id`);
  await rpc(BEN, 'join_project', await rpc(ANA, 'set_share_link', id, 'editor', 'on'));
  await rpc(CHI, 'join_project', await rpc(ANA, 'set_share_link', id, 'editor', 'on'));
  return id;
}

/** One person's browser: the real store on the real database functions. */
async function browser(project: string, user: string, slow: () => Promise<void> = async () => {}) {
  const store = createArchitectureStore();
  const dropped: string[] = [];
  const open = async () => {
    const p = await rpc(user, 'open_project', project);
    return { document: p.state, revision: p.snapshot_revision, log: p.log, access: p.access };
  };
  const transport: Transport<ProjectDocument> = {
    open,
    commit: async (base, id, patch) => { await slow(); const r = await rpc(user, 'commit_change', project, base, id, JSON.stringify(patch)); await slow(); return r; },
    changesSince: async (revision) => rpc(user, 'changes_since', project, revision),
    saveSnapshot: async (revision, state) => rpc(user, 'save_snapshot', project, revision, JSON.stringify(state)),
  };
  const opened = await open();
  const session = new SyncEngine<ProjectDocument>(opened, {
    transport, canEdit: true, snapshotDelayMs: 20, maxRetryMs: 5,
    onDocument: (d) => store.getState().showDocument(d), onStatus: () => {}, onDenied: () => {}, onDropped: (r) => dropped.push(r),
  });
  store.getState().setAccess(opened.access.people, opened.access.people.find((p: Person) => p.id === user));
  store.getState().startSession(session, 'shop');
  return { store, session, dropped, get state() { return store.getState(); } };
}
type Browser = Awaited<ReturnType<typeof browser>>;

async function settle(browsers: Browser[]) {
  for (let i = 0; i < 50 && browsers.some((b) => b.session.hasUnsavedChanges()); i++) await Promise.all(browsers.map((b) => b.session.flush()));
  await Promise.all(browsers.map((b) => b.session.catchUp()));
}
const shared = ({ state }: Browser) => ({ ir: state.present, layout: state.layout, chat: state.chatHistory, files: state.customFiles });

const table = (name: string): SchemaAction => ({
  action: 'ADD_ENTITY',
  payload: { name, fields: [
    { name: 'id', type: 'uuid', isPrimaryKey: true, nullable: false, unique: false, defaultValue: 'uuid()' },
    { name: 'title', type: 'string', isPrimaryKey: false, nullable: false, unique: false },
  ] },
});
const linkTables = (parent: string, child: string, type: 'ONE_TO_MANY' | 'MANY_TO_MANY' | 'ONE_TO_ONE' = 'ONE_TO_MANY'): SchemaAction =>
  ({ action: 'ADD_RELATION', payload: { sourceEntity: parent, targetEntity: child, type } });
const names = (b: Browser) => b.state.present.entities.map((e) => e.name);

describe('two people at the same moment', () => {
  it('can both change the design, and see the same result', async () => {
    const id = await newProject();
    const [ana, ben] = [await browser(id, ANA), await browser(id, BEN)];
    ana.state.dispatch(table('User'));
    ben.state.dispatch(table('Post'));
    ana.state.addNote();
    ben.state.addChatMessage({ role: 'user', content: 'hello' });
    await settle([ana, ben]);
    expect(names(ana).sort()).toEqual(['Post', 'User']);
    expect(shared(ben)).toEqual(shared(ana));
    expect(ana.state.chatHistory[0].author).toMatchObject({ name: 'ben', color: 1 });
    // The new tables do not end up on top of each other.
    const [a, b] = Object.values(ana.state.layout);
    expect(a).not.toEqual(b);
  });

  it('can press "Add table" together, and get two tables', async () => {
    const id = await newProject();
    const [ana, ben] = [await browser(id, ANA), await browser(id, BEN)];
    for (const { state } of [ana, ben]) expect(state.dispatch((ir) => [newTableAction(ir)])).toBe(true);
    await settle([ana, ben]);
    expect(names(ana)).toEqual(['table_1', 'table_2']);
    expect(shared(ben)).toEqual(shared(ana));
    expect(ben.dropped).toEqual([]);
  });

  it('can not break a rule together that neither broke alone', async () => {
    const id = await newProject();
    const [ana, ben] = [await browser(id, ANA), await browser(id, BEN)];
    ana.state.dispatch([table('User'), table('Post')]);
    await settle([ana, ben]);

    expect(ana.state.dispatch({ action: 'REMOVE_ENTITY', targetEntity: 'User' })).toBe(true);
    expect(ben.state.dispatch(linkTables('User', 'Post'))).toBe(true);
    await ana.session.flush();
    await settle([ana, ben]);
    expect(ben.dropped).toEqual(['Table "User" does not exist.']);
    expect(names(ben)).toEqual(['Post']);
    expect(shared(ben)).toEqual(shared(ana));
  });

  it('can type in the same file', async () => {
    const id = await newProject();
    const [ana, ben] = [await browser(id, ANA), await browser(id, BEN)];
    const path = 'src/access.ts';
    ana.state.updateCustomFile(path, '// top\nline 1\nline 2', 'line 1\nline 2');
    ben.state.updateCustomFile(path, 'line 1\nline 2\n// bottom', 'line 1\nline 2');
    await settle([ana, ben]);
    expect(ben.state.customFiles[path]).toBe('// top\nline 1\nline 2\n// bottom');
    expect(shared(ben)).toEqual(shared(ana));
  });

  it('edit the row they meant, even when others delete rows above it', async () => {
    const id = await newProject();
    const [ana, ben] = [await browser(id, ANA), await browser(id, BEN)];
    ana.state.dispatch(table('Item'));
    ana.state.seedTableData('Item', 4);
    await settle([ana, ben]);
    const rows = ana.state.present.entities[0].seedData!;
    ana.state.deleteTableRow('Item', 0);
    expect(ben.state.updateTableRow('Item', 2, 'title', 'Changed by Ben')).toBe(true);
    await ana.session.flush();
    await settle([ana, ben]);
    const after = ben.state.present.entities[0].seedData!;
    expect(after.map((r) => r.id)).toEqual(rows.slice(1).map((r) => r.id));
    expect(after.find((r) => r.title === 'Changed by Ben')?.id).toBe(rows[2].id);
  });
});

describe('undo', () => {
  it('takes back your own step and keeps what others did since', async () => {
    const id = await newProject();
    const [ana, ben] = [await browser(id, ANA), await browser(id, BEN)];
    ana.state.dispatch(table('User'));
    await settle([ana, ben]);
    ben.state.dispatch(table('Post'));
    await settle([ana, ben]);
    ana.state.undo();
    await settle([ana, ben]);
    expect(names(ben)).toEqual(['Post']);
    ana.state.redo();
    await settle([ana, ben]);
    expect(names(ben).sort()).toEqual(['Post', 'User']);
    ben.state.undo();
    expect(names(ben)).toEqual(['User']);
  });

  it('is refused when others have built on that step', async () => {
    const id = await newProject();
    const [ana, ben] = [await browser(id, ANA), await browser(id, BEN)];
    ana.state.dispatch(table('User'));
    await settle([ana, ben]);
    ben.state.dispatch([table('Post'), linkTables('User', 'Post')]);
    await settle([ana, ben]);
    ana.state.undo();
    expect(ana.state.toastMessage).toMatch(/Later changes depend on this step/);
    await settle([ana, ben]);
    expect(names(ana).sort()).toEqual(['Post', 'User']);
    expect(validateIR(ana.state.present)).toEqual([]);
  });
});

describe('view-only access', () => {
  it('shows everything and changes nothing', async () => {
    const id = await newProject();
    const ana = await browser(id, ANA);
    ana.state.dispatch(table('User'));
    await settle([ana]);
    await rpc(ANA, 'set_member_role', id, BEN, 'viewer');
    const ben = await browser(id, BEN);
    ben.session.setCanEdit(false);
    const before = shared(ben);
    ben.state.dispatch(table('X'));
    expect(ben.state.toastMessage).toMatch(/not change it/);
    ben.state.addNote();
    ben.state.seedTableData('User');
    ben.state.autoArrangeNodes();
    ben.state.undo();
    ben.state.addChatMessage({ role: 'user', content: 'x' });
    expect(() => ben.state.updateCustomFile('a', 'b', 'c')).toThrow(/not change it/);
    expect(shared(ben)).toEqual(before);
  });
});

/** Repeatable random numbers. */
function random(seed: number) {
  let s = seed + 1;
  const next = () => ((s = Math.imul(s ^ (s >>> 15), 2246822519) + 0x6d2b79f5), ((s ^ (s >>> 13)) >>> 0) / 2 ** 32);
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(list: readonly T[]) => list[int(list.length)] };
}

it('keeps everyone on one valid design, whatever they do at once', async () => {
  let [accepted, dropped, undone] = [0, 0, 0];
  for (let seed = 0; seed < 25; seed++) {
    const r = random(seed);
    const slow = () => new Promise<void>((resolve) => setTimeout(resolve, r.int(4)));
    const id = await newProject();
    const people = await Promise.all([ANA, BEN, CHI].map((user) => browser(id, user, slow)));
    const NAMES = ['User', 'Post', 'Tag', 'Order', 'Team', 'Item'];

    for (let step = 0; step < 60; step++) {
      const { state } = r.pick(people);
      const entities = state.present.entities;
      const entity = r.pick(entities);
      const other = r.pick(entities);
      const column = entity && r.pick(entity.fields);
      const act = (action: SchemaAction) => state.dispatch(action) && accepted++;
      switch (entity ? r.int(16) : 0) {
        case 0: case 1: act(table(r.pick(NAMES))); break;
        case 2: act({ action: 'REMOVE_ENTITY', targetEntity: entity.name }); break;
        case 3: act({ action: 'UPDATE_ENTITY', targetEntity: entity.name, payload: { name: r.pick(NAMES) } }); break;
        case 4: act({ action: 'ADD_FIELD', targetEntity: entity.name, payload: { name: `f${r.int(5)}`, type: r.pick(['string', 'integer', 'boolean', 'datetime']), nullable: r.next() < 0.5, unique: r.next() < 0.2, isPrimaryKey: false } }); break;
        case 5: act({ action: 'REMOVE_FIELD', targetEntity: entity.name, targetField: column.name }); break;
        case 6: act({ action: 'UPDATE_FIELD', targetEntity: entity.name, targetField: column.name, payload: { name: `g${r.int(5)}` } }); break;
        case 7: act({ action: 'UPDATE_FIELD', targetEntity: entity.name, targetField: column.name, payload: r.pick([{ unique: true }, { nullable: true }, { type: 'integer' as const }]) }); break;
        case 8: case 9: act(linkTables(entity.name, other.name, r.pick(['ONE_TO_MANY', 'ONE_TO_MANY', 'ONE_TO_ONE', 'MANY_TO_MANY']))); break;
        case 10: state.seedTableData(entity.name, 1 + r.int(3)); break;
        case 11: if (entity.seedData?.length) state.deleteTableRow(entity.name, r.int(entity.seedData.length)); break;
        case 12: if (entity.seedData?.length) state.updateTableRow(entity.name, r.int(entity.seedData.length), column.name, r.pick(['1', 'x', ''])); break;
        case 13: r.next() < 0.5 ? state.addNote() : state.moveTables({ [entity.id!]: { x: r.int(900), y: r.int(900) } }); break;
        case 14: state.updateCustomFile('src/access.ts', `${state.customFiles['src/access.ts'] ?? ''}// ${step}\n`, state.customFiles['src/access.ts'] ?? ''); break;
        case 15: undone += state.past.length > 0 ? 1 : 0; r.next() < 0.7 ? state.undo() : state.redo(); break;
      }
      if (r.next() < 0.3) await slow();
      if (r.next() < 0.1) await r.pick(people).session.catchUp();
    }
    await settle(people);

    const label = `seed ${seed}`;
    const [first, ...rest] = people.map(shared);
    for (const view of rest) expect(view, label).toEqual(first);
    expect(shared(await browser(id, BEN)), `${label}, opened afresh`).toEqual(first);
    expect(validateIR(first.ir), label).toEqual([]);
    const fresh = new PGlite();
    await fresh.exec(createDatabaseSql(first.ir));
    await fresh.close();
    dropped += people.reduce((n, p) => n + p.dropped.length, 0);
    await Promise.all(people.map((p) => p.session.close()));
  }
  // The test is only worth something if people really got in each other's way.
  expect(accepted).toBeGreaterThan(400);
  expect(dropped).toBeGreaterThan(30);
  expect(undone).toBeGreaterThan(30);
}, 300_000);
