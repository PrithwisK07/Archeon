-- Working on one project together: share links, members, an ordered log of edits, and
-- access rules for the live channels. Safe to run on the existing database and to re-run.

begin;

-- Tables ----------------------------------------------------------------------------

-- `revision` numbers every edit. The state columns hold the project as it was at
-- `snapshot_revision`; the edits after it are in project_changes.
do $$
begin
  if not exists (
    select from information_schema.columns
    where table_schema = 'public' and table_name = 'projects' and column_name = 'snapshot_revision'
  ) then
    drop trigger if exists projects_bump_revision on public.projects;
    alter table public.projects
      add column layout jsonb not null default '{}'::jsonb,
      add column snapshot_revision bigint not null default 0,
      add column access_version integer not null default 1;
    update public.projects set snapshot_revision = revision;
  end if;
end
$$;

create table if not exists public.project_members (
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('viewer', 'editor')),
  color smallint not null default 1,
  joined_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index if not exists project_members_user_idx on public.project_members (user_id);

create table if not exists public.project_links (
  project_id uuid not null references public.projects (id) on delete cascade,
  role text not null check (role in ('viewer', 'editor')),
  token text not null unique,
  primary key (project_id, role)
);

create table if not exists public.project_changes (
  project_id uuid not null references public.projects (id) on delete cascade,
  revision bigint not null,
  change_id uuid not null,
  user_id uuid not null,
  patch jsonb not null,
  created_at timestamptz not null default now(),
  primary key (project_id, revision),
  unique (project_id, change_id)
);

-- Who may do what -------------------------------------------------------------------

/* 'owner', 'editor', 'viewer', or null for no access. */
create or replace function public.project_role(p_project uuid)
returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when exists (select from public.projects p where p.id = p_project and p.user_id = auth.uid()) then 'owner'
    else (select m.role from public.project_members m where m.project_id = p_project and m.user_id = auth.uid())
  end
$$;

alter table public.project_members enable row level security;
alter table public.project_links enable row level security;
alter table public.project_changes enable row level security;

-- Clients only read these tables. Every change goes through the functions below.
revoke all on public.project_members, public.project_links, public.project_changes from anon, authenticated;
grant select on public.project_members, public.project_links to authenticated;

drop policy if exists "Members can see each other" on public.project_members;
create policy "Members can see each other" on public.project_members
  for select to authenticated
  using (user_id = (select auth.uid()) or public.project_role(project_id) is not null);

drop policy if exists "Owners can see their links" on public.project_links;
create policy "Owners can see their links" on public.project_links
  for select to authenticated using (public.project_role(project_id) = 'owner');

drop policy if exists "Members can read shared projects" on public.projects;
create policy "Members can read shared projects" on public.projects
  for select to authenticated
  using (id in (select m.project_id from public.project_members m where m.user_id = (select auth.uid())));

-- Direct writes ---------------------------------------------------------------------
-- The editor saves through commit_change. An older version of the app may still write the
-- state columns itself, so such a write counts as one edit, and is refused when it would
-- drop edits that are only in the log.

create or replace function public.bump_project_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.revision := 0;
    new.snapshot_revision := 0;
    new.access_version := 1;
    new.updated_at := now();
    return new;
  end if;
  if current_setting('archeon.sync', true) = 'on' then
    return new;
  end if;

  new.revision := old.revision;
  new.snapshot_revision := old.snapshot_revision;
  new.access_version := old.access_version;
  if (new.ir_state, new.chat_history, new.custom_files, new.layout, new.exported_repo_url)
     is distinct from (old.ir_state, old.chat_history, old.custom_files, old.layout, old.exported_repo_url) then
    if old.snapshot_revision < old.revision then
      return null;
    end if;
    new.revision := old.revision + 1;
    new.snapshot_revision := new.revision;
  end if;
  new.updated_at := now();
  return new;
end
$$;

drop trigger if exists projects_bump_revision on public.projects;
create trigger projects_bump_revision
  before insert or update on public.projects
  for each row execute function public.bump_project_revision();

-- Helpers, not callable from outside ------------------------------------------------

/* The channel that only the database writes to. Removing a member changes the version,
   which moves everyone else to a new channel and leaves that member on a silent one. */
create or replace function public.project_broadcast(p_project uuid, p_event text, p_payload jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  version integer;
begin
  select access_version into version from public.projects where id = p_project;
  perform realtime.send(p_payload, p_event, format('project:%s:%s:changes', p_project, version), true);
exception when others then
  -- Live updates are a shortcut. Clients also ask for missed edits, so saving goes on.
  raise warning 'Live update failed: %', sqlerrm;
end
$$;

create or replace function public.project_changes_after(p_project uuid, p_revision bigint)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'revision', p.revision,
    -- False when some of the edits are no longer in the log.
    'complete', p.revision <= p_revision or count(c.revision) = p.revision - p_revision,
    'changes', coalesce(
      jsonb_agg(jsonb_build_object('revision', c.revision, 'change_id', c.change_id, 'patch', c.patch) order by c.revision)
        filter (where c.revision is not null),
      '[]'::jsonb
    )
  )
  from public.projects p
  left join public.project_changes c on c.project_id = p.id and c.revision > p_revision
  where p.id = p_project
  group by p.revision
$$;

create or replace function public.project_people(p_project uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_agg(
    jsonb_build_object(
      'id', people.user_id,
      'role', people.role,
      'color', people.color,
      'name', left(coalesce(
        nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''),
        nullif(trim(u.raw_user_meta_data ->> 'name'), ''),
        nullif(trim(u.raw_user_meta_data ->> 'user_name'), ''),
        split_part(u.email, '@', 1),
        'Someone'
      ), 60)
    ) order by people.color, people.user_id
  )
  from (
    select p.user_id, 'owner' as role, 0::smallint as color from public.projects p where p.id = p_project
    union all
    select m.user_id, m.role, m.color from public.project_members m where m.project_id = p_project
  ) people
  join auth.users u on u.id = people.user_id
$$;

-- Editing ---------------------------------------------------------------------------

/* What the caller may do with a project, and who else is on it. Null without access. */
create or replace function public.project_access(p_project uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'role', public.project_role(p.id),
    'version', p.access_version,
    'people', public.project_people(p.id)
  )
  from public.projects p
  where p.id = p_project and public.project_role(p.id) is not null
$$;

/* The project as of its snapshot, the edits since, and the caller's access. */
create or replace function public.open_project(p_project uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'name', p.name,
    'snapshot_revision', p.snapshot_revision,
    'state', jsonb_build_object(
      'ir', p.ir_state,
      'layout', p.layout,
      'chat', coalesce(p.chat_history, '[]'::jsonb),
      'files', coalesce(p.custom_files, '{}'::jsonb),
      'repoUrl', p.exported_repo_url
    ),
    'log', public.project_changes_after(p.id, p.snapshot_revision),
    'access', public.project_access(p.id)
  )
  from public.projects p
  where p.id = p_project and public.project_role(p.id) is not null
$$;

create or replace function public.changes_since(p_project uuid, p_revision bigint)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if public.project_role(p_project) is null then
    raise exception 'You no longer have access to this project.' using errcode = '42501';
  end if;
  return public.project_changes_after(p_project, p_revision);
end
$$;

/*
 * Adds one edit. It only succeeds on top of the latest revision, so the editor has always
 * checked its result against the schema rules in exactly the state it is stored on.
 * Otherwise the caller gets the edits it missed, and tries again on top of those.
 */
create or replace function public.commit_change(p_project uuid, p_base bigint, p_change_id uuid, p_patch jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  caller_role text := public.project_role(p_project);
  head bigint;
  done bigint;
  size integer;
begin
  if caller_role is null or caller_role = 'viewer' then
    raise exception 'You can view this project, but not change it.' using errcode = '42501';
  end if;
  size := octet_length(p_patch::text);
  if jsonb_typeof(p_patch) is distinct from 'array' or size > 5000000 then
    raise exception 'This edit is too large.' using errcode = '22023';
  end if;

  -- One edit at a time per project.
  select revision into head from public.projects where id = p_project for update;

  -- A retry after a lost answer must not add the edit twice.
  select revision into done from public.project_changes where project_id = p_project and change_id = p_change_id;
  if done is not null then
    return jsonb_build_object('status', 'ok', 'revision', done);
  end if;
  if head is distinct from p_base then
    return public.project_changes_after(p_project, p_base) || jsonb_build_object('status', 'stale');
  end if;

  head := head + 1;
  insert into public.project_changes (project_id, revision, change_id, user_id, patch)
  values (p_project, head, p_change_id, auth.uid(), p_patch);
  perform set_config('archeon.sync', 'on', true);
  update public.projects set revision = head, updated_at = now() where id = p_project;
  perform set_config('archeon.sync', 'off', true);

  perform public.project_broadcast(p_project, 'change', jsonb_build_object(
    'revision', head,
    'change_id', p_change_id,
    -- Realtime limits message size. Without a patch, clients fetch the edit.
    'patch', case when size < 100000 then p_patch end
  ));
  return jsonb_build_object('status', 'ok', 'revision', head);
end
$$;

/* Stores the project as it is after `p_revision`, so opening it does not replay every edit. */
create or replace function public.save_snapshot(p_project uuid, p_revision bigint, p_state jsonb)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  caller_role text := public.project_role(p_project);
  saved boolean;
begin
  if caller_role is null or caller_role = 'viewer' then
    raise exception 'You can view this project, but not change it.' using errcode = '42501';
  end if;
  perform set_config('archeon.sync', 'on', true);
  update public.projects set
    ir_state = p_state -> 'ir',
    layout = coalesce(p_state -> 'layout', '{}'::jsonb),
    chat_history = coalesce(p_state -> 'chat', '[]'::jsonb),
    custom_files = coalesce(p_state -> 'files', '{}'::jsonb),
    exported_repo_url = p_state ->> 'repoUrl',
    snapshot_revision = p_revision
  where id = p_project and p_revision > snapshot_revision and p_revision <= revision;
  saved := found;
  perform set_config('archeon.sync', 'off', true);
  if saved then
    -- Recent edits stay, for clients that were offline for a moment.
    delete from public.project_changes where project_id = p_project and revision <= p_revision - 200;
  end if;
  return saved;
end
$$;

-- Sharing ---------------------------------------------------------------------------

/* Turns a link on ('on'), off ('off') or replaces it ('new'). Returns its token, or null. */
create or replace function public.set_share_link(p_project uuid, p_role text, p_action text)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  result text;
begin
  if public.project_role(p_project) is distinct from 'owner' then
    raise exception 'Only the owner can share this project.' using errcode = '42501';
  end if;
  if p_action in ('off', 'new') then
    delete from public.project_links where project_id = p_project and role = p_role;
  end if;
  if p_action in ('on', 'new') then
    insert into public.project_links (project_id, role, token)
    values (p_project, p_role, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
    on conflict (project_id, role) do nothing;
  end if;
  select token into result from public.project_links where project_id = p_project and role = p_role;
  return result;
end
$$;

/* Makes the caller a member. Returns the project, or null when the link is not valid. */
create or replace function public.join_project(p_token text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  link public.project_links;
  free_color smallint;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '28000';
  end if;
  select * into link from public.project_links where token = p_token;
  if link.project_id is null then
    return null;
  end if;
  if public.project_role(link.project_id) in ('owner', 'editor')
     or public.project_role(link.project_id) = link.role then
    return link.project_id;
  end if;

  perform from public.projects where id = link.project_id for update;
  if (select count(*) from public.project_members where project_id = link.project_id) >= 200 then
    raise exception 'This project already has 200 members.' using errcode = '22023';
  end if;
  -- The owner has colour 0. Members get the lowest one that is least used.
  select c into free_color
  from generate_series(1, 11) c
  order by (select count(*) from public.project_members m where m.project_id = link.project_id and m.color = c), c
  limit 1;

  -- A view link never takes away the right to edit; the check above returns first.
  insert into public.project_members (project_id, user_id, role, color)
  values (link.project_id, auth.uid(), link.role, free_color)
  on conflict (project_id, user_id) do update set role = excluded.role;
  perform public.project_broadcast(link.project_id, 'access', '{}'::jsonb);
  return link.project_id;
end
$$;

/* Changes a member's role, or removes them when `p_role` is null. Members can remove themselves. */
create or replace function public.set_member_role(p_project uuid, p_user uuid, p_role text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if public.project_role(p_project) is distinct from 'owner' and not (p_role is null and p_user = auth.uid()) then
    raise exception 'Only the owner can change who has access.' using errcode = '42501';
  end if;
  if p_role is null then
    delete from public.project_members where project_id = p_project and user_id = p_user;
    if found then
      perform public.project_broadcast(p_project, 'access', '{}'::jsonb);
      perform set_config('archeon.sync', 'on', true);
      update public.projects set access_version = access_version + 1 where id = p_project;
      perform set_config('archeon.sync', 'off', true);
    end if;
  else
    update public.project_members set role = p_role where project_id = p_project and user_id = p_user;
    perform public.project_broadcast(p_project, 'access', '{}'::jsonb);
  end if;
end
$$;

-- Live channels ---------------------------------------------------------------------
-- project:<id>:<access version>:changes   written by the database, read by members
-- project:<id>:<access version>:live      cursors and presence, read and written by members

create or replace function public.can_use_channel(p_topic text, p_write boolean)
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  part text[] := regexp_match(p_topic, '^project:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):([0-9]{1,9}):(live|changes)$');
begin
  if part is null or (p_write and part[3] <> 'live') then
    return false;
  end if;
  return public.project_role(part[1]::uuid) is not null
    and exists (select from public.projects where id = part[1]::uuid and access_version = part[2]::integer);
end
$$;

drop policy if exists "Members can listen to their projects" on realtime.messages;
create policy "Members can listen to their projects" on realtime.messages
  for select to authenticated
  using (realtime.messages.extension in ('broadcast', 'presence') and public.can_use_channel((select realtime.topic()), false));

drop policy if exists "Members can share their cursor" on realtime.messages;
create policy "Members can share their cursor" on realtime.messages
  for insert to authenticated
  with check (realtime.messages.extension in ('broadcast', 'presence') and public.can_use_channel((select realtime.topic()), true));

-- Permissions -----------------------------------------------------------------------

revoke all on function
  public.project_role(uuid), public.project_broadcast(uuid, text, jsonb), public.project_changes_after(uuid, bigint),
  public.project_people(uuid), public.open_project(uuid), public.project_access(uuid), public.changes_since(uuid, bigint),
  public.commit_change(uuid, bigint, uuid, jsonb), public.save_snapshot(uuid, bigint, jsonb),
  public.set_share_link(uuid, text, text), public.join_project(text), public.set_member_role(uuid, uuid, text),
  public.can_use_channel(text, boolean)
from public, anon, authenticated;

grant execute on function
  public.project_role(uuid), public.open_project(uuid), public.project_access(uuid), public.changes_since(uuid, bigint),
  public.commit_change(uuid, bigint, uuid, jsonb), public.save_snapshot(uuid, bigint, jsonb),
  public.set_share_link(uuid, text, text), public.join_project(text), public.set_member_role(uuid, uuid, text),
  public.can_use_channel(text, boolean)
to authenticated;

commit;
