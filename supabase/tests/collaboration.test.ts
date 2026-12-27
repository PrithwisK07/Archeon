import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SUPABASE_STUB, migrations, runAs } from './supabaseStub';

const [OWNER, EDITOR, VIEWER, STRANGER] = ['a', 'b', 'c', 'd'].map((x) => `00000000-0000-4000-8000-00000000000${x}`);

let db: PGlite;
let project: string;

/** Calls a function the way the app does. */
async function rpc<T = any>(user: string | null, name: string, ...args: unknown[]): Promise<T> {
  const list = args.map((_, i) => `$${i + 1}`).join(', ');
  const [{ result }] = await runAs<{ result: T }>(db, user, `select public.${name}(${list}) as result`, args);
  return result;
}
const query = (user: string | null, sql: string) => runAs(db, user, sql);
const commit = (user: string, base: number, patch: unknown = [{ p: ['x'], v: base }], id = randomUUID()) =>
  rpc(user, 'commit_change', project, base, id, JSON.stringify(patch));
const messages = async () => (await db.query<any>('select topic, event, payload from realtime.messages order by id')).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const sql of [...migrations(), migrations().at(-1)!]) await db.exec(sql);
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
      ($1, 'owner@example.com', '{"full_name":"Olivia Owner"}'), ($2, 'ed@example.com', '{"full_name":"  "}'), ($3, 'v@example.com', '{"name":"Vik"}'), ($4, null, null)`,
    [OWNER, EDITOR, VIEWER, STRANGER]
  );
});

beforeEach(async () => {
  await db.exec('delete from realtime.messages');
  project = (await runAs<{ id: string }>(db, OWNER, `insert into projects (user_id, name) values ('${OWNER}', 'shop') returning id`))[0].id;
  await rpc(EDITOR, 'join_project', await rpc(OWNER, 'set_share_link', project, 'editor', 'on'));
  await rpc(VIEWER, 'join_project', await rpc(OWNER, 'set_share_link', project, 'viewer', 'on'));
});

describe('share links', () => {
  it('give exactly the access they were made for', async () => {
    const { access } = await rpc(VIEWER, 'open_project', project);
    expect(access).toMatchObject({
      role: 'viewer',
      people: [
        { id: OWNER, role: 'owner', name: 'Olivia Owner', color: 0 },
        { id: EDITOR, role: 'editor', name: 'ed', color: 1 },
        { id: VIEWER, role: 'viewer', name: 'Vik', color: 2 },
      ],
    });
    expect(JSON.stringify(access)).not.toContain('@');
    expect(await rpc(STRANGER, 'open_project', project)).toBeNull();
    expect(await query(STRANGER, 'select id from projects')).toEqual([]);
    expect(await query(VIEWER, `select id from projects where id = '${project}'`)).toHaveLength(1);
  });

  it('can raise access but never lower it', async () => {
    const [view, edit] = [await rpc(OWNER, 'set_share_link', project, 'viewer', 'on'), await rpc(OWNER, 'set_share_link', project, 'editor', 'on')];
    await rpc(EDITOR, 'join_project', view);
    expect(await rpc(EDITOR, 'project_role', project)).toBe('editor');
    await rpc(VIEWER, 'join_project', edit);
    expect(await rpc(VIEWER, 'project_role', project)).toBe('editor');
    await rpc(OWNER, 'join_project', view);
    expect(await rpc(OWNER, 'project_role', project)).toBe('owner');
  });

  it('stop working when they are turned off or replaced', async () => {
    const first = await rpc(OWNER, 'set_share_link', project, 'viewer', 'on');
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await rpc(OWNER, 'set_share_link', project, 'viewer', 'on')).toBe(first);
    const second = await rpc(OWNER, 'set_share_link', project, 'viewer', 'new');
    expect(await rpc(STRANGER, 'join_project', first)).toBeNull();
    await rpc(OWNER, 'set_share_link', project, 'viewer', 'off');
    expect(await rpc(STRANGER, 'join_project', second)).toBeNull();
    expect(await rpc(STRANGER, 'project_role', project)).toBeNull();
  });

  it('are seen and changed by the owner only, and need a signed-in user', async () => {
    expect(await query(OWNER, `select role from project_links where project_id = '${project}'`)).toHaveLength(2);
    expect(await query(EDITOR, `select role from project_links where project_id = '${project}'`)).toEqual([]);
    await expect(rpc(EDITOR, 'set_share_link', project, 'editor', 'new')).rejects.toThrow(/Only the owner/);
    await expect(rpc(null, 'join_project', 'x')).rejects.toThrow(/permission denied/);
    for (const table of ['project_members', 'project_links', 'project_changes']) {
      await expect(query(VIEWER, `delete from ${table}`)).rejects.toThrow(/permission denied/);
    }
  });
});

describe('members', () => {
  it('are managed by the owner, and may leave', async () => {
    await expect(rpc(EDITOR, 'set_member_role', project, VIEWER, null)).rejects.toThrow(/Only the owner/);
    await expect(rpc(VIEWER, 'set_member_role', project, VIEWER, 'editor')).rejects.toThrow(/Only the owner/);
    await rpc(OWNER, 'set_member_role', project, EDITOR, 'viewer');
    await expect(commit(EDITOR, 0)).rejects.toThrow(/not change it/);
    await rpc(VIEWER, 'set_member_role', project, VIEWER, null);
    expect(await rpc(VIEWER, 'open_project', project)).toBeNull();
  });

  it('who are removed lose the live channel at once, without disturbing the others', async () => {
    const can = (user: string, topic: string, write = false) => rpc(user, 'can_use_channel', topic, write);
    const [v1, v2] = [`project:${project}:1`, `project:${project}:2`];
    expect(await can(EDITOR, `${v1}:live`, true)).toBe(true);
    await rpc(OWNER, 'set_member_role', project, EDITOR, null);
    expect((await messages()).at(-1)).toMatchObject({ topic: `${v1}:changes`, event: 'access' });
    await commit(OWNER, 0);
    expect((await messages()).at(-1)).toMatchObject({ topic: `${v2}:changes`, event: 'change' });
    expect([await can(EDITOR, `${v1}:live`), await can(EDITOR, `${v2}:live`), await can(VIEWER, `${v2}:live`)]).toEqual([false, false, true]);
  });
});

describe('live channels', () => {
  const listen = (user: string, topic: string) => runAs(db, user, 'select * from realtime.messages', [], topic);
  const send = (user: string, topic: string) =>
    runAs(db, user, `insert into realtime.messages (topic, extension) values ('x', 'broadcast')`, [], topic);

  it('are open to members, and only the database announces edits', async () => {
    await commit(OWNER, 0);
    const [changes, live] = [`project:${project}:1:changes`, `project:${project}:1:live`];
    expect((await listen(VIEWER, changes)).length).toBeGreaterThan(0);
    expect(await listen(STRANGER, changes)).toEqual([]);
    await send(VIEWER, live);
    await expect(send(STRANGER, live)).rejects.toThrow(/row-level security/);
    await expect(send(EDITOR, changes)).rejects.toThrow(/row-level security/);
    await expect(send(EDITOR, 'project:not-a-uuid:1:live')).rejects.toThrow(/row-level security/);
  });
});

describe('edits', () => {
  it('get one number each, and a late one is told what it missed', async () => {
    expect(await commit(OWNER, 0, [{ p: ['a'], v: 1 }])).toEqual({ status: 'ok', revision: 1 });
    expect(await commit(EDITOR, 0, [{ p: ['b'], v: 2 }])).toMatchObject({
      status: 'stale', revision: 1, complete: true, changes: [{ revision: 1, patch: [{ p: ['a'], v: 1 }] }],
    });
    expect(await commit(EDITOR, 1)).toEqual({ status: 'ok', revision: 2 });
  });

  it('are not added twice when an answer is lost', async () => {
    const id = randomUUID();
    await commit(OWNER, 0, [], id);
    await commit(EDITOR, 1);
    expect(await commit(OWNER, 0, [], id)).toEqual({ status: 'ok', revision: 1 });
    expect((await rpc(OWNER, 'changes_since', project, 0)).changes).toHaveLength(2);
  });

  it('need the right to edit', async () => {
    for (const user of [VIEWER, STRANGER]) {
      await expect(commit(user, 0)).rejects.toThrow(/not change it/);
      await expect(rpc(user, 'save_snapshot', project, 0, '{}')).rejects.toThrow(/not change it/);
      expect(await query(user, `update projects set name = 'x' where id = '${project}' returning id`)).toEqual([]);
    }
    await expect(rpc(STRANGER, 'changes_since', project, 0)).rejects.toThrow(/no longer have access/);
    await expect(commit(OWNER, 0, { not: 'a list' })).rejects.toThrow(/too large/);
  });

  it('are announced without the content when that is too big to send', async () => {
    await commit(OWNER, 0, [{ p: ['a'], v: 'x'.repeat(200_000) }]);
    expect((await messages()).at(-1).payload).toMatchObject({ revision: 1, patch: null });
  });

  it('are still saved when live updates fail', async () => {
    await db.exec('alter table realtime.messages rename to hidden');
    expect(await commit(OWNER, 0)).toEqual({ status: 'ok', revision: 1 });
    await db.exec('alter table realtime.hidden rename to messages');
  });
});

describe('snapshots', () => {
  const state = (n: number) => JSON.stringify({ ir: { n }, layout: {}, chat: [], files: {}, repoUrl: null });

  it('move forward only, never past the last edit, and keep recent edits', async () => {
    for (let i = 0; i < 3; i++) await commit(OWNER, i);
    expect(await rpc(EDITOR, 'save_snapshot', project, 4, state(4))).toBe(false);
    expect(await rpc(EDITOR, 'save_snapshot', project, 2, state(2))).toBe(true);
    expect(await rpc(OWNER, 'save_snapshot', project, 1, state(1))).toBe(false);
    expect(await rpc(OWNER, 'open_project', project)).toMatchObject({
      snapshot_revision: 2, state: { ir: { n: 2 } }, log: { revision: 3, complete: true, changes: [{ revision: 3 }] },
    });
    expect((await rpc(OWNER, 'changes_since', project, 0)).complete).toBe(true);
  });

  it('say so when an edit is no longer in the log', async () => {
    await db.query(`insert into project_changes select $1, n, gen_random_uuid(), $2, '[]' from generate_series(1, 300) n`, [project, OWNER]);
    await db.exec(`set archeon.sync = 'on'; update projects set revision = 300 where id = '${project}'; reset archeon.sync`);
    await rpc(OWNER, 'save_snapshot', project, 300, state(300));
    expect((await rpc(OWNER, 'changes_since', project, 0)).complete).toBe(false);
    expect((await rpc(OWNER, 'changes_since', project, 100)).complete).toBe(true);
  });
});

describe('the version of the app before sharing', () => {
  const save = (revision: number) =>
    query(OWNER, `update projects set ir_state = '{"old":true}' where id = '${project}' and revision = ${revision} returning revision`);

  it('can still save, and editors on the new one notice', async () => {
    expect(await save(0)).toEqual([{ revision: 1 }]);
    expect(await commit(EDITOR, 0)).toMatchObject({ status: 'stale', complete: false });
    expect(await rpc(EDITOR, 'open_project', project)).toMatchObject({ snapshot_revision: 1, state: { ir: { old: true } } });
  });

  it('can not overwrite edits that it has not seen', async () => {
    await commit(EDITOR, 0);
    expect(await save(1)).toEqual([]);
    expect(await query(OWNER, `update projects set revision = 99, access_version = 7, name = 'new' where id = '${project}' returning name, revision, access_version`))
      .toEqual([{ name: 'new', revision: 1, access_version: 1 }]);
  });
});
