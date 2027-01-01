-- ===========================================================================
-- Telegram Join — initial schema
--
-- Security model
--   * The browser can read ONLY the single aggregate `stats` row (for Realtime).
--   * `app_settings`, `click_events`, rate limits and login attempts have RLS
--     enabled with no anon/authenticated policies; only service_role can touch
--     them (Edge Functions use the service-role key server-side).
--   * `record_click` and `get_daily_clicks` are SECURITY DEFINER functions that
--     are executable by service_role only.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.app_settings (
  id smallint primary key default 1 check (id = 1),
  telegram_url text not null default 'https://t.me/your_channel',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.stats (
  id smallint primary key default 1 check (id = 1),
  total_clicks bigint not null default 0 check (total_clicks >= 0),
  -- Current Telegram member count, synced through the Bot API. NULL = never synced.
  total_joins integer check (total_joins is null or total_joins >= 0),
  joins_updated_at timestamptz,
  updated_at timestamptz not null default now()
);

-- One anonymous row per counted click. No IP addresses, names or IDs are stored.
create table if not exists public.click_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  country text,
  device text,
  referrer text
);

create index if not exists click_events_created_at_idx
  on public.click_events (created_at desc);

-- Short-lived per-IP rate-limit windows (keyed by a salted hash, never a raw IP).
create table if not exists public.click_rate_limits (
  ip_hash text primary key,
  window_start timestamptz not null default now(),
  count integer not null default 0
);

create index if not exists click_rate_limits_window_start_idx
  on public.click_rate_limits (window_start);

-- Password login throttling / audit trail, also keyed by a salted hash.
create table if not exists public.admin_login_attempts (
  id bigint generated always as identity primary key,
  ip_hash text not null,
  attempted_at timestamptz not null default now(),
  success boolean not null default false
);

create index if not exists admin_login_attempts_lookup_idx
  on public.admin_login_attempts (ip_hash, attempted_at desc);

-- ---------------------------------------------------------------------------
-- Seed the singleton rows
-- ---------------------------------------------------------------------------

insert into public.app_settings (id) values (1)
on conflict (id) do nothing;

insert into public.stats (id) values (1)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.app_settings enable row level security;
alter table public.stats enable row level security;
alter table public.click_events enable row level security;
alter table public.click_rate_limits enable row level security;
alter table public.admin_login_attempts enable row level security;

-- Aggregate counts are safe to expose to the public anon key so the admin
-- dashboard can subscribe to Realtime updates. Nothing else is readable.
drop policy if exists "Aggregate stats are publicly readable" on public.stats;
create policy "Aggregate stats are publicly readable"
  on public.stats
  for select
  to anon, authenticated
  using (true);

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

grant usage on schema public to anon, authenticated, service_role;

revoke all on table public.app_settings from anon, authenticated;
revoke all on table public.click_events from anon, authenticated;
revoke all on table public.click_rate_limits from anon, authenticated;
revoke all on table public.admin_login_attempts from anon, authenticated;
revoke all on table public.stats from anon, authenticated;

grant select on table public.stats to anon, authenticated;

grant all on table public.app_settings to service_role;
grant all on table public.stats to service_role;
grant all on table public.click_events to service_role;
grant all on table public.click_rate_limits to service_role;
grant all on table public.admin_login_attempts to service_role;

grant usage, select on sequence public.click_events_id_seq to service_role;
grant usage, select on sequence public.admin_login_attempts_id_seq to service_role;

-- ---------------------------------------------------------------------------
-- record_click: atomically rate-limit and count one landing-page click
-- ---------------------------------------------------------------------------

create or replace function public.record_click(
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
  v_ip text := coalesce(nullif(left(p_ip_hash, 128), ''), 'anonymous');
  v_now timestamptz := now();
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 1000);
  v_window integer := least(greatest(coalesce(p_window_seconds, 60), 1), 3600);
  v_count integer;
  v_total bigint;
begin
  -- Upsert the current window for this hashed IP. A stale window resets to 1.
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

  select s.total_clicks into v_total
  from public.stats s
  where s.id = 1;

  -- Over the limit: do not count the click, but still return the true total.
  if v_count > v_limit then
    return query select false, coalesce(v_total, 0::bigint);
    return;
  end if;

  update public.stats s
  set total_clicks = s.total_clicks + 1,
      updated_at = v_now
  where s.id = 1
  returning s.total_clicks into v_total;

  insert into public.click_events (created_at, country, device, referrer)
  values (
    v_now,
    nullif(left(coalesce(p_country, ''), 8), ''),
    nullif(left(coalesce(p_device, ''), 60), ''),
    nullif(left(coalesce(p_referrer, ''), 120), '')
  );

  -- Opportunistic retention clean-up, so no scheduler is required.
  delete from public.click_rate_limits rl
  where rl.window_start < v_now - interval '1 day';

  delete from public.click_events ce
  where ce.created_at < v_now - interval '180 days';

  return query select true, coalesce(v_total, 0::bigint);
end;
$$;

revoke all on function public.record_click(text, text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.record_click(text, text, text, text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- get_daily_clicks: UTC click totals for the admin chart
-- ---------------------------------------------------------------------------

create or replace function public.get_daily_clicks(p_days integer default 14)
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
    select
      generate_series(
        today - (days - 1),
        today,
        interval '1 day'
      )::date as day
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

revoke all on function public.get_daily_clicks(integer) from public, anon, authenticated;
grant execute on function public.get_daily_clicks(integer) to service_role;

-- ---------------------------------------------------------------------------
-- Realtime: publish the aggregate stats row so refreshes reach the dashboard
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (
    select 1
    from pg_publication
    where pubname = 'supabase_realtime'
      and not puballtables
  ) and not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'stats'
  ) then
    alter publication supabase_realtime add table public.stats;
  end if;
exception
  when others then
    -- Realtime is an enhancement, never a reason to fail the migration.
    raise notice 'Could not add public.stats to supabase_realtime: %', sqlerrm;
end;
$$;
