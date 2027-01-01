-- ===========================================================================
-- Telegram Join — admin payment schedule and automatic public pause
--
--   * `paid_until` is the last UTC calendar day an admin's public link stays
--     active. A null date means no payment schedule is set.
--   * `monthly_fee_cents` and `currency` record the agreed monthly fee for the
--     super admin ledger. They never affect public behavior on their own.
--   * Once `paid_until` is before today's UTC date, the admin's public link
--     falls back to the generic destination and stops counting clicks. The
--     manual `is_active` flag keeps working independently.
-- ===========================================================================

alter table public.admins
  add column if not exists paid_until date,
  add column if not exists monthly_fee_cents integer not null default 0
    check (monthly_fee_cents >= 0 and monthly_fee_cents <= 100000000),
  add column if not exists currency text not null default 'USD'
    check (currency ~ '^[A-Z]{3}$');

create index if not exists admins_paid_until_idx
  on public.admins (paid_until)
  where paid_until is not null;

-- record_admin_click: keep the same atomic click counting, but require the
-- payment schedule to still be current (or unset).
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
  v_today date := (v_now at time zone 'utc')::date;
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 1000);
  v_window integer := least(greatest(coalesce(p_window_seconds, 60), 1), 3600);
  v_count integer;
  v_total bigint;
  v_public boolean;
begin
  select (a.is_active and (a.paid_until is null or a.paid_until >= v_today)),
         aw.total_clicks
    into v_public, v_total
  from public.admin_workspaces aw
  join public.admins a on a.id = aw.admin_id
  where aw.admin_id = p_admin_id
  for update of aw;

  if v_public is distinct from true then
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
