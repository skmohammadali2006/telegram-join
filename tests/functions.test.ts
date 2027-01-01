import assert from "node:assert/strict";
import { test } from "node:test";
import { handleAdmin } from "../supabase/functions/admin/index.ts";
import { handleTelegramWebhook } from "../supabase/functions/telegram-webhook/index.ts";
import { handleTrackClick } from "../supabase/functions/track-click/index.ts";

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

/** A small in-memory stand-in for PostgREST + the Telegram Bot API. */
function createBackend(overrides = {}) {
  const state = {
    settingsUrl: "https://t.me/your_channel",
    settingsUpdatedAt: "2027-01-01T00:00:00.000Z",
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
      },
      {
        created_at: new Date(Date.now() - 60_000).toISOString(),
        country: null,
        device: "iPhone · Safari",
        referrer: null,
      },
    ],
    attempts: [],
    telegramCalls: [],
    telegramMembers: 4321,
    telegramFails: false,
    calls: [],
    ...overrides,
  };

  const fetchImpl = async (input, init = {}) => {
    const urlString = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(urlString);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) : undefined;
    state.calls.push({ url: urlString, method, headers, body });

    if (url.hostname === "api.telegram.org") {
      state.telegramCalls.push({ url: urlString, body });
      if (state.telegramFails) {
        return json({ ok: false, description: "Bad Request: chat not found" }, 400);
      }
      return json({ ok: true, result: state.telegramMembers });
    }

    if (url.origin !== PROJECT) return json({ message: "unexpected host" }, 500);

    // Every database call must carry the service-role credentials server-side.
    if (
      headers.get("apikey") !== "service-role-key" ||
      headers.get("authorization") !== "Bearer service-role-key"
    ) {
      return json({ message: "missing service-role auth" }, 401);
    }

    switch (url.pathname) {
      case "/rest/v1/app_settings": {
        if (method === "GET") {
          return json([
            { id: 1, telegram_url: state.settingsUrl, updated_at: state.settingsUpdatedAt },
          ]);
        }
        if (method === "PATCH") {
          state.settingsUrl = body.telegram_url;
          state.settingsUpdatedAt = body.updated_at;
          return json([{ id: 1, telegram_url: state.settingsUrl, updated_at: state.settingsUpdatedAt }]);
        }
        if (method === "POST") {
          state.settingsUrl = body.telegram_url;
          state.settingsUpdatedAt = body.updated_at;
          return empty(201);
        }
        break;
      }
      case "/rest/v1/stats": {
        if (method === "GET") return json([{ ...state.stats }]);
        if (method === "PATCH") {
          Object.assign(state.stats, body);
          return json([{ ...state.stats }]);
        }
        break;
      }
      case "/rest/v1/click_events": {
        if (method === "GET") {
          const limit = Number(url.searchParams.get("limit") ?? 8);
          return json(state.events.slice(0, limit));
        }
        break;
      }
      case "/rest/v1/rpc/get_daily_clicks": {
        const days = Number(body?.p_days ?? 14);
        const today = new Date();
        today.setUTCHours(0, 0, 0, 0);
        const rows = Array.from({ length: days }, (_, index) => {
          const date = new Date(today);
          date.setUTCDate(today.getUTCDate() - (days - 1 - index));
          return {
            day: date.toISOString().slice(0, 10),
            clicks: index === days - 1 ? state.events.length : 0,
          };
        });
        return json(rows);
      }
      case "/rest/v1/rpc/record_click": {
        state.stats.total_clicks += 1;
        state.stats.updated_at = new Date().toISOString();
        state.events.unshift({
          created_at: state.stats.updated_at,
          country: body?.p_country ?? null,
          device: body?.p_device ?? "Unknown",
          referrer: body?.p_referrer ?? null,
        });
        return json([{ counted: true, click_total: state.stats.total_clicks }]);
      }
      case "/rest/v1/admin_login_attempts": {
        if (method === "GET") {
          const gte = (url.searchParams.get("attempted_at") ?? "").replace(/^gte\./, "");
          const limit = Number(url.searchParams.get("limit") ?? 8);
          const rows = state.attempts
            .filter((attempt) => !attempt.success && (!gte || attempt.attempted_at >= gte))
            .slice(0, limit)
            .map((_, index) => ({ id: index + 1 }));
          return json(rows);
        }
        if (method === "POST") {
          state.attempts.push({ success: Boolean(body.success), attempted_at: new Date().toISOString() });
          return empty(201);
        }
        if (method === "DELETE") {
          const lt = (url.searchParams.get("attempted_at") ?? "").replace(/^lt\./, "");
          state.attempts = state.attempts.filter((attempt) => !(lt && attempt.attempted_at < lt));
          return empty(204);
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
  return body.token;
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
  });
  assert.equal(overview.daily.length, 14);
  assert.equal(overview.daily.at(-1).clicks, state.events.length);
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
// Landing: track-click
// ---------------------------------------------------------------------------

function clickRequest(headers = {}) {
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
    body: "{}",
  });
}

test("track-click counts a click, hashes the IP and returns the saved destination", async () => {
  const { state, fetchImpl } = createBackend({ settingsUrl: "https://t.me/My_Channel" });

  const response = await handleTrackClick(clickRequest(), BASE_ENV, fetchImpl);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const body = await response.json();
  assert.deepEqual(body, { url: "https://t.me/My_Channel", tracked: true, clicks: 8 });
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
  });

  const unconfigured = await handleTrackClick(clickRequest(), { ALLOWED_ORIGINS: "*" }, brokenFetch);
  assert.equal(unconfigured.status, 200);
  assert.deepEqual(await unconfigured.json(), {
    url: "https://t.me/your_channel",
    tracked: false,
    clicks: null,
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
