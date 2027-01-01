import assert from "node:assert/strict";
import { test } from "node:test";
import { handleAdmin } from "../supabase/functions/admin/index.ts";
import { handleTelegramWebhook } from "../supabase/functions/telegram-webhook/index.ts";
import { handleTrackClick } from "../supabase/functions/track-click/index.ts";
import { hashPassword } from "../supabase/functions/_shared/auth.ts";

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const ORIGIN = "https://app.example";
const PROJECT = "https://project.supabase.co";

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const empty = (status = 204) => new Response(null, { status });

const BASE_ENV = {
  SUPABASE_URL: PROJECT,
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  ADMIN_PASSWORD: "a-long-test-password",
  ADMIN_SESSION_SECRET: SECRET,
  IP_HASH_SALT: "test-pepper",
  TELEGRAM_BOT_TOKEN: "TEST_BOT_TOKEN",
  TELEGRAM_CHAT_ID: "@my_channel",
  TELEGRAM_WEBHOOK_SECRET: "hook-secret",
  TELEGRAM_INVITE_URL: "https://t.me/from_env",
  ALLOWED_ORIGINS: ORIGIN,
};

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDayStart(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function isoDayOffset(days) {
  const day = utcDayStart();
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

function rangeStart(days) {
  const start = utcDayStart();
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return start;
}

/** A small in-memory stand-in for PostgREST + the Telegram Bot API. */
function createBackend(overrides = {}) {
  const state = {
    settingsUrl: "https://t.me/your_channel",
    settingsUpdatedAt: "2027-01-01T00:00:00.000Z",
    settingsChannelTitle: null,
    settingsChannelDescription: null,
    settingsChannelPhotoUrl: null,
    settingsChannelMetaUrl: null,
    settingsChannelMetaAt: null,
    stats: {
      id: 1,
      total_clicks: 7,
      total_joins: null,
      joins_updated_at: null,
      updated_at: "2027-01-01T00:00:00.000Z",
    },
    events: [
      {
        created_at: new Date().toISOString(),
        country: "IN",
        device: "Android · Chrome",
        referrer: "news.ycombinator.com",
        admin_id: null,
      },
      {
        created_at: new Date(Date.now() - 60_000).toISOString(),
        country: null,
        device: "iPhone · Safari",
        referrer: null,
        admin_id: null,
      },
    ],
    admins: [],
    adminWorkspaces: [],
    attempts: [],
    telegramCalls: [],
    telegramMembers: 4321,
    telegramFails: false,
    channelHtml: null,
    calls: [],
    ...overrides,
  };

  const matchingEvents = (adminFilter) =>
    state.events.filter((event) =>
      adminFilter === "all" ? true : (event.admin_id ?? null) === adminFilter,
    );

  const inRange = (event, days) => new Date(event.created_at) >= rangeStart(days);

  const dailyRows = (adminFilter, days) => {
    const start = rangeStart(days);
    const filtered = matchingEvents(adminFilter).filter((event) => new Date(event.created_at) >= start);
    return Array.from({ length: days }, (_, index) => {
      const day = new Date(start);
      day.setUTCDate(start.getUTCDate() + index);
      const key = day.toISOString().slice(0, 10);
      return {
        day: key,
        clicks: filtered.filter((event) => String(event.created_at).slice(0, 10) === key).length,
      };
    });
  };

  const hourlyRows = (adminFilter, days) => {
    const counts = new Array(24).fill(0);
    for (const event of matchingEvents(adminFilter)) {
      if (!inRange(event, days)) continue;
      counts[new Date(event.created_at).getUTCHours()] += 1;
    }
    return counts.map((clicks, hour) => ({ hour, clicks }));
  };

  const breakdownRows = (adminFilter, days) => {
    const filtered = matchingEvents(adminFilter).filter((event) => inRange(event, days));
    const kinds = [
      ["device", (event) => event.device || "Unknown"],
      ["country", (event) => event.country || "Unknown"],
      ["referrer", (event) => event.referrer || "Direct"],
    ];
    const rows = [];
    for (const [kind, labeler] of kinds) {
      const groups = new Map();
      for (const event of filtered) {
        const label = labeler(event);
        groups.set(label, (groups.get(label) ?? 0) + 1);
      }
      const sorted = [...groups.entries()]
        .map(([label, clicks]) => ({ kind, label, clicks }))
        .sort((a, b) => b.clicks - a.clicks || a.label.localeCompare(b.label))
        .slice(0, 8);
      rows.push(...sorted);
    }
    return rows;
  };

  const summaryRow = (adminId, source) => {
    const filtered = matchingEvents(adminId);
    const today = utcDayStart();
    const todayEnd = new Date(today.getTime() + DAY_MS);
    const weekStart = new Date(today.getTime() - 6 * DAY_MS);
    const days = Number(source.days ?? 30);
    const start = rangeStart(days);
    return {
      admin_id: adminId,
      total_clicks: source.total_clicks,
      total_joins: source.total_joins,
      joins_updated_at: source.joins_updated_at ?? null,
      updated_at: source.updated_at ?? null,
      today_clicks: filtered.filter((e) => {
        const t = new Date(e.created_at);
        return t >= today && t < todayEnd;
      }).length,
      week_clicks: filtered.filter((e) => {
        const t = new Date(e.created_at);
        return t >= weekStart && t < todayEnd;
      }).length,
      range_clicks: filtered.filter((e) => new Date(e.created_at) >= start).length,
    };
  };

  const fetchImpl = async (input, init = {}) => {
    const urlString = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(urlString);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) : undefined;
    const prefer = headers.get("prefer") ?? "";
    state.calls.push({ url: urlString, method, headers, body });

    if (url.hostname === "api.telegram.org") {
      state.telegramCalls.push({ url: urlString, body });
      if (state.telegramFails) {
        return json({ ok: false, description: "Bad Request: chat not found" }, 400);
      }
      if (url.pathname.endsWith("/getMe")) {
        return json({ ok: true, result: { id: 999, username: state.botUsername ?? "telegram_join_bot" } });
      }
      return json({ ok: true, result: state.telegramMembers });
    }

    if (url.hostname === "t.me") {
      if (state.channelHtml) {
        return new Response(state.channelHtml, { status: 200, headers: { "Content-Type": "text/html" } });
      }
      return json({ message: "unexpected host" }, 500);
    }

    if (url.origin !== PROJECT) return json({ message: "unexpected host" }, 500);

    // Every database call must carry the service-role credentials server-side.
    if (
      headers.get("apikey") !== "service-role-key" ||
      headers.get("authorization") !== "Bearer service-role-key"
    ) {
      return json({ message: "missing service-role auth" }, 401);
    }

    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const fn = url.pathname.slice("/rest/v1/rpc/".length);
      const args = body ?? {};
      const days = Number(args.p_days ?? 14);
      switch (fn) {
        case "record_click": {
          state.stats.total_clicks += 1;
          state.stats.updated_at = new Date().toISOString();
          state.events.unshift({
            created_at: state.stats.updated_at,
            country: args.p_country ?? null,
            device: args.p_device ?? "Unknown",
            referrer: args.p_referrer ?? null,
            admin_id: null,
          });
          return json([{ counted: true, click_total: state.stats.total_clicks }]);
        }
        case "record_admin_click": {
          const admin = state.admins.find((row) => row.id === args.p_admin_id);
          const workspace = state.adminWorkspaces.find((row) => row.admin_id === args.p_admin_id);
          const paymentDue = Boolean(admin?.paid_until && admin.paid_until < isoDayOffset(0));
          if (!admin?.is_active || paymentDue || !workspace) {
            return json([{ counted: false, click_total: null }]);
          }
          workspace.total_clicks = Number(workspace.total_clicks) + 1;
          workspace.updated_at = new Date().toISOString();
          state.events.unshift({
            created_at: workspace.updated_at,
            country: args.p_country ?? null,
            device: args.p_device ?? "Unknown",
            referrer: args.p_referrer ?? null,
            admin_id: admin.id,
          });
          return json([{ counted: true, click_total: workspace.total_clicks }]);
        }
        case "get_daily_clicks":
          return json(dailyRows(null, days));
        case "get_workspace_daily_clicks":
          return json(dailyRows(args.p_admin_id ?? null, days));
        case "get_super_daily_clicks":
          return json(dailyRows("all", days));
        case "get_workspace_hourly":
          return json(hourlyRows(args.p_admin_id ?? null, days));
        case "get_super_hourly":
          return json(hourlyRows("all", days));
        case "get_workspace_breakdowns":
          return json(breakdownRows(args.p_admin_id ?? null, days));
        case "get_super_breakdowns":
          return json(breakdownRows("all", days));
        case "get_workspace_summaries": {
          const rows = [summaryRow(null, { ...state.stats, days })];
          for (const workspace of state.adminWorkspaces) {
            rows.push(summaryRow(workspace.admin_id, { ...workspace, days }));
          }
          return json(rows);
        }
        default:
          return json({ message: `unmocked rpc ${fn}` }, 500);
      }
    }

    const table = url.pathname.replace("/rest/v1/", "");
    const params = url.searchParams;

    switch (table) {
      case "app_settings": {
        if (method === "GET") {
          return json([{
            id: 1,
            telegram_url: state.settingsUrl,
            updated_at: state.settingsUpdatedAt,
            channel_title: state.settingsChannelTitle,
            channel_description: state.settingsChannelDescription,
            channel_photo_url: state.settingsChannelPhotoUrl,
            channel_meta_url: state.settingsChannelMetaUrl,
            channel_meta_at: state.settingsChannelMetaAt,
          }]);
        }
        if (method === "PATCH") {
          if (body.telegram_url !== undefined) state.settingsUrl = body.telegram_url;
          if (body.updated_at !== undefined) state.settingsUpdatedAt = body.updated_at;
          if (body.channel_title !== undefined) state.settingsChannelTitle = body.channel_title;
          if (body.channel_description !== undefined) state.settingsChannelDescription = body.channel_description;
          if (body.channel_photo_url !== undefined) state.settingsChannelPhotoUrl = body.channel_photo_url;
          if (body.channel_meta_url !== undefined) state.settingsChannelMetaUrl = body.channel_meta_url;
          if (body.channel_meta_at !== undefined) state.settingsChannelMetaAt = body.channel_meta_at;
          return json([{ id: 1, telegram_url: state.settingsUrl, updated_at: state.settingsUpdatedAt }]);
        }
        if (method === "POST") {
          state.settingsUrl = body.telegram_url;
          state.settingsUpdatedAt = body.updated_at;
          return empty(201);
        }
        break;
      }
      case "stats": {
        if (method === "GET") return json([{ ...state.stats }]);
        if (method === "PATCH") {
          Object.assign(state.stats, body);
          return json([{ ...state.stats }]);
        }
        break;
      }
      case "click_events": {
        if (method === "GET") {
          const limit = Number(params.get("limit") ?? 8);
          const adminParam = params.get("admin_id");
          let rows = state.events;
          if (adminParam === "is.null") rows = rows.filter((event) => (event.admin_id ?? null) === null);
          else if (adminParam?.startsWith("eq.")) {
            const wanted = adminParam.slice(3);
            rows = rows.filter((event) => event.admin_id === wanted);
          }
          return json(
            [...rows]
              .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
              .slice(0, limit),
          );
        }
        break;
      }
      case "admin_login_attempts": {
        if (method === "GET") {
          const gte = (params.get("attempted_at") ?? "").replace(/^gte\./, "");
          const limit = Number(params.get("limit") ?? 8);
          const rows = state.attempts
            .filter((attempt) => !attempt.success && (!gte || attempt.attempted_at >= gte))
            .slice(0, limit)
            .map((_, index) => ({ id: index + 1 }));
          return json(rows);
        }
        if (method === "POST") {
          state.attempts.push({
            username: body.username ?? null,
            success: Boolean(body.success),
            attempted_at: new Date().toISOString(),
          });
          return empty(201);
        }
        if (method === "DELETE") {
          const lt = (params.get("attempted_at") ?? "").replace(/^lt\./, "");
          state.attempts = state.attempts.filter((attempt) => !(lt && attempt.attempted_at < lt));
          return empty(204);
        }
        break;
      }
      case "admins": {
        if (method === "GET") {
          let rows = [...state.admins];
          const idFilter = params.get("id");
          const usernameFilter = params.get("username");
          const activeFilter = params.get("is_active");
          if (idFilter?.startsWith("eq.")) rows = rows.filter((row) => row.id === idFilter.slice(3));
          if (usernameFilter?.startsWith("eq.")) {
            const wanted = usernameFilter.slice(3);
            rows = rows.filter((row) => row.username === wanted);
          }
          if (activeFilter === "eq.true") rows = rows.filter((row) => row.is_active);
          if (activeFilter === "eq.false") rows = rows.filter((row) => !row.is_active);
          return json(rows);
        }
        if (method === "POST") {
          if (state.admins.some((row) => row.username === body.username)) {
            return json({ message: "duplicate key value violates unique constraint" }, 409);
          }
          const now = new Date().toISOString();
          const row = {
            id: crypto.randomUUID(),
            username: body.username,
            display_name: body.display_name,
            password_hash: body.password_hash,
            telegram_chat_id: body.telegram_chat_id ?? null,
            is_active: body.is_active ?? true,
            session_version: body.session_version ?? 1,
            paid_until: body.paid_until ?? null,
            monthly_fee_cents: body.monthly_fee_cents ?? 0,
            currency: body.currency ?? "USD",
            created_at: body.created_at ?? now,
            updated_at: body.updated_at ?? now,
            last_login_at: null,
          };
          state.admins.push(row);
          if (prefer.includes("representation")) return json([{ ...row }], 201);
          return empty(201);
        }
        if (method === "PATCH") {
          const idFilter = params.get("id") ?? "";
          const id = idFilter.replace(/^eq\./, "");
          const row = state.admins.find((item) => item.id === id);
          if (!row) return json([]);
          Object.assign(row, body);
          return json([{ ...row }]);
        }
        if (method === "DELETE") {
          const id = (params.get("id") ?? "").replace(/^eq\./, "");
          state.admins = state.admins.filter((row) => row.id !== id);
          state.adminWorkspaces = state.adminWorkspaces.filter((row) => row.admin_id !== id);
          state.events = state.events.filter((event) => event.admin_id !== id);
          return empty(204);
        }
        break;
      }
      case "admin_workspaces": {
        if (method === "GET") {
          let rows = [...state.adminWorkspaces];
          const idFilter = params.get("admin_id");
          if (idFilter?.startsWith("eq.")) rows = rows.filter((row) => row.admin_id === idFilter.slice(3));
          return json(rows);
        }
        if (method === "POST") {
          const row = {
            admin_id: body.admin_id,
            telegram_url: body.telegram_url ?? "https://t.me/your_channel",
            channel_title: body.channel_title ?? null,
            channel_description: body.channel_description ?? null,
            channel_photo_url: body.channel_photo_url ?? null,
            channel_meta_url: body.channel_meta_url ?? null,
            channel_meta_at: body.channel_meta_at ?? null,
            total_clicks: body.total_clicks ?? 0,
            total_joins: body.total_joins ?? null,
            joins_updated_at: body.joins_updated_at ?? null,
            updated_at: body.updated_at ?? new Date().toISOString(),
          };
          state.adminWorkspaces.push(row);
          return prefer.includes("representation") ? json([{ ...row }], 201) : empty(201);
        }
        if (method === "PATCH") {
          const id = (params.get("admin_id") ?? "").replace(/^eq\./, "");
          const row = state.adminWorkspaces.find((item) => item.admin_id === id);
          if (!row) return json([]);
          Object.assign(row, body);
          return json([{ ...row }]);
        }
        break;
      }
      default:
        break;
    }
    return json({ message: `unmocked ${method} ${url.pathname}` }, 500);
  };

  return { state, fetchImpl };
}

function adminRequest(body, { token, origin = ORIGIN, ip = "203.0.113.5" } = {}) {
  const headers = {
    "Content-Type": "application/json",
    Origin: origin,
    "x-forwarded-for": ip,
  };
  if (token) headers["x-admin-token"] = token;
  return new Request(`${PROJECT}/functions/v1/admin`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function login(fetchImpl, env = BASE_ENV) {
  const response = await handleAdmin(adminRequest({ action: "login", password: BASE_ENV.ADMIN_PASSWORD }), env, fetchImpl);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(typeof body.token, "string");
  assert.equal(body.expires_in, 8 * 60 * 60);
  assert.equal(body.user.role, "super_admin");
  return body.token;
}

async function loginAs(fetchImpl, username, password, env = BASE_ENV) {
  const response = await handleAdmin(
    adminRequest({ action: "login", username, password }, { ip: `198.51.100.${Math.floor(Math.random() * 200) + 1}` }),
    env,
    fetchImpl,
  );
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.user.role, "admin");
  return body.token;
}

async function seedAdmin(state, overrides = {}) {
  const id = overrides.id ?? crypto.randomUUID();
  const now = overrides.created_at ?? new Date().toISOString();
  const admin = {
    id,
    username: overrides.username ?? "alice",
    display_name: overrides.display_name ?? "Alice",
    password_hash: overrides.password_hash ?? (await hashPassword(overrides.password ?? "alice-password-123")),
    telegram_chat_id: overrides.telegram_chat_id ?? null,
    is_active: overrides.is_active ?? true,
    session_version: overrides.session_version ?? 1,
    paid_until: overrides.paid_until ?? null,
    monthly_fee_cents: overrides.monthly_fee_cents ?? 0,
    currency: overrides.currency ?? "USD",
    created_at: now,
    updated_at: now,
    last_login_at: null,
  };
  state.admins.push(admin);
  state.adminWorkspaces.push({
    admin_id: id,
    telegram_url: overrides.telegram_url ?? "https://t.me/alice_channel",
    channel_title: null,
    channel_description: null,
    channel_photo_url: null,
    channel_meta_url: null,
    channel_meta_at: null,
    total_clicks: overrides.total_clicks ?? 0,
    total_joins: overrides.total_joins ?? null,
    joins_updated_at: null,
    updated_at: now,
  });
  return admin;
}

// ---------------------------------------------------------------------------
// Admin: authentication
// ---------------------------------------------------------------------------

test("admin login validates the password, audits attempts and issues a session", async () => {
  const { state, fetchImpl } = createBackend();

  const missing = await handleAdmin(adminRequest({ action: "login", password: "" }), BASE_ENV, fetchImpl);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).error, "invalid_request");

  const wrong = await handleAdmin(
    adminRequest({ action: "login", password: "not-the-password" }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(wrong.status, 401);
  assert.equal((await wrong.json()).error, "invalid_password");
  assert.equal(state.attempts.at(-1).success, false);

  const ok = await handleAdmin(
    adminRequest({ action: "login", password: BASE_ENV.ADMIN_PASSWORD }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.equal(ok.headers.get("Cache-Control"), "no-store");
  const body = await ok.json();
  assert.equal(body.expires_in, 28_800);
  assert.ok(body.expires_at > Math.floor(Date.now() / 1000));
  assert.equal(body.user.role, "super_admin");
  assert.equal(state.attempts.at(-1).success, true);

  // Login must not need (or accept) a session token, and must never leak secrets.
  assert.ok(!JSON.stringify(body).includes(BASE_ENV.ADMIN_PASSWORD));
  assert.ok(!JSON.stringify(body).includes(SECRET));
});

test("admin login throttles after eight failures and reports missing configuration", async () => {
  const recent = new Date().toISOString();
  const { state, fetchImpl } = createBackend({
    attempts: Array.from({ length: 8 }, () => ({ success: false, attempted_at: recent })),
  });

  const blocked = await handleAdmin(
    adminRequest({ action: "login", password: BASE_ENV.ADMIN_PASSWORD }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("Retry-After"), "900");
  const body = await blocked.json();
  assert.equal(body.error, "too_many_attempts");
  assert.equal(body.retry_after_seconds, 900);
  assert.equal(state.attempts.length, 8);

  const unconfigured = await handleAdmin(
    adminRequest({ action: "login", password: "anything" }),
    { ...BASE_ENV, ADMIN_SESSION_SECRET: "too-short" },
    fetchImpl,
  );
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json()).error, "not_configured");
});

test("admin accounts sign in with username and password and stay scoped to their workspace", async () => {
  const { state, fetchImpl } = createBackend();
  const admin = await seedAdmin(state, { username: "alice", password: "alice-password-123" });

  // Wrong password and unknown usernames both fail with the same public error.
  const wrong = await handleAdmin(
    adminRequest({ action: "login", username: "alice", password: "wrong-password-123" }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(wrong.status, 401);
  assert.equal((await wrong.json()).error, "invalid_password");

  const token = await loginAs(fetchImpl, "alice", "alice-password-123");
  assert.ok(state.admins[0].last_login_at);

  const overviewResponse = await handleAdmin(
    adminRequest({ action: "overview" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(overviewResponse.status, 200);
  const { overview } = await overviewResponse.json();
  assert.equal(overview.role, "admin");
  assert.equal(overview.user.admin_id, admin.id);
  assert.equal(overview.workspace.kind, "admin");
  assert.equal(overview.workspace.username, "alice");
  assert.equal(overview.telegram.url, "https://t.me/alice_channel");
  assert.equal(overview.bot.webhook_configured, true);
  assert.equal(overview.bot.username, "telegram_join_bot");

  // Updating the link writes the admin workspace, never the primary settings.
  const saved = await handleAdmin(
    adminRequest({ action: "update-link", telegram_url: "t.me/alice_new" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.equal(savedBody.overview.telegram.url, "https://t.me/alice_new");
  assert.equal(state.adminWorkspaces[0].telegram_url, "https://t.me/alice_new");
  assert.equal(state.settingsUrl, "https://t.me/your_channel");

  // Join sync stores the count on the admin workspace.
  state.telegramMembers = 777;
  const synced = await handleAdmin(adminRequest({ action: "sync-telegram" }, { token }), BASE_ENV, fetchImpl);
  assert.equal(synced.status, 200);
  assert.equal((await synced.json()).stats.total_joins, 777);
  assert.equal(state.adminWorkspaces[0].total_joins, 777);
  assert.equal(state.stats.total_joins, null);
  assert.deepEqual(state.telegramCalls.at(-1).body, { chat_id: "@alice_new" });

  // Regular admins cannot reach super-admin actions.
  for (const action of ["super-overview", "super-workspace-detail", "create-admin", "update-admin", "reset-admin-password", "delete-admin"]) {
    const denied = await handleAdmin(adminRequest({ action }, { token }), BASE_ENV, fetchImpl);
    assert.equal(denied.status, 403, action);
    assert.equal((await denied.json()).error, "forbidden");
  }

  // Disabling the account revokes its existing session immediately.
  state.admins[0].is_active = false;
  state.admins[0].session_version += 1;
  const revoked = await handleAdmin(adminRequest({ action: "overview" }, { token }), BASE_ENV, fetchImpl);
  assert.equal(revoked.status, 401);
});

test("admin rejects missing, malformed and tampered session tokens", async () => {
  const { fetchImpl } = createBackend();
  for (const headers of [{}, { "x-admin-token": "not-a-token" }, { "x-admin-token": "abc.def" }]) {
    const request = new Request(`${PROJECT}/functions/v1/admin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ action: "overview" }),
    });
    const response = await handleAdmin(request, BASE_ENV, fetchImpl);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, "unauthorized");
  }
});

// ---------------------------------------------------------------------------
// Admin: overview, destination and join sync
// ---------------------------------------------------------------------------

test("admin overview returns stats, chart data, recent activity and Telegram state", async () => {
  const { state, fetchImpl } = createBackend();
  const token = await login(fetchImpl);

  const response = await handleAdmin(adminRequest({ action: "overview" }, { token }), BASE_ENV, fetchImpl);
  assert.equal(response.status, 200);
  const { overview } = await response.json();

  assert.equal(overview.stats.total_clicks, 7);
  assert.equal(overview.stats.total_joins, null);
  assert.equal(overview.stats.joins_updated_at, null);
  // Seeded placeholder is overridden by the environment URL.
  assert.equal(overview.telegram.url, "https://t.me/from_env");
  assert.equal(overview.telegram.source, "environment");
  assert.equal(overview.telegram.is_placeholder, false);
  assert.deepEqual(overview.bot, {
    connected: true,
    token_configured: true,
    chat_id_configured: true,
    webhook_configured: true,
    username: "telegram_join_bot",
  });
  assert.equal(overview.daily.length, 14);
  assert.equal(overview.daily.at(-1).clicks, 2);
  assert.equal(overview.hourly.length, 24);
  assert.equal(overview.breakdowns.device.length, 2);
  assert.equal(overview.recent.length, 2);
  assert.equal(overview.recent[0].device, "Android · Chrome");
  assert.equal(overview.recent[0].referrer, "news.ycombinator.com");
  assert.equal(overview.recent[0].country, "IN");
  assert.equal(overview.poll_after_seconds, 20);
  assert.ok(!("token" in overview));
});

test("admin update-link rejects non-Telegram URLs and persists normalized destinations", async () => {
  const { state, fetchImpl } = createBackend();
  const token = await login(fetchImpl);

  const invalid = await handleAdmin(
    adminRequest({ action: "update-link", telegram_url: "https://evil.example/t.me/name" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).error, "invalid_url");
  assert.equal(state.settingsUrl, "https://t.me/your_channel");

  const saved = await handleAdmin(
    adminRequest({ action: "update-link", telegram_url: " t.me/My_Channel/ " }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(saved.status, 200);
  const body = await saved.json();
  assert.equal(body.overview.telegram.url, "https://t.me/My_Channel");
  assert.equal(body.overview.telegram.source, "dashboard");
  assert.equal(body.overview.telegram.is_placeholder, false);
  assert.equal(state.settingsUrl, "https://t.me/My_Channel");

  // Saving the placeholder again falls back to a real environment URL.
  const placeholder = await handleAdmin(
    adminRequest({ action: "update-link", telegram_url: "https://t.me/your_channel" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(placeholder.status, 200);
  const reset = await placeholder.json();
  assert.equal(reset.overview.telegram.url, "https://t.me/from_env");
  assert.equal(reset.overview.telegram.source, "environment");
});

test("admin sync-telegram calls the Bot API, stores joins and surfaces errors safely", async () => {
  const { state, fetchImpl } = createBackend();
  const token = await login(fetchImpl);

  const response = await handleAdmin(adminRequest({ action: "sync-telegram" }, { token }), BASE_ENV, fetchImpl);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.stats.total_joins, 4321);
  assert.ok(body.stats.joins_updated_at);
  assert.equal(state.stats.total_joins, 4321);
  assert.equal(state.telegramCalls.length, 1);
  assert.match(state.telegramCalls[0].url, /\/botTEST_BOT_TOKEN\/getChatMemberCount$/);
  assert.deepEqual(state.telegramCalls[0].body, { chat_id: "@my_channel" });

  // Telegram API failure → 502 with safe copy; no token or raw upstream message leaks.
  state.telegramFails = true;
  const failed = await handleAdmin(adminRequest({ action: "sync-telegram" }, { token }), BASE_ENV, fetchImpl);
  assert.equal(failed.status, 502);
  const failure = await failed.json();
  assert.equal(failure.error, "telegram_api_error");
  assert.ok(!JSON.stringify(failure).includes("TEST_BOT_TOKEN"));
  assert.ok(!JSON.stringify(failure).includes("chat not found"));
  assert.equal(state.stats.total_joins, 4321);

  // Missing bot token → 409, no outbound Telegram call.
  const previousCalls = state.telegramCalls.length;
  const notConfigured = await handleAdmin(
    adminRequest({ action: "sync-telegram" }, { token }),
    { ...BASE_ENV, TELEGRAM_BOT_TOKEN: "" },
    fetchImpl,
  );
  assert.equal(notConfigured.status, 409);
  assert.equal((await notConfigured.json()).error, "telegram_not_configured");
  assert.equal(state.telegramCalls.length, previousCalls);
});

test("admin rejects unknown actions and non-POST methods after authentication", async () => {
  const { fetchImpl } = createBackend();
  const token = await login(fetchImpl);

  const unknown = await handleAdmin(adminRequest({ action: "drop-tables" }, { token }), BASE_ENV, fetchImpl);
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).error, "unknown_action");

  const get = await handleAdmin(
    new Request(`${PROJECT}/functions/v1/admin`, { method: "GET", headers: { "x-admin-token": token } }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(get.status, 405);

  const preflight = await handleAdmin(new Request(`${PROJECT}/functions/v1/admin`, { method: "OPTIONS" }), BASE_ENV, fetchImpl);
  assert.equal(preflight.status, 204);

  const invalidJson = await handleAdmin(
    new Request(`${PROJECT}/functions/v1/admin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-token": token },
      body: "[1,2]",
    }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(invalidJson.status, 400);
});

// ---------------------------------------------------------------------------
// Super admin: admin management and cross-workspace analytics
// ---------------------------------------------------------------------------

test("super admin creates, updates, resets and deletes admin accounts with hashed passwords", async () => {
  const { state, fetchImpl } = createBackend();
  const token = await login(fetchImpl);

  const invalid = await handleAdmin(
    adminRequest({ action: "create-admin", username: "A", display_name: "", password: "short", telegram_url: "https://example.com" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).error, "invalid_username");

  const reserved = await handleAdmin(
    adminRequest({ action: "create-admin", username: "admin", display_name: "Admin", password: "long-enough-password", telegram_url: "https://t.me/channel" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(reserved.status, 409);
  assert.equal((await reserved.json()).error, "username_taken");

  const createdResponse = await handleAdmin(
    adminRequest({
      action: "create-admin",
      username: "bob_ops",
      display_name: "Bob Ops",
      password: "bob-password-123",
      telegram_url: "t.me/bob_channel",
      telegram_chat_id: "@bob_channel",
    }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(createdResponse.status, 201);
  const createdBody = await createdResponse.json();
  assert.equal(createdBody.admin.username, "bob_ops");
  assert.equal(createdBody.admin.telegram_chat_id, null);
  assert.ok(!JSON.stringify(createdBody).includes("bob-password-123"));
  assert.ok(!JSON.stringify(createdBody).includes("password_hash"));
  assert.equal(state.admins.length, 1);
  assert.notEqual(state.admins[0].password_hash, "bob-password-123");
  assert.match(state.admins[0].password_hash, /^pbkdf2\$sha256\$/);
  assert.equal(state.adminWorkspaces.length, 1);
  assert.equal(state.adminWorkspaces[0].telegram_url, "https://t.me/bob_channel");
  const adminId = createdBody.admin.id;

  const duplicate = await handleAdmin(
    adminRequest({ action: "create-admin", username: "bob_ops", display_name: "Bob", password: "bob-password-123", telegram_url: "https://t.me/bob_channel" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error, "username_taken");

  // The new admin can sign in right away and owns their private chat ID.
  const adminToken = await loginAs(fetchImpl, "bob_ops", "bob-password-123");
  const chatIdSaved = await handleAdmin(
    adminRequest({
      action: "update-link",
      telegram_url: "https://t.me/bob_private",
      telegram_chat_id: "-1001234567890",
    }, { token: adminToken }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(chatIdSaved.status, 200);
  assert.equal(state.admins[0].telegram_chat_id, "-1001234567890");

  // Super admin updates profile and link but cannot set the private chat ID.
  const updated = await handleAdmin(
    adminRequest({
      action: "update-admin",
      admin_id: adminId,
      display_name: "Bob Updated",
      telegram_chat_id: "-1001234567890",
      telegram_url: "https://t.me/bob_updated",
      is_active: false,
    }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(updated.status, 200);
  assert.equal(state.admins[0].display_name, "Bob Updated");
  assert.equal(state.admins[0].telegram_chat_id, "-1001234567890");
  assert.equal(state.admins[0].is_active, false);
  assert.equal(state.admins[0].session_version, 2);
  assert.equal(state.adminWorkspaces[0].telegram_url, "https://t.me/bob_updated");

  // Pausing bumped the session version, so the old admin session is rejected.
  const paused = await handleAdmin(adminRequest({ action: "overview" }, { token: adminToken }), BASE_ENV, fetchImpl);
  assert.equal(paused.status, 401);

  // Re-enable, then reset the password: old password stops working, new one works.
  await handleAdmin(adminRequest({ action: "update-admin", admin_id: adminId, is_active: true }, { token }), BASE_ENV, fetchImpl);
  const badReset = await handleAdmin(
    adminRequest({ action: "reset-admin-password", admin_id: adminId, password: "short" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(badReset.status, 422);
  const reset = await handleAdmin(
    adminRequest({ action: "reset-admin-password", admin_id: adminId, password: "bob-new-password-456" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(reset.status, 200);
  assert.equal(state.admins[0].session_version, 3);
  const oldPassword = await handleAdmin(
    adminRequest({ action: "login", username: "bob_ops", password: "bob-password-123" }, { ip: "198.51.100.77" }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(oldPassword.status, 401);
  await loginAs(fetchImpl, "bob_ops", "bob-new-password-456");

  // Deleting requires the username typed exactly, then cascades the workspace.
  const mismatch = await handleAdmin(
    adminRequest({ action: "delete-admin", admin_id: adminId, confirm_username: "wrong" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(mismatch.status, 400);
  assert.equal((await mismatch.json()).error, "confirm_mismatch");
  assert.equal(state.admins.length, 1);

  const deleted = await handleAdmin(
    adminRequest({ action: "delete-admin", admin_id: adminId, confirm_username: "bob_ops" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(deleted.status, 200);
  assert.equal(state.admins.length, 0);
  assert.equal(state.adminWorkspaces.length, 0);
});

test("payment schedule pauses public clicks while the dashboard session keeps working", async () => {
  const { state, fetchImpl } = createBackend({
    settingsUrl: "https://t.me/primary_channel",
    admins: [],
    adminWorkspaces: [],
    events: [],
  });
  const token = await login(fetchImpl);

  // Validation rejects impossible dates, fractional cents, negative fees and bad currency codes.
  for (const [field, value, code] of [
    ["paid_until", "2027-02-30", "invalid_paid_until"],
    ["monthly_fee_cents", -1, "invalid_monthly_fee"],
    ["monthly_fee_cents", 12.5, "invalid_monthly_fee"],
    ["currency", "US", "invalid_currency"],
  ]) {
    const invalid = await handleAdmin(
      adminRequest({
        action: "create-admin",
        username: "pay_ops",
        display_name: "Pay Ops",
        password: "pay-ops-password-123",
        telegram_url: "https://t.me/pay_ops_channel",
        [field]: value,
      }, { token }),
      BASE_ENV,
      fetchImpl,
    );
    assert.equal(invalid.status, 422, field);
    assert.equal((await invalid.json()).error, code);
  }

  // Creating an admin with an already-expired date pauses the public link right away.
  const createdResponse = await handleAdmin(
    adminRequest({
      action: "create-admin",
      username: "pay_ops",
      display_name: "Pay Ops",
      password: "pay-ops-password-123",
      telegram_url: "https://t.me/pay_ops_channel",
      paid_until: isoDayOffset(-1),
      monthly_fee_cents: 4999,
      currency: "inr",
    }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(createdResponse.status, 201);
  const { admin } = await createdResponse.json();
  assert.equal(admin.paid_until, isoDayOffset(-1));
  assert.equal(admin.monthly_fee_cents, 4999);
  assert.equal(admin.currency, "INR");
  assert.equal(admin.is_payment_due, true);
  assert.equal(admin.is_public_active, false);
  const adminId = admin.id;

  // The admin can still sign in to see their analytics while payment is due.
  const adminToken = await loginAs(fetchImpl, "pay_ops", "pay-ops-password-123");
  const dueOverviewResponse = await handleAdmin(
    adminRequest({ action: "overview", days: 14 }, { token: adminToken }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(dueOverviewResponse.status, 200);
  const dueOverview = (await dueOverviewResponse.json()).overview;
  assert.equal(dueOverview.workspace.paid_until, isoDayOffset(-1));
  assert.equal(dueOverview.workspace.is_payment_due, true);

  // Invalid payment updates are rejected without touching the saved values.
  const invalidUpdate = await handleAdmin(
    adminRequest({ action: "update-admin", admin_id: adminId, paid_until: "2027-02-30" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(invalidUpdate.status, 422);
  assert.equal((await invalidUpdate.json()).error, "invalid_paid_until");

  const overviewResponse = await handleAdmin(
    adminRequest({ action: "super-overview", days: 30 }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  const { overview } = await overviewResponse.json();
  const summary = overview.workspaces.find((workspace) => workspace.id === adminId);
  assert.equal(summary.is_payment_due, true);
  assert.equal(summary.is_public_active, false);
  assert.equal(summary.monthly_fee_cents, 4999);
  assert.equal(summary.currency, "INR");
  assert.equal(overview.totals.payment_due_workspaces, 1);
  assert.equal(overview.totals.active_workspaces, 1, "only the primary page is publicly active");

  // Overdue public link falls back to the generic destination and does not count.
  const overdue = await handleTrackClick(
    clickRequest({}, JSON.stringify({ admin: "pay_ops" })),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(overdue.status, 200);
  assert.deepEqual(await overdue.json(), { url: "https://t.me/from_env", tracked: false, clicks: null, title: null, description: null, photoUrl: null });
  assert.equal(state.adminWorkspaces[0].total_clicks, 0);

  // Renewing through today reactivates the public link and counts the recorded fee.
  const renewed = await handleAdmin(
    adminRequest({
      action: "update-admin",
      admin_id: adminId,
      paid_until: isoDayOffset(0),
      monthly_fee_cents: 5000,
      currency: "usd",
    }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(renewed.status, 200);
  const renewedBody = await renewed.json();
  assert.equal(renewedBody.admin.paid_until, isoDayOffset(0));
  assert.equal(renewedBody.admin.monthly_fee_cents, 5000);
  assert.equal(renewedBody.admin.currency, "USD");
  assert.equal(renewedBody.admin.is_payment_due, false);
  assert.equal(renewedBody.admin.is_public_active, true);

  const activeClick = await handleTrackClick(
    clickRequest({}, JSON.stringify({ admin: "pay_ops" })),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(activeClick.status, 200);
  assert.deepEqual(await activeClick.json(), {
    url: "https://t.me/pay_ops_channel",
    tracked: true,
    clicks: 1,
    title: null,
    description: null,
    photoUrl: null,
  });
  assert.equal(state.adminWorkspaces[0].total_clicks, 1);

  const afterRenewal = await handleAdmin(
    adminRequest({ action: "super-overview", days: 30 }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  const afterBody = await afterRenewal.json();
  assert.equal(afterBody.overview.totals.payment_due_workspaces, 0);
  assert.equal(afterBody.overview.totals.active_workspaces, 2);

  // Manual pause and resume still work independently of an overdue date.
  const expiredAgain = await handleAdmin(
    adminRequest({ action: "update-admin", admin_id: adminId, paid_until: isoDayOffset(-1) }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(expiredAgain.status, 200);
  assert.equal((await expiredAgain.json()).admin.is_public_active, false);
  const paused = await handleAdmin(
    adminRequest({ action: "update-admin", admin_id: adminId, is_active: false }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(paused.status, 200);
  const pausedBody = (await paused.json()).admin;
  assert.equal(pausedBody.is_active, false);
  assert.equal(pausedBody.is_public_active, false);
  const resumed = await handleAdmin(
    adminRequest({ action: "update-admin", admin_id: adminId, is_active: true }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(resumed.status, 200);
  const resumedBody = (await resumed.json()).admin;
  assert.equal(resumedBody.is_active, true);
  assert.equal(resumedBody.is_payment_due, true);
  assert.equal(resumedBody.is_public_active, false, "resuming cannot bypass an overdue payment date");
  const pausedClick = await handleTrackClick(
    clickRequest({}, JSON.stringify({ admin: "pay_ops" })),
    BASE_ENV,
    fetchImpl,
  );
  assert.deepEqual(await pausedClick.json(), { url: "https://t.me/from_env", tracked: false, clicks: null, title: null, description: null, photoUrl: null });
  assert.equal(state.adminWorkspaces[0].total_clicks, 1);

  // Clearing the payment date removes automatic expiry without affecting manual pause.
  const cleared = await handleAdmin(
    adminRequest({ action: "update-admin", admin_id: adminId, paid_until: null, monthly_fee_cents: 0 }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(cleared.status, 200);
  const clearedBody = (await cleared.json()).admin;
  assert.equal(clearedBody.paid_until, null);
  assert.equal(clearedBody.is_payment_due, false);
  assert.equal(clearedBody.is_public_active, true);
  const clearedClick = await handleTrackClick(
    clickRequest({}, JSON.stringify({ admin: "pay_ops" })),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(clearedClick.status, 200);
  assert.deepEqual(await clearedClick.json(), {
    url: "https://t.me/pay_ops_channel",
    tracked: true,
    clicks: 2,
    title: null,
    description: null,
    photoUrl: null,
  });
});

test("super overview aggregates every workspace and workspace detail drills into one admin", async () => {
  const { state, fetchImpl } = createBackend();
  const alice = await seedAdmin(state, { username: "alice", display_name: "Alice", total_clicks: 5, total_joins: 100 });
  state.events.push({
    created_at: new Date().toISOString(),
    country: "US",
    device: "Desktop · Firefox",
    referrer: "example.org",
    admin_id: alice.id,
  });
  const token = await login(fetchImpl);

  const overviewResponse = await handleAdmin(
    adminRequest({ action: "super-overview", days: 30 }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(overviewResponse.status, 200);
  const { overview } = await overviewResponse.json();
  assert.equal(overview.range_days, 30);
  assert.equal(overview.totals.workspaces, 2);
  assert.equal(overview.totals.active_workspaces, 2);
  assert.equal(overview.totals.clicks, 12);
  assert.equal(overview.totals.joins, 100);
  assert.equal(overview.totals.joins_synced_count, 1);
  assert.equal(overview.totals.today_clicks, 3);
  assert.equal(overview.daily.length, 30);
  assert.equal(overview.daily.at(-1).clicks, 3);
  assert.equal(overview.hourly.length, 24);
  assert.equal(overview.workspaces.length, 2);
  const primary = overview.workspaces.find((workspace) => workspace.kind === "primary");
  const adminWorkspace = overview.workspaces.find((workspace) => workspace.username === "alice");
  assert.equal(primary.stats.total_clicks, 7);
  assert.equal(adminWorkspace.stats.total_clicks, 5);
  assert.equal(adminWorkspace.stats.total_joins, 100);
  assert.equal(adminWorkspace.share_pct, 33.3);
  assert.equal(primary.share_pct, 66.7);
  assert.equal(overview.recent[0].workspace_name, "Alice");
  assert.equal(overview.recent[0].workspace_username, "alice");

  const detailResponse = await handleAdmin(
    adminRequest({ action: "super-workspace-detail", workspace_id: alice.id, days: 30 }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(detailResponse.status, 200);
  const { detail } = await detailResponse.json();
  assert.equal(detail.workspace.id, alice.id);
  assert.equal(detail.workspace.kind, "admin");
  assert.equal(detail.workspace.username, "alice");
  assert.equal(detail.stats.total_clicks, 5);
  assert.equal(detail.totals.range_clicks, 1);
  assert.equal(detail.totals.today_clicks, 1);
  assert.equal(detail.totals.peak_clicks, 1);
  assert.equal(detail.recent.length, 1);
  assert.equal(detail.breakdowns.device[0].label, "Desktop · Firefox");
  assert.equal(detail.hourly.length, 24);

  const primaryDetail = await handleAdmin(
    adminRequest({ action: "super-workspace-detail", workspace_id: "primary", days: 14 }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(primaryDetail.status, 200);
  assert.equal((await primaryDetail.json()).detail.workspace.kind, "primary");

  const missing = await handleAdmin(
    adminRequest({ action: "super-workspace-detail", workspace_id: crypto.randomUUID() }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(missing.status, 404);
  const badId = await handleAdmin(
    adminRequest({ action: "super-workspace-detail", workspace_id: "not-a-uuid" }, { token }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(badId.status, 400);
});

// ---------------------------------------------------------------------------
// Landing: track-click
// ---------------------------------------------------------------------------

function clickRequest(headers = {}, body = "{}") {
  return new Request(`${PROJECT}/functions/v1/track-click`, {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      "Content-Type": "application/json",
      "User-Agent":
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36",
      Referer: "https://www.news.ycombinator.com/item?id=1",
      "cf-connecting-ip": "203.0.113.9",
      "cf-ipcountry": "in",
      ...headers,
    },
    body,
  });
}

test("track-click counts a click, hashes the IP and returns the saved destination", async () => {
  const { state, fetchImpl } = createBackend({ settingsUrl: "https://t.me/My_Channel" });

  const response = await handleTrackClick(clickRequest(), BASE_ENV, fetchImpl);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const body = await response.json();
  assert.deepEqual(body, { url: "https://t.me/My_Channel", tracked: true, clicks: 8, title: null, description: null, photoUrl: null });
  assert.equal(state.stats.total_clicks, 8);

  const call = state.calls.find((entry) => entry.url.includes("/rpc/record_click"));
  assert.ok(call, "record_click RPC was called");
  assert.match(call.body.p_ip_hash, /^[0-9a-f]{64}$/);
  assert.ok(!call.body.p_ip_hash.includes("203.0.113.9"), "raw IP must not be stored");
  assert.equal(call.body.p_country, "IN");
  assert.equal(call.body.p_device, "Android · Chrome");
  assert.equal(call.body.p_referrer, "news.ycombinator.com");
  assert.equal(call.body.p_limit, 30);
  assert.equal(call.body.p_window_seconds, 60);
  // The same IP on the same day hashes identically; a different IP hashes differently.
  await handleTrackClick(clickRequest(), BASE_ENV, fetchImpl);
  await handleTrackClick(clickRequest({ "cf-connecting-ip": "203.0.113.10" }), BASE_ENV, fetchImpl);
  const hashes = state.calls
    .filter((entry) => entry.url.includes("/rpc/record_click"))
    .map((entry) => entry.body.p_ip_hash);
  assert.equal(hashes.length, 3);
  assert.equal(hashes[0], hashes[1]);
  assert.notEqual(hashes[0], hashes[2]);
});

test("track-click preview returns and caches channel description without counting", async () => {
  const { state, fetchImpl } = createBackend({
    settingsUrl: "https://t.me/mychannel",
    channelHtml: `<!doctype html><html><head>
      <meta property="og:title" content="Fallback title">
    </head><body>
      <div class="tgme_page_title"><span>My Channel</span></div>
      <div class="tgme_page_description">Daily updates and guides.</div>
      <img class="tgme_page_photo_image" src="https://cdn1.telesco.pe/file/avatar.jpg">
    </body></html>`,
  });

  const response = await handleTrackClick(
    clickRequest({}, JSON.stringify({ preview: true })),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    url: "https://t.me/mychannel",
    tracked: false,
    clicks: null,
    title: "My Channel",
    description: "Daily updates and guides.",
    photoUrl: "https://cdn1.telesco.pe/file/avatar.jpg",
  });
  assert.equal(state.stats.total_clicks, 7, "preview never counts as a click");
  assert.equal(state.settingsChannelTitle, "My Channel");
  assert.equal(state.settingsChannelDescription, "Daily updates and guides.");
  assert.equal(state.settingsChannelPhotoUrl, "https://cdn1.telesco.pe/file/avatar.jpg");
  assert.equal(state.settingsChannelMetaUrl, "https://t.me/mychannel");
  assert.ok(state.settingsChannelMetaAt);

  // A second preview within the cache window reuses the stored identity.
  const tmeCallsBefore = state.calls.filter((entry) => entry.url.startsWith("https://t.me/")).length;
  const cached = await handleTrackClick(
    clickRequest({}, JSON.stringify({ preview: true })),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal((await cached.json()).description, "Daily updates and guides.");
  const tmeCallsAfter = state.calls.filter((entry) => entry.url.startsWith("https://t.me/")).length;
  assert.equal(tmeCallsAfter, tmeCallsBefore);
});

test("track-click attributes admin landing links to their workspace and ignores unknown admins", async () => {
  const { state, fetchImpl } = createBackend({ settingsUrl: "https://t.me/primary_channel" });
  const alice = await seedAdmin(state, { username: "alice", telegram_url: "https://t.me/alice_channel" });

  const response = await handleTrackClick(clickRequest({}, JSON.stringify({ admin: "Alice" })), BASE_ENV, fetchImpl);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { url: "https://t.me/alice_channel", tracked: true, clicks: 1, title: null, description: null, photoUrl: null });
  assert.equal(state.adminWorkspaces[0].total_clicks, 1);
  assert.equal(state.stats.total_clicks, 7, "primary stats stay untouched");
  const call = state.calls.find((entry) => entry.url.includes("/rpc/record_admin_click"));
  assert.ok(call);
  assert.equal(call.body.p_admin_id, alice.id);
  assert.equal(call.body.p_country, "IN");

  // Unknown admin: no count, no primary fallback count, generic destination.
  const unknown = await handleTrackClick(clickRequest({}, JSON.stringify({ admin: "ghost" })), BASE_ENV, fetchImpl);
  assert.equal(unknown.status, 200);
  assert.deepEqual(await unknown.json(), { url: "https://t.me/from_env", tracked: false, clicks: null, title: null, description: null, photoUrl: null });
  assert.equal(state.stats.total_clicks, 7);
  assert.equal(state.adminWorkspaces[0].total_clicks, 1);

  // Paused admin: same safe refusal.
  state.admins[0].is_active = false;
  const paused = await handleTrackClick(clickRequest({}, JSON.stringify({ admin: "alice" })), BASE_ENV, fetchImpl);
  assert.equal(paused.status, 200);
  assert.deepEqual(await paused.json(), { url: "https://t.me/from_env", tracked: false, clicks: null, title: null, description: null, photoUrl: null });
  assert.equal(state.adminWorkspaces[0].total_clicks, 1);
});

test("track-click falls back cleanly when the database is unavailable", async () => {
  const brokenFetch = async () => {
    throw new Error("database down");
  };

  const withEnv = await handleTrackClick(
    clickRequest(),
    { ...BASE_ENV, TELEGRAM_INVITE_URL: "https://t.me/fallback_channel" },
    brokenFetch,
  );
  assert.equal(withEnv.status, 200);
  assert.deepEqual(await withEnv.json(), {
    url: "https://t.me/fallback_channel",
    tracked: false,
    clicks: null,
    title: null,
    description: null,
    photoUrl: null,
  });

  const unconfigured = await handleTrackClick(clickRequest(), { ALLOWED_ORIGINS: "*" }, brokenFetch);
  assert.equal(unconfigured.status, 200);
  assert.deepEqual(await unconfigured.json(), {
    url: "https://t.me/your_channel",
    tracked: false,
    clicks: null,
    title: null,
    description: null,
    photoUrl: null,
  });

  const adminDown = await handleTrackClick(
    clickRequest({}, JSON.stringify({ admin: "alice" })),
    { ...BASE_ENV, TELEGRAM_INVITE_URL: "https://t.me/fallback_channel" },
    brokenFetch,
  );
  assert.equal(adminDown.status, 200);
  assert.deepEqual(await adminDown.json(), {
    url: "https://t.me/fallback_channel",
    tracked: false,
    clicks: null,
    title: null,
    description: null,
    photoUrl: null,
  });

  const options = await handleTrackClick(
    new Request(`${PROJECT}/functions/v1/track-click`, { method: "OPTIONS", headers: { Origin: ORIGIN } }),
    BASE_ENV,
    brokenFetch,
  );
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("Access-Control-Allow-Origin"), ORIGIN);
});

// ---------------------------------------------------------------------------
// Telegram webhook
// ---------------------------------------------------------------------------

function webhookRequest(update, secret = "hook-secret") {
  const headers = { "Content-Type": "application/json" };
  if (secret !== null) headers["X-Telegram-Bot-Api-Secret-Token"] = secret;
  return new Request(`${PROJECT}/functions/v1/telegram-webhook`, {
    method: "POST",
    headers,
    body: JSON.stringify(update),
  });
}

test("telegram webhook requires its secret token and ignores non-join updates", async () => {
  const { state, fetchImpl } = createBackend();

  for (const secret of [null, "", "wrong-secret"]) {
    const response = await handleTelegramWebhook(webhookRequest({ update_id: 1 }, secret), BASE_ENV, fetchImpl);
    assert.equal(response.status, 401);
    assert.equal(state.telegramCalls.length, 0);
  }

  const noSecretConfigured = await handleTelegramWebhook(
    webhookRequest({ update_id: 1 }, "hook-secret"),
    { ...BASE_ENV, TELEGRAM_WEBHOOK_SECRET: "" },
    fetchImpl,
  );
  assert.equal(noSecretConfigured.status, 503);

  const plainMessage = await handleTelegramWebhook(
    webhookRequest({ update_id: 2, message: { text: "hello" } }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(plainMessage.status, 200);
  assert.deepEqual(await plainMessage.json(), { ok: true, ignored: true });
  assert.equal(state.telegramCalls.length, 0);

  const otherChat = await handleTelegramWebhook(
    webhookRequest({
      update_id: 3,
      chat_member: { chat: { id: -100999, username: "someone_else" }, new_chat_member: { status: "member" } },
    }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(otherChat.status, 200);
  assert.deepEqual(await otherChat.json(), { ok: true, ignored: true });
  assert.equal(state.telegramCalls.length, 0);

  const get = await handleTelegramWebhook(
    new Request(`${PROJECT}/functions/v1/telegram-webhook`, { method: "GET" }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(get.status, 405);
});

test("telegram webhook routes public and private updates to the matching admin workspace", async () => {
  const { state, fetchImpl } = createBackend();
  await seedAdmin(state, {
    username: "alice",
    telegram_url: "https://t.me/alice_channel",
    telegram_chat_id: "-100777",
    total_joins: 12,
  });
  state.telegramMembers = 555;

  const publicUpdate = await handleTelegramWebhook(
    webhookRequest({
      update_id: 20,
      chat_member: {
        chat: { id: -100888, username: "alice_channel" },
        old_chat_member: { status: "left" },
        new_chat_member: { status: "member" },
      },
    }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(publicUpdate.status, 200);
  assert.deepEqual(await publicUpdate.json(), { ok: true, synced: true });
  assert.deepEqual(state.telegramCalls.at(-1).body, { chat_id: "@alice_channel" });
  assert.equal(state.adminWorkspaces[0].total_joins, 555);
  assert.equal(state.stats.total_joins, null);

  state.telegramMembers = 556;
  const privateUpdate = await handleTelegramWebhook(
    webhookRequest({
      update_id: 21,
      my_chat_member: {
        chat: { id: -100777 },
        new_chat_member: { status: "administrator" },
      },
    }),
    BASE_ENV,
    fetchImpl,
  );
  assert.equal(privateUpdate.status, 200);
  assert.deepEqual(await privateUpdate.json(), { ok: true, synced: true });
  assert.deepEqual(state.telegramCalls.at(-1).body, { chat_id: "-100777" });
  assert.equal(state.adminWorkspaces[0].total_joins, 556);
  assert.equal(state.stats.total_joins, null);
});

test("telegram webhook refreshes joins for the tracked chat and tolerates failures", async () => {
  const { state, fetchImpl } = createBackend();
  const joinUpdate = {
    update_id: 10,
    chat_member: {
      chat: { id: -100123, username: "my_channel" },
      old_chat_member: { status: "left" },
      new_chat_member: { status: "member" },
    },
  };

  const synced = await handleTelegramWebhook(webhookRequest(joinUpdate), BASE_ENV, fetchImpl);
  assert.equal(synced.status, 200);
  assert.deepEqual(await synced.json(), { ok: true, synced: true });
  assert.equal(state.telegramCalls.length, 1);
  assert.deepEqual(state.telegramCalls[0].body, { chat_id: "@my_channel" });
  assert.equal(state.stats.total_joins, 4321);
  assert.ok(state.stats.joins_updated_at);

  // A numeric chat id in TELEGRAM_CHAT_ID matches numeric update chat ids.
  const numeric = createBackend();
  const numericResponse = await handleTelegramWebhook(
    webhookRequest({
      update_id: 11,
      chat_member: { chat: { id: -100555 }, new_chat_member: { status: "member" } },
    }),
    { ...BASE_ENV, TELEGRAM_CHAT_ID: "-100555", TELEGRAM_INVITE_URL: "https://t.me/+privateHash" },
    numeric.fetchImpl,
  );
  assert.equal(numericResponse.status, 200);
  assert.equal((await numericResponse.json()).synced, true);
  assert.deepEqual(numeric.state.telegramCalls[0].body, { chat_id: "-100555" });

  // Upstream failure: acknowledge Telegram (200) but do not change stats.
  state.telegramFails = true;
  state.stats.total_joins = 4000;
  const failed = await handleTelegramWebhook(webhookRequest({ ...joinUpdate, update_id: 12 }), BASE_ENV, fetchImpl);
  assert.equal(failed.status, 200);
  assert.deepEqual(await failed.json(), { ok: true, synced: false });
  assert.equal(state.stats.total_joins, 4000);
});
