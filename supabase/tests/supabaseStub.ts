import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const folder = new URL('../migrations/', import.meta.url);

/** Every migration, oldest first. */
export const migrations = () =>
  readdirSync(folder)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => readFileSync(new URL(name, folder), 'utf8'));

/** The parts of Supabase that the migrations rely on. */
export const SUPABASE_STUB = `
  create role anon; create role authenticated;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema realtime;
  create table realtime.messages (topic text, extension text, payload jsonb, event text, private boolean, id bigserial);
  alter table realtime.messages enable row level security;
  create function realtime.topic() returns text language sql stable
    as $$ select nullif(current_setting('realtime.topic', true), '') $$;
  create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
    language sql as $$ insert into realtime.messages (topic, extension, payload, event, private) values (topic, 'broadcast', payload, event, private) $$;
  grant usage on schema auth, public, realtime to anon, authenticated;
  grant select, insert on realtime.messages to authenticated;
  grant usage on all sequences in schema realtime to authenticated;
`;

/** Runs SQL the way Supabase's API does: as a role, with the caller's ID in the settings. */
export async function runAs<T>(
  db: PGlite,
  user: string | null,
  sql: string,
  params: unknown[] = [],
  topic = ''
): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${user ? 'authenticated' : 'anon'};
      set local request.jwt.claim.sub = '${user ?? ''}'; set local realtime.topic = '${topic}';`);
    return (await tx.query<T>(sql, params)).rows;
  });
}
