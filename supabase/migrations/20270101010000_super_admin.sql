-- ===========================================================================
-- Telegram Join — super admin, admin accounts and per-admin workspaces
--
-- Security model
--   * `admins` and `admin_workspaces` are private: RLS enabled, no policies,
--     service_role only.
--   * Admin passwords are stored as PBKDF2-SHA256 hashes by the admin Edge
--     Function, never as plain text.
--   * Primary workspace data stays in `app_settings` / `stats`; admin clicks
--     are attributed through `click_events.admin_id` and counted in
--     `admin_workspaces`.
--   * Every new analytics RPC is SECURITY DEFINER and executable by
--     service_role only.
-- ===========================================================================

create table if not exists public.admins (
  id uuid primary key default gen_random_uuid(),
  username text not null unique
    check (username = lower(username) and username ~ '^[a-z0-9][a-z0-9_-]{2,23}$'),
  display_name text not null check (char_length(display_name) between 1 and 60),
  password_hash text not null,
  telegram_chat_id text,
  is_active boolean not null default true,
  session_version integer not null default 1 check (session_version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);

create table if not exists public.admin_workspaces (
  admin_id uuid primary key references public.admins(id) on delete cascade,
  telegram_url text not null default 'https://t.me/your_channel',
  total_clicks bigint not null default 0 check (total_clicks >= 0),
  total_joins integer check (total_joins is null or total_joins >= 0),
  joins_updated_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.click_events add column if not exists admin_id uuid;
alter table public.admin_login_attempts add column if not exists username text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'click_events_admin_id_fkey'
  ) then
    alter table public.click_events
      add constraint click_events_admin_id_fkey
      foreign key (admin_id) references public.admins(id) on delete cascade;
  end if;
end;
$$;

create index if not exists click_events_admin_created_idx
  on public.click_events (admin_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Row level security and privileges
-- ---------------------------------------------------------------------------

alter table public.admins enable row level security;
alter table public.admin_workspaces enable row level security;

revoke all on table public.admins from anon, authenticated;
revoke all on table public.admin_workspaces from anon, authenticated;

grant all on table public.admins to service_role;
grant all on table public.admin_workspaces to service_role;

-- ---------------------------------------------------------------------------
-- record_admin_click: atomically rate-limit and count a click for one admin
-- ---------------------------------------------------------------------------

create or replace function public.record_admin_click(
  p_admin_id uuid,
  p_ip_hash text,
  p_referrer text default null,
  p_country text default null,
  p_device text default null,
  p_limit integer default 30,
  p_window_seconds integer default 60
)
returns table (counted boolean, click_total bigint)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ip text := 'admin:' || p_admin_id::text || ':' ||
    coalesce(nullif(left(p_ip_hash, 128), ''), 'anonymous');
  v_now timestamptz := now();
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 1000);
  v_window integer := least(greatest(coalesce(p_window_seconds, 60), 1), 3600);
  v_count integer;
  v_total bigint;
  v_active boolean;
begin
  select a.is_active, aw.total_clicks
    into v_active, v_total
  from public.admin_workspaces aw
  join public.admins a on a.id = aw.admin_id
  where aw.admin_id = p_admin_id
  for update of aw;

  if v_active is distinct from true then
    return query select false, null::bigint;
    return;
  end if;

  insert into public.click_rate_limits as rl (ip_hash, window_start, count)
  values (v_ip, v_now, 1)
  on conflict (ip_hash) do update
    set count = case
          when rl.window_start <= v_now - make_interval(secs => v_window) then 1
          else rl.count + 1
        end,
        window_start = case
          when rl.window_start <= v_now - make_interval(secs => v_window) then v_now
          else rl.window_start
        end
  returning rl.count into v_count;

  if v_count > v_limit then
    return query select false, coalesce(v_total, 0::bigint);
    return;
  end if;

  update public.admin_workspaces aw
  set total_clicks = aw.total_clicks + 1,
      updated_at = v_now
  where aw.admin_id = p_admin_id
  returning aw.total_clicks into v_total;

  insert into public.click_events (created_at, country, device, referrer, admin_id)
  values (
    v_now,
    nullif(left(coalesce(p_country, ''), 8), ''),
    nullif(left(coalesce(p_device, ''), 60), ''),
    nullif(left(coalesce(p_referrer, ''), 120), ''),
    p_admin_id
  );

  delete from public.click_rate_limits rl
  where rl.window_start < v_now - interval '1 day';

  delete from public.click_events ce
  where ce.created_at < v_now - interval '180 days';

  return query select true, coalesce(v_total, 0::bigint);
end;
$$;

revoke all on function public.record_admin_click(uuid, text, text, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.record_admin_click(uuid, text, text, text, text, integer, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- Daily click series
-- ---------------------------------------------------------------------------

create or replace function public.get_workspace_daily_clicks(
  p_admin_id uuid,
  p_days integer default 14
)
returns table (day date, clicks bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with bounds as (
    select
      (now() at time zone 'utc')::date as today,
      least(greatest(coalesce(p_days, 14), 1), 90) as days
  ),
  series as (
    select generate_series(today - (days - 1), today, interval '1 day')::date as day
    from bounds
  )
  select
    s.day,
    (
      select count(*)
      from public.click_events e
      where e.created_at >= (s.day::timestamp at time zone 'utc')
        and e.created_at < ((s.day + 1)::timestamp at time zone 'utc')
        and (
          (p_admin_id is null and e.admin_id is null)
          or e.admin_id = p_admin_id
        )
    )::bigint as clicks
  from series s
  order by s.day;
$$;

revoke all on function public.get_workspace_daily_clicks(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.get_workspace_daily_clicks(uuid, integer)
  to service_role;

create or replace function public.get_super_daily_clicks(p_days integer default 14)
returns table (day date, clicks bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with bounds as (
    select
      (now() at time zone 'utc')::date as today,
      least(greatest(coalesce(p_days, 14), 1), 90) as days
  ),
  series as (
    select generate_series(today - (days - 1), today, interval '1 day')::date as day
    from bounds
  )
  select
    s.day,
    (
      select count(*)
      from public.click_events e
      where e.created_at >= (s.day::timestamp at time zone 'utc')
        and e.created_at < ((s.day + 1)::timestamp at time zone 'utc')
    )::bigint as clicks
  from series s
  order by s.day;
$$;

revoke all on function public.get_super_daily_clicks(integer)
  from public, anon, authenticated;
grant execute on function public.get_super_daily_clicks(integer) to service_role;

-- ---------------------------------------------------------------------------
-- Hourly distribution (UTC)
-- ---------------------------------------------------------------------------

create or replace function public.get_workspace_hourly(
  p_admin_id uuid,
  p_days integer default 30
)
returns table (hour integer, clicks bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with bounds as (
    select
      least(greatest(coalesce(p_days, 30), 1), 90) as days,
      (
        ((now() at time zone 'utc')::date - (least(greatest(coalesce(p_days, 30), 1), 90) - 1))
        ::timestamp at time zone 'utc'
      ) as since_ts
  ),
  hours as (
    select generate_series(0, 23)::integer as hour
  )
  select
    h.hour,
    (
      select count(*)
      from public.click_events e, bounds b
      where e.created_at >= b.since_ts
        and (
          (p_admin_id is null and e.admin_id is null)
          or e.admin_id = p_admin_id
        )
        and extract(hour from (e.created_at at time zone 'utc'))::integer = h.hour
    )::bigint as clicks
  from hours h
  order by h.hour;
$$;

revoke all on function public.get_workspace_hourly(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.get_workspace_hourly(uuid, integer) to service_role;

create or replace function public.get_super_hourly(p_days integer default 30)
returns table (hour integer, clicks bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with bounds as (
    select
      least(greatest(coalesce(p_days, 30), 1), 90) as days,
      (
        ((now() at time zone 'utc')::date - (least(greatest(coalesce(p_days, 30), 1), 90) - 1))
        ::timestamp at time zone 'utc'
      ) as since_ts
  ),
  hours as (
    select generate_series(0, 23)::integer as hour
  )
  select
    h.hour,
    (
      select count(*)
      from public.click_events e, bounds b
      where e.created_at >= b.since_ts
        and extract(hour from (e.created_at at time zone 'utc'))::integer = h.hour
    )::bigint as clicks
  from hours h
  order by h.hour;
$$;

revoke all on function public.get_super_hourly(integer)
  from public, anon, authenticated;
grant execute on function public.get_super_hourly(integer) to service_role;

-- ---------------------------------------------------------------------------
-- Device, country and referrer breakdowns
-- ---------------------------------------------------------------------------

create or replace function public.get_workspace_breakdowns(
  p_admin_id uuid,
  p_days integer default 30
)
returns table (kind text, label text, clicks bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with bounds as (
    select
      least(greatest(coalesce(p_days, 30), 1), 90) as days,
      (
        ((now() at time zone 'utc')::date - (least(greatest(coalesce(p_days, 30), 1), 90) - 1))
        ::timestamp at time zone 'utc'
      ) as since_ts
  ),
  filtered as (
    select e.country, e.device, e.referrer
    from public.click_events e, bounds b
    where e.created_at >= b.since_ts
      and (
        (p_admin_id is null and e.admin_id is null)
        or e.admin_id = p_admin_id
      )
  ),
  devices as (
    select coalesce(nullif(device, ''), 'Unknown') as label, count(*)::bigint as clicks
    from filtered
    group by 1
    order by clicks desc, label asc
    limit 8
  ),
  countries as (
    select coalesce(nullif(country, ''), 'Unknown') as label, count(*)::bigint as clicks
    from filtered
    group by 1
    order by clicks desc, label asc
    limit 8
  ),
  referrers as (
    select coalesce(nullif(referrer, ''), 'Direct') as label, count(*)::bigint as clicks
    from filtered
    group by 1
    order by clicks desc, label asc
    limit 8
  )
  select 'device'::text, label, clicks from devices
  union all
  select 'country'::text, label, clicks from countries
  union all
  select 'referrer'::text, label, clicks from referrers;
$$;

revoke all on function public.get_workspace_breakdowns(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.get_workspace_breakdowns(uuid, integer) to service_role;

create or replace function public.get_super_breakdowns(p_days integer default 30)
returns table (kind text, label text, clicks bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with bounds as (
    select
      least(greatest(coalesce(p_days, 30), 1), 90) as days,
      (
        ((now() at time zone 'utc')::date - (least(greatest(coalesce(p_days, 30), 1), 90) - 1))
        ::timestamp at time zone 'utc'
      ) as since_ts
  ),
  filtered as (
    select e.country, e.device, e.referrer
    from public.click_events e, bounds b
    where e.created_at >= b.since_ts
  ),
  devices as (
    select coalesce(nullif(device, ''), 'Unknown') as label, count(*)::bigint as clicks
    from filtered
    group by 1
    order by clicks desc, label asc
    limit 8
  ),
  countries as (
    select coalesce(nullif(country, ''), 'Unknown') as label, count(*)::bigint as clicks
    from filtered
    group by 1
    order by clicks desc, label asc
    limit 8
  ),
  referrers as (
    select coalesce(nullif(referrer, ''), 'Direct') as label, count(*)::bigint as clicks
    from filtered
    group by 1
    order by clicks desc, label asc
    limit 8
  )
  select 'device'::text, label, clicks from devices
  union all
  select 'country'::text, label, clicks from countries
  union all
  select 'referrer'::text, label, clicks from referrers;
$$;

revoke all on function public.get_super_breakdowns(integer)
  from public, anon, authenticated;
grant execute on function public.get_super_breakdowns(integer) to service_role;

-- ---------------------------------------------------------------------------
-- Per-workspace summaries for the super admin ledger
-- ---------------------------------------------------------------------------

create or replace function public.get_workspace_summaries(p_days integer default 30)
returns table (
  admin_id uuid,
  total_clicks bigint,
  total_joins integer,
  joins_updated_at timestamptz,
  updated_at timestamptz,
  today_clicks bigint,
  week_clicks bigint,
  range_clicks bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with bounds as (
    select
      (now() at time zone 'utc')::date as today,
      (now() at time zone 'utc')::date - (least(greatest(coalesce(p_days, 30), 1), 90) - 1) as range_start
  )
  select
    null::uuid as admin_id,
    s.total_clicks,
    s.total_joins,
    s.joins_updated_at,
    s.updated_at,
    (
      select count(*)::bigint from public.click_events e, bounds b
      where e.admin_id is null
        and e.created_at >= (b.today::timestamp at time zone 'utc')
        and e.created_at < ((b.today + 1)::timestamp at time zone 'utc')
    ) as today_clicks,
    (
      select count(*)::bigint from public.click_events e, bounds b
      where e.admin_id is null
        and e.created_at >= ((b.today - 6)::timestamp at time zone 'utc')
        and e.created_at < ((b.today + 1)::timestamp at time zone 'utc')
    ) as week_clicks,
    (
      select count(*)::bigint from public.click_events e, bounds b
      where e.admin_id is null
        and e.created_at >= (b.range_start::timestamp at time zone 'utc')
        and e.created_at < ((b.today + 1)::timestamp at time zone 'utc')
    ) as range_clicks
  from public.stats s, bounds b
  where s.id = 1

  union all

  select
    aw.admin_id,
    aw.total_clicks,
    aw.total_joins,
    aw.joins_updated_at,
    aw.updated_at,
    (
      select count(*)::bigint from public.click_events e, bounds b
      where e.admin_id = aw.admin_id
        and e.created_at >= (b.today::timestamp at time zone 'utc')
        and e.created_at < ((b.today + 1)::timestamp at time zone 'utc')
    ) as today_clicks,
    (
      select count(*)::bigint from public.click_events e, bounds b
      where e.admin_id = aw.admin_id
        and e.created_at >= ((b.today - 6)::timestamp at time zone 'utc')
        and e.created_at < ((b.today + 1)::timestamp at time zone 'utc')
    ) as week_clicks,
    (
      select count(*)::bigint from public.click_events e, bounds b
      where e.admin_id = aw.admin_id
        and e.created_at >= (b.range_start::timestamp at time zone 'utc')
        and e.created_at < ((b.today + 1)::timestamp at time zone 'utc')
    ) as range_clicks
  from public.admin_workspaces aw, bounds b;
$$;

revoke all on function public.get_workspace_summaries(integer)
  from public, anon, authenticated;
grant execute on function public.get_workspace_summaries(integer) to service_role;
