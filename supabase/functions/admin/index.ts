import { createAdminSession, sha256Hex, verifyAdminSession, verifyPassword } from "../_shared/auth.ts";
import { dbDelete, dbFromEnv, dbInsert, dbRpc, dbSelect, dbUpdate, type Db } from "../_shared/db.ts";
import {
  clientIp,
  errorResponse,
  jsonResponse,
  preflightResponse,
  readJsonObject,
  type Env,
  type FetchLike,
} from "../_shared/http.ts";
import {
  fetchTelegramMemberCount,
  isPlaceholderTelegramUrl,
  normalizeTelegramUrl,
  resolveEffectiveTelegramUrl,
  resolveTelegramChatId,
} from "../_shared/telegram.ts";

const SESSION_TTL_SECONDS = 8 * 60 * 60;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILURES = 8;
const LOGIN_DELAY_MS = 350;

type StatsRow = {
  id: number;
  total_clicks: number | string;
  total_joins: number | string | null;
  joins_updated_at: string | null;
  updated_at: string;
};

type SettingsRow = {
  telegram_url: string;
  updated_at: string | null;
};

type ClickEventRow = {
  created_at: string;
  country: string | null;
  device: string | null;
  referrer: string | null;
};

type DailyRow = {
  day: string;
  clicks: number | string;
};

export type PublicStats = {
  total_clicks: number;
  total_joins: number | null;
  joins_updated_at: string | null;
  updated_at: string | null;
};

function toCount(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function normalizeStats(row: Partial<StatsRow> | undefined): PublicStats {
  return {
    total_clicks: toCount(row?.total_clicks),
    total_joins: row?.total_joins === null || row?.total_joins === undefined ? null : toCount(row.total_joins),
    joins_updated_at: row?.joins_updated_at ?? null,
    updated_at: row?.updated_at ?? null,
  };
}

function toDayString(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString().slice(0, 10);
}

function isAdminConfigured(env: Env): boolean {
  const password = env.ADMIN_PASSWORD ?? "";
  const secret = env.ADMIN_SESSION_SECRET ?? "";
  return password.length > 0 && secret.length >= 32;
}

function loginHash(env: Env, ip: string): Promise<string> {
  const salt = env.IP_HASH_SALT || env.SUPABASE_SERVICE_ROLE_KEY || "telegram-join-local-salt";
  return sha256Hex(`${salt}:login:${ip}`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadEffectiveTelegram(env: Env, db: Db, fetchImpl: FetchLike) {
  let storedUrl: string | null = null;
  let settingsUpdatedAt: string | null = null;
  try {
    const rows = await dbSelect<SettingsRow[]>(
      db,
      "app_settings",
      "id=eq.1&select=telegram_url,updated_at&limit=1",
      fetchImpl,
    );
    storedUrl = rows[0]?.telegram_url ?? null;
    settingsUpdatedAt = rows[0]?.updated_at ?? null;
  } catch {
    // The effective URL can still come from environment secrets.
  }
  const effective = resolveEffectiveTelegramUrl(env.TELEGRAM_INVITE_URL, storedUrl);
  return { ...effective, storedUrl, settingsUpdatedAt };
}

async function buildOverview(
  request: Request,
  env: Env,
  db: Db,
  fetchImpl: FetchLike,
): Promise<Response> {
  const [statsRows, settingsRows, dailyRows, recentRows] = await Promise.all([
    dbSelect<StatsRow[]>(
      db,
      "stats",
      "id=eq.1&select=id,total_clicks,total_joins,joins_updated_at,updated_at&limit=1",
      fetchImpl,
    ),
    dbSelect<SettingsRow[]>(
      db,
      "app_settings",
      "id=eq.1&select=telegram_url,updated_at&limit=1",
      fetchImpl,
    ),
    dbRpc<DailyRow[]>(db, "get_daily_clicks", { p_days: 14 }, fetchImpl),
    dbSelect<ClickEventRow[]>(
      db,
      "click_events",
      "select=created_at,country,device,referrer&order=created_at.desc&limit=8",
      fetchImpl,
    ),
  ]);

  const storedUrl = settingsRows[0]?.telegram_url ?? null;
  const effective = resolveEffectiveTelegramUrl(env.TELEGRAM_INVITE_URL, storedUrl);
  const botToken = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = resolveTelegramChatId(env.TELEGRAM_CHAT_ID, effective.url);

  const overview = {
    stats: normalizeStats(statsRows[0]),
    telegram: {
      url: effective.url,
      source: effective.source,
      is_placeholder: isPlaceholderTelegramUrl(effective.url),
      updated_at: settingsRows[0]?.updated_at ?? null,
    },
    bot: {
      connected: Boolean(botToken && chatId),
      token_configured: Boolean(botToken),
      chat_id_configured: Boolean(chatId),
      webhook_configured: Boolean((env.TELEGRAM_WEBHOOK_SECRET ?? "").trim()),
    },
    daily: (dailyRows ?? []).map((row) => ({
      day: toDayString(String(row.day)),
      clicks: toCount(row.clicks),
    })),
    recent: (recentRows ?? []).map((row) => ({
      created_at: row.created_at,
      country: row.country || null,
      device: row.device || "Unknown",
      referrer: row.referrer || null,
    })),
    server_time: new Date().toISOString(),
    poll_after_seconds: 20,
  };

  return jsonResponse(request, env, { overview });
}

async function handleLogin(
  request: Request,
  env: Env,
  db: Db | null,
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<Response> {
  if (!isAdminConfigured(env)) {
    return errorResponse(
      request,
      env,
      503,
      "not_configured",
      "Admin access is not configured yet. Set ADMIN_PASSWORD and ADMIN_SESSION_SECRET in Supabase secrets.",
    );
  }
  if (!db) {
    return errorResponse(request, env, 503, "not_configured", "The database is not configured on the server.");
  }

  const password = typeof body.password === "string" ? body.password : "";
  if (!password) {
    return errorResponse(request, env, 400, "invalid_request", "Enter the admin password.");
  }

  const ipHash = await loginHash(env, clientIp(request));
  const since = new Date(Date.now() - LOGIN_WINDOW_MS).toISOString();

  try {
    const failures = await dbSelect<{ id: number }[]>(
      db,
      "admin_login_attempts",
      `ip_hash=eq.${encodeURIComponent(ipHash)}&success=eq.false&attempted_at=gte.${encodeURIComponent(since)}&select=id&limit=${MAX_LOGIN_FAILURES}`,
      fetchImpl,
    );
    if (failures.length >= MAX_LOGIN_FAILURES) {
      return errorResponse(
        request,
        env,
        429,
        "too_many_attempts",
        "Too many attempts. Try again in 15 minutes.",
        { retry_after_seconds: 15 * 60 },
        { "Retry-After": String(15 * 60) },
      );
    }
  } catch (error) {
    console.error("admin login throttle lookup failed", error instanceof Error ? error.message : "unknown");
    return errorResponse(request, env, 500, "server_error", "Login is temporarily unavailable. Please try again.");
  }

  const valid = await verifyPassword(password.slice(0, 512), env.ADMIN_PASSWORD ?? "");

  try {
    await dbInsert(db, "admin_login_attempts", { ip_hash: ipHash, success: valid }, fetchImpl);
    // Opportunistic clean-up of attempts older than two days.
    const staleBefore = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    await dbDelete(db, "admin_login_attempts", `attempted_at=lt.${encodeURIComponent(staleBefore)}`, fetchImpl);
  } catch (error) {
    console.error("admin login audit write failed", error instanceof Error ? error.message : "unknown");
  }

  if (!valid) {
    await delay(LOGIN_DELAY_MS);
    return errorResponse(request, env, 401, "invalid_password", "That password isn't right.");
  }

  const session = await createAdminSession(env.ADMIN_SESSION_SECRET ?? "", SESSION_TTL_SECONDS);
  return jsonResponse(request, env, {
    token: session.token,
    expires_at: session.expiresAt,
    expires_in: SESSION_TTL_SECONDS,
  });
}

async function handleUpdateLink(
  request: Request,
  env: Env,
  db: Db,
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<Response> {
  const normalized = normalizeTelegramUrl(body.telegram_url);
  if (!normalized) {
    return errorResponse(
      request,
      env,
      422,
      "invalid_url",
      "Enter a valid Telegram link, such as https://t.me/your_channel or https://t.me/+inviteHash.",
    );
  }

  const now = new Date().toISOString();
  const updated = await dbUpdate<SettingsRow[]>(
    db,
    "app_settings",
    "id=eq.1",
    { telegram_url: normalized, updated_at: now },
    fetchImpl,
  );
  if (!updated || updated.length === 0) {
    await dbInsert(
      db,
      "app_settings",
      { id: 1, telegram_url: normalized, updated_at: now },
      fetchImpl,
      "return=minimal",
    );
  }

  return buildOverview(request, env, db, fetchImpl);
}

async function handleSyncTelegram(
  request: Request,
  env: Env,
  db: Db,
  fetchImpl: FetchLike,
): Promise<Response> {
  const botToken = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const effective = await loadEffectiveTelegram(env, db, fetchImpl);
  const chatId = resolveTelegramChatId(env.TELEGRAM_CHAT_ID, effective.url);

  if (!botToken || !chatId) {
    const message = !botToken
      ? "Add TELEGRAM_BOT_TOKEN to Supabase secrets to sync joins."
      : "Add TELEGRAM_CHAT_ID to Supabase secrets. Private invite links cannot be resolved from the URL alone.";
    return errorResponse(request, env, 409, "telegram_not_configured", message);
  }

  const result = await fetchTelegramMemberCount(botToken, chatId, fetchImpl);
  if (!result.ok) {
    console.error("telegram member sync failed", result.description);
    return errorResponse(
      request,
      env,
      502,
      "telegram_api_error",
      "Telegram didn't return the member count. Check the bot token, chat ID, and that the bot is an admin in the chat.",
    );
  }

  const now = new Date().toISOString();
  const rows = await dbUpdate<StatsRow[]>(
    db,
    "stats",
    "id=eq.1",
    { total_joins: result.count, joins_updated_at: now, updated_at: now },
    fetchImpl,
  );

  return jsonResponse(request, env, {
    ok: true,
    stats: normalizeStats(rows[0] ?? { total_joins: result.count, joins_updated_at: now, updated_at: now }),
  });
}

export async function handleAdmin(
  request: Request,
  env: Env,
  fetchImpl: FetchLike = fetch,
): Promise<Response> {
  if (request.method === "OPTIONS") return preflightResponse(request, env);
  if (request.method !== "POST") {
    return errorResponse(request, env, 405, "method_not_allowed", "Use POST.", {}, { Allow: "POST, OPTIONS" });
  }

  try {
    const body = await readJsonObject(request);
    if (!body) return errorResponse(request, env, 400, "invalid_request", "Send a JSON object body.");
    const action = typeof body.action === "string" ? body.action : "";
    const db = dbFromEnv(env);

    if (action === "login") return await handleLogin(request, env, db, body, fetchImpl);

    const session = await verifyAdminSession(request.headers.get("x-admin-token"), env.ADMIN_SESSION_SECRET ?? "");
    if (!session) {
      return errorResponse(request, env, 401, "unauthorized", "Your session has expired. Sign in again.");
    }
    if (!db) {
      return errorResponse(request, env, 503, "not_configured", "The database is not configured on the server.");
    }

    switch (action) {
      case "overview":
        return await buildOverview(request, env, db, fetchImpl);
      case "update-link":
        return await handleUpdateLink(request, env, db, body, fetchImpl);
      case "sync-telegram":
        return await handleSyncTelegram(request, env, db, fetchImpl);
      default:
        return errorResponse(request, env, 400, "unknown_action", "Unknown action.");
    }
  } catch (error) {
    console.error("admin function error", error instanceof Error ? error.message : "unknown");
    return errorResponse(request, env, 500, "server_error", "Something went wrong on the server. Please try again.");
  }
}

if (typeof Deno !== "undefined") {
  Deno.serve((request) => handleAdmin(request, Deno.env.toObject()));
}
