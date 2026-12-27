-- Projects: owner-only access, optimistic concurrency and saved custom code.
-- Safe to run on the existing database: it keeps every row and can be re-run.

begin;

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  ir_state jsonb,
  chat_history jsonb,
  exported_repo_url text,
  updated_at timestamptz not null default now()
);

alter table public.projects
  add column if not exists custom_files jsonb not null default '{}'::jsonb,
  add column if not exists revision bigint not null default 0;

create index if not exists projects_user_id_updated_at_idx
  on public.projects (user_id, updated_at desc);

-- Row-level security ------------------------------------------------------------

alter table public.projects enable row level security;

-- Policies are combined with OR, so one permissive leftover would undo the rest.
do $$
declare
  existing record;
begin
  for existing in
    select policyname from pg_policies where schemaname = 'public' and tablename = 'projects'
  loop
    execute format('drop policy %I on public.projects', existing.policyname);
  end loop;
end
$$;

create policy "Owners can read their projects" on public.projects
  for select to authenticated using ((select auth.uid()) = user_id);

create policy "Owners can create their projects" on public.projects
  for insert to authenticated with check ((select auth.uid()) = user_id);

create policy "Owners can update their projects" on public.projects
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Owners can delete their projects" on public.projects
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.projects from anon, authenticated;
grant select, insert, update, delete on public.projects to authenticated;

-- Revisions ---------------------------------------------------------------------
-- The database owns `revision`. A client saves with `where revision = <the one it
-- loaded>`, so a save based on stale data matches no rows instead of overwriting.

create or replace function public.bump_project_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.revision := 0;
  else
    new.revision := old.revision + 1;
  end if;
  new.updated_at := now();
  return new;
end
$$;

drop trigger if exists projects_bump_revision on public.projects;
create trigger projects_bump_revision
  before insert or update on public.projects
  for each row execute function public.bump_project_revision();

-- Remove GitHub tokens that earlier versions stored in profile data -------------

update auth.users
set raw_user_meta_data = raw_user_meta_data - 'github_token' - 'github_username'
where raw_user_meta_data ? 'github_token';

commit;
