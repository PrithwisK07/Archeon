-- Per-user limits for the AI routes. Counting happens in the database, so the
-- limit holds across server instances and cannot be reset from the browser.

begin;

create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  bucket text not null check (bucket in ('minute', 'day')),
  window_start timestamptz not null,
  used integer not null default 0,
  primary key (user_id, bucket)
);

-- No policies and no grants: only the function below can touch this table.
alter table public.ai_usage enable row level security;
revoke all on public.ai_usage from anon, authenticated;

create or replace function public.consume_ai_quota()
returns table (allowed boolean, retry_after_seconds integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  per_minute constant integer := 10;
  per_day constant integer := 200;
  minute_row public.ai_usage;
  day_row public.ai_usage;
begin
  if caller is null then
    raise exception 'Not signed in' using errcode = '28000';
  end if;

  -- Each upsert locks its row, so parallel requests are counted one at a time.
  insert into public.ai_usage as u (user_id, bucket, window_start, used)
  values (caller, 'minute', date_trunc('minute', now()), 1)
  on conflict (user_id, bucket) do update
    set used = case when u.window_start = excluded.window_start
                    then least(u.used, per_minute) + 1 else 1 end,
        window_start = excluded.window_start
  returning * into minute_row;

  if minute_row.used > per_minute then
    return query select false,
      ceil(extract(epoch from minute_row.window_start + interval '1 minute' - now()))::integer;
    return;
  end if;

  insert into public.ai_usage as u (user_id, bucket, window_start, used)
  values (caller, 'day', date_trunc('day', now()), 1)
  on conflict (user_id, bucket) do update
    set used = case when u.window_start = excluded.window_start
                    then least(u.used, per_day) + 1 else 1 end,
        window_start = excluded.window_start
  returning * into day_row;

  if day_row.used > per_day then
    return query select false,
      ceil(extract(epoch from day_row.window_start + interval '1 day' - now()))::integer;
    return;
  end if;

  return query select true, 0;
end
$$;

revoke all on function public.consume_ai_quota() from public, anon;
grant execute on function public.consume_ai_quota() to authenticated;

commit;
