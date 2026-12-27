import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';

const ALICE = '00000000-0000-4000-8000-00000000000a';
const BOB = '00000000-0000-4000-8000-00000000000b';
const migration = (name: string) =>
  readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');

/** The parts of Supabase that the migrations rely on. */
const SUPABASE_STUB = `
  create role anon; create role authenticated;
  create schema auth;
  create table auth.users (id uuid primary key, raw_user_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated;
  insert into auth.users values
    ('${ALICE}', '{"github_token":"gho_secret","github_username":"alice","full_name":"Alice"}'),
    ('${BOB}', '{}');
`;

/** What a project created in the dashboard with an open policy looks like today. */
const LEGACY = `
  create table public.projects (
    id uuid primary key default gen_random_uuid(), user_id uuid not null, name text not null,
    ir_state jsonb, chat_history jsonb, exported_repo_url text, updated_at timestamptz default now());
  alter table public.projects enable row level security;
  create policy "open to all" on public.projects using (true) with check (true);
  grant all on public.projects to anon, authenticated;
  insert into public.projects (user_id, name) values ('${ALICE}', 'legacy');
`;

let db: PGlite;

async function as<T = Record<string, unknown>>(user: string | null, sql: string): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${user ? 'authenticated' : 'anon'};
      set local request.jwt.claim.sub = '${user ?? ''}';`);
    return (await tx.query<T>(sql)).rows;
  });
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB + LEGACY);
  for (let run = 0; run < 2; run++) {
    await db.exec(migration('20261227000000_secure_projects.sql'));
    await db.exec(migration('20261227000100_ai_usage_limits.sql'));
  }
});

describe('project access', () => {
  it('keeps existing projects and removes the permissive policy', async () => {
    expect(await as(ALICE, 'select name from projects')).toEqual([{ name: 'legacy' }]);
    const { rows } = await db.query(`select policyname from pg_policies where tablename = 'projects'`);
    expect(rows).toHaveLength(4);
  });

  it('hides a project from other users and from signed-out visitors', async () => {
    expect(await as(BOB, 'select * from projects')).toEqual([]);
    await expect(as(null, 'select * from projects')).rejects.toThrow(/permission denied/);
  });

  it('stops another user from changing or deleting it', async () => {
    expect(await as(BOB, `update projects set name = 'stolen' returning id`)).toEqual([]);
    expect(await as(BOB, 'delete from projects returning id')).toEqual([]);
    expect(await as(ALICE, 'select name from projects')).toEqual([{ name: 'legacy' }]);
  });

  it('stops a user from creating or giving away projects under another name', async () => {
    await expect(
      as(BOB, `insert into projects (user_id, name) values ('${ALICE}', 'planted')`)
    ).rejects.toThrow(/row-level security/);
    await expect(as(ALICE, `update projects set user_id = '${BOB}'`)).rejects.toThrow(
      /row-level security/
    );
  });
});

describe('project revisions', () => {
  it('rejects a save based on an old revision', async () => {
    const [{ id, revision }] = await as<{ id: string; revision: number }>(
      ALICE,
      `insert into projects (user_id, name, revision) values ('${ALICE}', 'rev', 99) returning id, revision`
    );
    expect(revision).toBe(0);
    const save = (name: string) =>
      as(ALICE, `update projects set name = '${name}' where id = '${id}' and revision = 0 returning revision`);
    expect(await save('first tab')).toEqual([{ revision: 1 }]);
    expect(await save('second tab')).toEqual([]);
  });
});

describe('stored GitHub tokens', () => {
  it('are removed without touching other profile data', async () => {
    const { rows } = await db.query(`select raw_user_meta_data as meta from auth.users where id = '${ALICE}'`);
    expect(rows).toEqual([{ meta: { full_name: 'Alice' } }]);
  });
});

describe('AI usage limits', () => {
  const consume = (user: string | null) =>
    as<{ allowed: boolean; retry_after_seconds: number }>(user, 'select * from consume_ai_quota()');

  it('allows ten requests a minute, per user', async () => {
    // Keep all calls inside one window even if the test starts at second 59.
    const results: boolean[] = [];
    for (let i = 0; i < 25; i++) results.push((await consume(ALICE))[0].allowed);
    const longestRun = results.join().split('false').map((s) => (s.match(/true/g) ?? []).length);
    expect(Math.max(...longestRun)).toBeLessThanOrEqual(20);
    expect(results).toContain(false);
    expect((await consume(BOB))[0].allowed).toBe(true);
  });

  it('reports when to retry', async () => {
    let last = (await consume(ALICE))[0];
    for (let i = 0; i < 12 && last.allowed; i++) last = (await consume(ALICE))[0];
    expect(last.retry_after_seconds).toBeGreaterThan(0);
    expect(last.retry_after_seconds).toBeLessThanOrEqual(60);
  });

  it('cannot be read, reset or called when signed out', async () => {
    await expect(as(ALICE, 'delete from ai_usage')).rejects.toThrow(/permission denied/);
    await expect(consume(null)).rejects.toThrow(/permission denied/);
  });
});
