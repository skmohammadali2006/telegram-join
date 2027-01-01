// Applies the migrations to an in-process Postgres (PGlite) and verifies the
// schema, privileges, click counting, rate limiting and daily analytics.
//   pnpm test:db
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const migrationsDir = new URL("../supabase/migrations/", import.meta.url);

const check = (name, ok, extra = "") => {
  if (!ok) {
    console.error(`✗ ${name}${extra ? ` — ${extra}` : ""}`);
    process.exitCode = 1;
  } else {
    console.log(`✓ ${name}`);
  }
};

const one = async (query, params) => (await db.query(query, params)).rows[0];
const all = async (query, params) => (await db.query(query, params)).rows;
const expectError = async (query) => {
  try {
    await db.query(query);
    return null;
  } catch (error) {
    return error;
  }
};

await db.exec(`
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  end $$;
  grant usage on schema public to anon, authenticated, service_role;

  -- Supabase projects already have this publication; create it here if PGlite supports it.
  do $$ begin
    begin
      create publication supabase_realtime;
    exception when others then null;
    end;
  end $$;
`);

const migrations = readdirSync(migrationsDir)
  .filter((file) => file.endsWith(".sql"))
  .sort();

for (const file of migrations) {
  await db.exec(readFileSync(new URL(file, migrationsDir), "utf8"));
  console.log(`  applied ${file}`);
}

// ---------------------------------------------------------------------------
// Schema + seed
// ---------------------------------------------------------------------------

const tables = await all(`
  select tablename, rowsecurity
  from pg_tables
  where schemaname = 'public' and tablename in
    ('app_settings', 'stats', 'click_events', 'click_rate_limits', 'admin_login_attempts', 'admins', 'admin_workspaces')
  order by tablename
`);
check("seven public tables exist", tables.length === 7, `found=${tables.length}`);
check("RLS enabled on every public table", tables.every((t) => t.rowsecurity === true));

const adminColumns = await all(`
  select column_name
  from information_schema.columns
  where table_schema = 'public' and table_name = 'admins'
    and column_name in ('paid_until', 'monthly_fee_cents', 'currency')
  order by column_name
`);
check(
  "admins includes payment schedule columns",
  adminColumns.map((row) => row.column_name).join(",") === "currency,monthly_fee_cents,paid_until",
  adminColumns.map((row) => row.column_name).join(","),
);

const seededSettings = await one("select id, telegram_url from public.app_settings");
check(
  "app_settings singleton seeded with placeholder",
  seededSettings?.id === 1 && seededSettings.telegram_url === "https://t.me/your_channel",
);
const seededStats = await one("select * from public.stats");
check(
  "stats singleton starts at zero",
  seededStats?.id === 1 &&
    Number(seededStats.total_clicks) === 0 &&
    seededStats.total_joins === null &&
    seededStats.joins_updated_at === null,
);

// Only the stats table is readable by the public roles.
const anonGrants = await all(`
  select table_name
  from information_schema.role_table_grants
  where grantee = 'anon' and table_schema = 'public'
  order by table_name
`);
check(
  "anon can read stats and nothing else",
  anonGrants.length === 1 && anonGrants[0].table_name === "stats",
  anonGrants.map((g) => g.table_name).join(","),
);
const policies = await all("select tablename, policyname from pg_policies where schemaname = 'public'");
check(
  "only the aggregate stats table has an RLS policy",
  policies.length === 1 && policies[0].tablename === "stats",
  policies.map((p) => `${p.tablename}:${p.policyname}`).join(","),
);

// ---------------------------------------------------------------------------
// RPC privileges
// ---------------------------------------------------------------------------

const privileges = await one(`
  select
    has_function_privilege('anon', 'public.record_click(text,text,text,text,integer,integer)', 'EXECUTE') as anon_click,
    has_function_privilege('authenticated', 'public.record_click(text,text,text,text,integer,integer)', 'EXECUTE') as auth_click,
    has_function_privilege('service_role', 'public.record_click(text,text,text,text,integer,integer)', 'EXECUTE') as service_click,
    has_function_privilege('anon', 'public.get_daily_clicks(integer)', 'EXECUTE') as anon_daily,
    has_function_privilege('service_role', 'public.get_daily_clicks(integer)', 'EXECUTE') as service_daily,
    has_function_privilege('anon', 'public.record_admin_click(uuid,text,text,text,text,integer,integer)', 'EXECUTE') as anon_admin_click,
    has_function_privilege('authenticated', 'public.record_admin_click(uuid,text,text,text,text,integer,integer)', 'EXECUTE') as auth_admin_click,
    has_function_privilege('service_role', 'public.record_admin_click(uuid,text,text,text,text,integer,integer)', 'EXECUTE') as service_admin_click,
    has_function_privilege('anon', 'public.get_workspace_daily_clicks(uuid,integer)', 'EXECUTE') as anon_ws_daily,
    has_function_privilege('service_role', 'public.get_workspace_daily_clicks(uuid,integer)', 'EXECUTE') as service_ws_daily,
    has_function_privilege('anon', 'public.get_super_daily_clicks(integer)', 'EXECUTE') as anon_super_daily,
    has_function_privilege('service_role', 'public.get_super_daily_clicks(integer)', 'EXECUTE') as service_super_daily,
    has_function_privilege('anon', 'public.get_workspace_hourly(uuid,integer)', 'EXECUTE') as anon_ws_hourly,
    has_function_privilege('service_role', 'public.get_workspace_hourly(uuid,integer)', 'EXECUTE') as service_ws_hourly,
    has_function_privilege('anon', 'public.get_super_hourly(integer)', 'EXECUTE') as anon_super_hourly,
    has_function_privilege('service_role', 'public.get_super_hourly(integer)', 'EXECUTE') as service_super_hourly,
    has_function_privilege('anon', 'public.get_workspace_breakdowns(uuid,integer)', 'EXECUTE') as anon_ws_breakdowns,
    has_function_privilege('service_role', 'public.get_workspace_breakdowns(uuid,integer)', 'EXECUTE') as service_ws_breakdowns,
    has_function_privilege('anon', 'public.get_super_breakdowns(integer)', 'EXECUTE') as anon_super_breakdowns,
    has_function_privilege('service_role', 'public.get_super_breakdowns(integer)', 'EXECUTE') as service_super_breakdowns,
    has_function_privilege('anon', 'public.get_workspace_summaries(integer)', 'EXECUTE') as anon_summaries,
    has_function_privilege('service_role', 'public.get_workspace_summaries(integer)', 'EXECUTE') as service_summaries
`);
check(
  "click + daily RPCs are executable by service_role only",
  privileges.anon_click === false &&
    privileges.auth_click === false &&
    privileges.service_click === true &&
    privileges.anon_daily === false &&
    privileges.service_daily === true &&
    privileges.anon_admin_click === false &&
    privileges.auth_admin_click === false &&
    privileges.service_admin_click === true &&
    privileges.anon_ws_daily === false &&
    privileges.service_ws_daily === true &&
    privileges.anon_super_daily === false &&
    privileges.service_super_daily === true &&
    privileges.anon_ws_hourly === false &&
    privileges.service_ws_hourly === true &&
    privileges.anon_super_hourly === false &&
    privileges.service_super_hourly === true &&
    privileges.anon_ws_breakdowns === false &&
    privileges.service_ws_breakdowns === true &&
    privileges.anon_super_breakdowns === false &&
    privileges.service_super_breakdowns === true &&
    privileges.anon_summaries === false &&
    privileges.service_summaries === true,
);

// ---------------------------------------------------------------------------
// Anonymous RLS behaviour
// ---------------------------------------------------------------------------

await db.exec("set role anon");
const anonStats = await one("select total_clicks from public.stats");
check("anon can select aggregate stats", Number(anonStats.total_clicks) === 0);
const anonSettings = await expectError("select * from public.app_settings");
check("anon cannot read app_settings", anonSettings !== null);
const anonEvents = await expectError("select * from public.click_events");
check("anon cannot read click_events", anonEvents !== null);
const anonAdmins = await expectError("select * from public.admins");
check("anon cannot read admins", anonAdmins !== null);
const anonWorkspaces = await expectError("select * from public.admin_workspaces");
check("anon cannot read admin_workspaces", anonWorkspaces !== null);
const anonUpdate = await expectError("update public.stats set total_clicks = 999");
check("anon cannot write stats", anonUpdate !== null);
const anonRpc = await expectError(
  "select * from public.record_click('attacker', null, null, null, 30, 60)",
);
check("anon cannot execute record_click", anonRpc !== null);
await db.exec("reset role");

// ---------------------------------------------------------------------------
// record_click
// ---------------------------------------------------------------------------

await db.exec("set role service_role");
const first = await one(
  "select * from public.record_click('hash-a', 'news.ycombinator.com', 'IN', 'Android · Chrome', 30, 60)",
);
check("first click counts and returns total 1", first.counted === true && Number(first.click_total) === 1);
await db.exec("reset role");

const event = await one("select country, device, referrer from public.click_events order by id desc limit 1");
check(
  "click event stores only safe, truncated metadata",
  event.country === "IN" && event.device === "Android · Chrome" && event.referrer === "news.ycombinator.com",
);

const longValues = await one(
  "select * from public.record_click($1, $2, $3, $4, 30, 60)",
  ["hash-b", "r".repeat(400), "INDIALAND", "d".repeat(200)],
);
check("second click from another hash counts", longValues.counted === true && Number(longValues.click_total) === 2);
const truncated = await one("select country, device, referrer from public.click_events order by id desc limit 1");
check(
  "long metadata is clipped to column limits",
  truncated.referrer.length === 120 && truncated.device.length === 60 && truncated.country.length === 8,
);

// Rate limit: limit=2 in a 60s window.
const limited = [];
for (let i = 0; i < 3; i += 1) {
  limited.push(
    await one("select * from public.record_click('hash-limit', null, null, 'Test', 2, 60)"),
  );
}
check(
  "rate limit counts the first two clicks in a window and rejects the third",
  limited[0].counted === true &&
    limited[1].counted === true &&
    limited[2].counted === false &&
    Number(limited[1].click_total) === 4 &&
    Number(limited[2].click_total) === 4,
);

// Once the window is stale, the same hash counts again.
await db.query(
  "update public.click_rate_limits set window_start = now() - interval '2 minutes' where ip_hash = 'hash-limit'",
);
const afterWindow = await one("select * from public.record_click('hash-limit', null, null, 'Test', 2, 60)");
check("stale rate-limit window resets and counts again", afterWindow.counted === true && Number(afterWindow.click_total) === 5);

// Missing hash falls back to a shared "anonymous" key instead of failing.
const anonymous = await one("select * from public.record_click(null, null, null, null, 30, 60)");
check("null IP hash still counts safely", anonymous.counted === true && Number(anonymous.click_total) === 6);

const totals = await one(`
  select
    (select count(*)::int from public.click_events) as events,
    (select total_clicks::int from public.stats where id = 1) as clicks
`);
check("stats total matches stored click events", totals.events === 6 && totals.clicks === 6);

// ---------------------------------------------------------------------------
// get_daily_clicks
// ---------------------------------------------------------------------------

const daily = await all("select day, clicks from public.get_daily_clicks(14)");
check("daily chart returns exactly 14 UTC days", daily.length === 14);
const dailySum = daily.reduce((sum, row) => sum + Number(row.clicks), 0);
check("daily chart sums to all clicks", dailySum === 6, `sum=${dailySum}`);
check(
  "daily chart is ordered oldest to newest",
  daily.every(
    (row, i) => i === 0 || new Date(daily[i - 1].day).getTime() <= new Date(row.day).getTime(),
  ),
);
const today = daily[daily.length - 1];
check("today's bucket holds today's clicks", Number(today.clicks) === 6, `today=${today.clicks}`);
const clamped = await all("select day from public.get_daily_clicks(999)");
check("daily chart clamps large ranges to 90 days", clamped.length === 90);

// ---------------------------------------------------------------------------
// Admin workspaces: click attribution, scoped analytics and deletion cascade
// ---------------------------------------------------------------------------

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
await db.query(
  "insert into public.admins (id, username, display_name, password_hash) values ($1, 'alice', 'Alice', 'pbkdf2$sha256$210000$c2FsdA$ZGVyaXZlZA')",
  [ADMIN_ID],
);
await db.query(
  "insert into public.admin_workspaces (admin_id, telegram_url) values ($1, 'https://t.me/alice_channel')",
  [ADMIN_ID],
);

const badFee = await expectError(
  `update public.admins set monthly_fee_cents = -1 where id = '${ADMIN_ID}'`,
);
check("monthly fee rejects negative values", badFee !== null);
const badCurrency = await expectError(
  `update public.admins set currency = 'rupees' where id = '${ADMIN_ID}'`,
);
check("currency accepts only three uppercase letters", badCurrency !== null);

const adminClick = await one(
  "select * from public.record_admin_click($1, 'admin-hash', 'example.org', 'US', 'Desktop · Firefox', 30, 60)",
  [ADMIN_ID],
);
check(
  "admin click counts on its own workspace",
  adminClick.counted === true && Number(adminClick.click_total) === 1,
);
const adminEvent = await one("select admin_id from public.click_events where admin_id is not null order by id desc limit 1");
check("admin click event is attributed to the admin", adminEvent.admin_id === ADMIN_ID);
const primaryAfterAdmin = await one("select total_clicks::int as clicks from public.stats where id = 1");
check("admin clicks never touch primary stats", primaryAfterAdmin.clicks === 6, `clicks=${primaryAfterAdmin.clicks}`);

const adminLimited = [];
for (let i = 0; i < 3; i += 1) {
  adminLimited.push(
    await one("select * from public.record_admin_click($1, 'admin-limit', null, null, 'Test', 2, 60)", [ADMIN_ID]),
  );
}
check(
  "admin clicks are rate limited per workspace",
  adminLimited[0].counted === true &&
    adminLimited[1].counted === true &&
    adminLimited[2].counted === false &&
    Number(adminLimited[1].click_total) === 3 &&
    Number(adminLimited[2].click_total) === 3,
);

await db.query("update public.admins set is_active = false where id = $1", [ADMIN_ID]);
const pausedClick = await one(
  "select * from public.record_admin_click($1, 'admin-hash', null, null, 'Test', 30, 60)",
  [ADMIN_ID],
);
check("paused admins stop counting clicks", pausedClick.counted === false && pausedClick.click_total === null);
await db.query("update public.admins set is_active = true where id = $1", [ADMIN_ID]);

const wsDaily = await all("select day, clicks from public.get_workspace_daily_clicks($1, 14)", [ADMIN_ID]);
const wsDailySum = wsDaily.reduce((sum, row) => sum + Number(row.clicks), 0);
check("workspace daily series covers exactly 14 days and sums to its clicks", wsDaily.length === 14 && wsDailySum === 3, `sum=${wsDailySum}`);
const primaryDaily = await all("select clicks from public.get_workspace_daily_clicks(null, 14)");
const primaryDailySum = primaryDaily.reduce((sum, row) => sum + Number(row.clicks), 0);
check("primary workspace daily series excludes admin clicks", primaryDailySum === 6, `sum=${primaryDailySum}`);
const superDaily = await all("select clicks from public.get_super_daily_clicks(14)");
const superDailySum = superDaily.reduce((sum, row) => sum + Number(row.clicks), 0);
check("super daily series includes every workspace", superDailySum === 9, `sum=${superDailySum}`);
const wsHourly = await all("select hour, clicks from public.get_workspace_hourly($1, 30)", [ADMIN_ID]);
check("workspace hourly series returns 24 buckets", wsHourly.length === 24);
const wsBreakdowns = await all("select kind, label, clicks from public.get_workspace_breakdowns($1, 30)", [ADMIN_ID]);
check(
  "workspace breakdowns include device, country and referrer",
  ["device", "country", "referrer"].every((kind) => wsBreakdowns.some((row) => row.kind === kind)),
);
const superBreakdowns = await all("select kind from public.get_super_breakdowns(30)");
check(
  "super breakdowns include all three kinds",
  ["device", "country", "referrer"].every((kind) => superBreakdowns.some((row) => row.kind === kind)),
);
const summaries = await all("select * from public.get_workspace_summaries(30)");
const primarySummary = summaries.find((row) => row.admin_id === null);
const adminSummary = summaries.find((row) => row.admin_id === ADMIN_ID);
check(
  "workspace summaries report primary and admin totals separately",
  summaries.length === 2 &&
    Number(primarySummary.total_clicks) === 6 &&
    Number(primarySummary.range_clicks) === 6 &&
    Number(adminSummary.total_clicks) === 3 &&
    Number(adminSummary.range_clicks) === 3,
);

const dates = await one(`
  select
    ((now() at time zone 'utc')::date - 1)::text as yesterday,
    (now() at time zone 'utc')::date::text as today
`);
await db.query(
  "update public.admins set paid_until = $1, monthly_fee_cents = 4999, currency = 'INR' where id = $2",
  [dates.yesterday, ADMIN_ID],
);
const overdueClick = await one(
  "select * from public.record_admin_click($1, 'admin-payment-due', null, null, 'Test', 30, 60)",
  [ADMIN_ID],
);
check(
  "overdue admins stop counting clicks",
  overdueClick.counted === false && overdueClick.click_total === null,
  JSON.stringify(overdueClick),
);
const stillThree = await one("select total_clicks::int as clicks from public.admin_workspaces where admin_id = $1", [ADMIN_ID]);
check("overdue clicks leave workspace totals untouched", stillThree.clicks === 3, `clicks=${stillThree.clicks}`);

await db.query("update public.admins set paid_until = $1 where id = $2", [dates.today, ADMIN_ID]);
const paidToday = await one(
  "select * from public.record_admin_click($1, 'admin-paid-today', null, null, 'Test', 30, 60)",
  [ADMIN_ID],
);
check(
  "paid-until today still counts clicks",
  paidToday.counted === true && Number(paidToday.click_total) === 4,
  JSON.stringify(paidToday),
);
await db.query(
  "update public.admins set paid_until = null, monthly_fee_cents = 0, currency = 'USD' where id = $1",
  [ADMIN_ID],
);

await db.query("delete from public.admins where id = $1", [ADMIN_ID]);
const cascade = await one(`
  select
    (select count(*)::int from public.admin_workspaces) as workspaces,
    (select count(*)::int from public.click_events where admin_id is not null) as admin_events
`);
check("deleting an admin cascades its workspace and click events", cascade.workspaces === 0 && cascade.admin_events === 0);
const primaryIntact = await one("select total_clicks::int as clicks from public.stats where id = 1");
check("deleting an admin leaves primary data intact", primaryIntact.clicks === 6);

// ---------------------------------------------------------------------------
// Joins + settings updates (what the Edge Functions do through PostgREST)
// ---------------------------------------------------------------------------

await db.query(
  "update public.stats set total_joins = $1, joins_updated_at = now(), updated_at = now() where id = 1",
  [412],
);
const joined = await one("select total_joins from public.stats where id = 1");
check("join count accepts a synced integer", joined.total_joins === 412);
const negativeJoins = await expectError("update public.stats set total_joins = -1 where id = 1");
check("join count rejects negative values", negativeJoins !== null);
const badSettingsId = await expectError(
  "insert into public.app_settings (id, telegram_url) values (2, 'https://t.me/other')",
);
check("app_settings stays a singleton", badSettingsId !== null);

// ---------------------------------------------------------------------------
// Realtime publication (when the local Postgres supports publications)
// ---------------------------------------------------------------------------

const publication = await one("select 1 as present from pg_publication where pubname = 'supabase_realtime'");
if (publication) {
  const published = await all(
    "select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'",
  );
  check(
    "stats is published to supabase_realtime",
    published.length === 1 && published[0].tablename === "stats",
    published.map((p) => p.tablename).join(","),
  );
} else {
  console.log("• skipped publication check (PGlite build has no logical publications)");
}

// ---------------------------------------------------------------------------
// Idempotency: applying the migration again must not fail or reset anything
// ---------------------------------------------------------------------------

const before = await one(
  "select total_clicks::int as clicks, total_joins, (select count(*)::int from public.click_events) as events from public.stats where id = 1",
);
for (const file of migrations) {
  await db.exec(readFileSync(new URL(file, migrationsDir), "utf8"));
}
const after = await one(
  "select total_clicks::int as clicks, total_joins, (select count(*)::int from public.click_events) as events from public.stats where id = 1",
);
check(
  "re-applying migrations is safe and preserves data",
  after.clicks === before.clicks && after.total_joins === before.total_joins && after.events === before.events,
  `${JSON.stringify(before)} -> ${JSON.stringify(after)}`,
);
if (publication) {
  const republished = await all(
    "select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'",
  );
  check("stats stays in the realtime publication after re-apply", republished.length === 1);
}

await db.close();

if (!process.exitCode) console.log("\nAll database checks passed.");
