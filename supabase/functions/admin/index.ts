import {
  createAdminSession,
  hashPassword,
  sha256Hex,
  verifyAdminSession,
  verifyPassword,
  verifyPasswordHash,
  type AdminRole,
} from "../_shared/auth.ts";
import { dbDelete, dbFromEnv, dbInsert, dbRpc, dbSelect, dbUpdate, DbError, type Db } from "../_shared/db.ts";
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
  CURRENCY_RE,
  isPaymentDue,
  validateCurrency,
  validateMonthlyFeeCents,
  validatePaidUntil,
} from "../_shared/payments.ts";
import {
  fetchTelegramBotUsername,
  fetchTelegramMemberCount,
  isPlaceholderTelegramUrl,
  fetchTelegramChannelInfo,
  normalizeTelegramUrl,
  resolveEffectiveTelegramUrl,
  resolveTelegramChatId,
} from "../_shared/telegram.ts";

const SESSION_TTL_SECONDS = 8 * 60 * 60;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILURES = 8;
const LOGIN_DELAY_MS = 350;
const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,23}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHAT_ID_RE = /^(-?\d{5,20}|@[A-Za-z0-9_]{3,64})$/;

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

type AdminRow = {
  id: string;
  username: string;
  display_name: string;
  password_hash?: string;
  telegram_chat_id: string | null;
  is_active: boolean;
  session_version: number;
  paid_until: string | null;
  monthly_fee_cents: number | string | null;
  currency: string | null;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
};

type AdminWorkspaceRow = {
  admin_id: string;
  telegram_url: string;
  total_clicks: number | string;
  total_joins: number | string | null;
  joins_updated_at: string | null;
  updated_at: string;
};

type ClickEventRow = {
  created_at: string;
  country: string | null;
  device: string | null;
  referrer: string | null;
};

type SuperClickEventRow = ClickEventRow & { admin_id: string | null };

type DailyRow = {
  day: string;
  clicks: number | string;
};

type HourlyRow = {
  hour: number | string;
  clicks: number | string;
};

type BreakdownRow = {
  kind: string;
  label: string | null;
  clicks: number | string;
};

type SummaryRow = {
  admin_id: string | null;
  total_clicks: number | string;
  total_joins: number | string | null;
  joins_updated_at: string | null;
  updated_at: string | null;
  today_clicks: number | string;
  week_clicks: number | string;
  range_clicks: number | string;
};

type Actor = {
  role: AdminRole;
  username: string;
  displayName: string;
  admin: AdminRow | null;
};

export type PublicStats = {
  total_clicks: number;
  total_joins: number | null;
  joins_updated_at: string | null;
  updated_at: string | null;
};

type BreakdownItem = { label: string; clicks: number };
type Breakdowns = {
  device: BreakdownItem[];
  country: BreakdownItem[];
  referrer: BreakdownItem[];
};

function toCount(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function normalizeStats(row: Partial<StatsRow> | Partial<AdminWorkspaceRow> | undefined): PublicStats {
  return {
    total_clicks: toCount(row?.total_clicks),
    total_joins:
      row?.total_joins === null || row?.total_joins === undefined ? null : toCount(row.total_joins),
    joins_updated_at: row?.joins_updated_at ?? null,
    updated_at: row?.updated_at ?? null,
  };
}

function toDayString(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString().slice(0, 10);
}

function clampDays(value: unknown, fallback = 14): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(90, Math.max(1, Math.trunc(n)));
}

function superUsername(env: Env): string {
  return (env.ADMIN_USERNAME ?? "admin").trim().toLowerCase() || "admin";
}

function superDisplayName(env: Env): string {
  return (env.ADMIN_DISPLAY_NAME ?? "Super admin").trim() || "Super admin";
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

function normalizeDaily(rows: DailyRow[] | null | undefined): { day: string; clicks: number }[] {
  return (rows ?? []).map((row) => ({
    day: toDayString(String(row.day)),
    clicks: toCount(row.clicks),
  }));
}

function normalizeHourly(rows: HourlyRow[] | null | undefined): { hour: number; clicks: number }[] {
  const byHour = new Map<number, number>();
  for (const row of rows ?? []) {
    const hour = Number(row.hour);
    if (Number.isInteger(hour) && hour >= 0 && hour <= 23) {
      byHour.set(hour, toCount(row.clicks));
    }
  }
  return Array.from({ length: 24 }, (_, hour) => ({ hour, clicks: byHour.get(hour) ?? 0 }));
}

function normalizeBreakdowns(rows: BreakdownRow[] | null | undefined): Breakdowns {
  const result: Breakdowns = { device: [], country: [], referrer: [] };
  for (const row of rows ?? []) {
    const kind = row.kind === "device" || row.kind === "country" || row.kind === "referrer" ? row.kind : null;
    if (!kind) continue;
    result[kind].push({
      label: typeof row.label === "string" && row.label ? row.label : "Unknown",
      clicks: toCount(row.clicks),
    });
  }
  return result;
}

function normalizeRecent(rows: ClickEventRow[] | null | undefined) {
  return (rows ?? []).map((row) => ({
    created_at: row.created_at,
    country: row.country || null,
    device: row.device || "Unknown",
    referrer: row.referrer || null,
  }));
}

function adminFeeCents(row: Pick<AdminRow, "monthly_fee_cents">): number {
  const fee = Number(row.monthly_fee_cents ?? 0);
  return Number.isFinite(fee) && fee > 0 ? Math.trunc(fee) : 0;
}

function adminCurrency(row: Pick<AdminRow, "currency">): string {
  return typeof row.currency === "string" && CURRENCY_RE.test(row.currency)
    ? row.currency
    : "USD";
}

function publicAdmin(row: AdminRow) {
  const paymentDue = isPaymentDue(row.paid_until);
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    telegram_chat_id: row.telegram_chat_id,
    is_active: row.is_active,
    paid_until: row.paid_until ?? null,
    monthly_fee_cents: adminFeeCents(row),
    currency: adminCurrency(row),
    is_payment_due: paymentDue,
    is_public_active: row.is_active && !paymentDue,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_login_at: row.last_login_at,
  };
}

function validatePassword(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length < 10 || value.length > 128) return null;
  return value;
}

function validateDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 60) return null;
  return trimmed;
}

function validateChatId(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 100 || !CHAT_ID_RE.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

let cachedBotUsername: { token: string; username: string | null; expiresAt: number } | null = null;

async function resolveBotUsername(token: string, fetchImpl: FetchLike): Promise<string | null> {
  const cleanToken = token.trim();
  if (!cleanToken) return null;
  const now = Date.now();
  if (cachedBotUsername?.token === cleanToken && cachedBotUsername.expiresAt > now) {
    return cachedBotUsername.username;
  }
  const username = await fetchTelegramBotUsername(cleanToken, fetchImpl);
  cachedBotUsername = { token: cleanToken, username, expiresAt: now + 5 * 60 * 1000 };
  return username;
}

async function channelMetaPatch(
  url: string,
  fetchImpl: FetchLike,
  privateChat?: { chatId: string | null; botToken: string | null; photoProxyBaseUrl?: string | null },
): Promise<Record<string, unknown>> {
  const info = await fetchTelegramChannelInfo(url, fetchImpl, privateChat);
  return {
    channel_title: info.title,
    channel_description: info.description,
    channel_photo_url: info.photoUrl,
    channel_meta_url: url,
    channel_meta_at: new Date().toISOString(),
  };
}

async function loadEffectiveTelegram(
  env: Env,
  db: Db,
  fetchImpl: FetchLike,
  adminId: string | null,
) {
  if (adminId) {
    try {
      const rows = await dbSelect<Pick<AdminWorkspaceRow, "telegram_url" | "updated_at">[]>(
        db,
        "admin_workspaces",
        `admin_id=eq.${adminId}&select=telegram_url,updated_at&limit=1`,
        fetchImpl,
      );
      const storedUrl = rows[0]?.telegram_url ?? null;
      const effective = resolveEffectiveTelegramUrl(null, storedUrl);
      return { ...effective, storedUrl, settingsUpdatedAt: rows[0]?.updated_at ?? null };
    } catch {
      const effective = resolveEffectiveTelegramUrl(null, null);
      return { ...effective, storedUrl: null, settingsUpdatedAt: null };
    }
  }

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
  actor: Actor,
  days: number,
): Promise<Response> {
  const adminId = actor.admin?.id ?? null;
  const [summaryRows, dailyRows, hourlyRows, breakdownRows, recentRows, settings] = await Promise.all([
    adminId
      ? dbSelect<AdminWorkspaceRow[]>(
          db,
          "admin_workspaces",
          `admin_id=eq.${adminId}&select=telegram_url,total_clicks,total_joins,joins_updated_at,updated_at&limit=1`,
          fetchImpl,
        )
      : dbSelect<StatsRow[]>(
          db,
          "stats",
          "id=eq.1&select=id,total_clicks,total_joins,joins_updated_at,updated_at&limit=1",
          fetchImpl,
        ),
    dbRpc<DailyRow[]>(
      db,
      "get_workspace_daily_clicks",
      { p_admin_id: adminId, p_days: days },
      fetchImpl,
    ),
    dbRpc<HourlyRow[]>(db, "get_workspace_hourly", { p_admin_id: adminId, p_days: days }, fetchImpl),
    dbRpc<BreakdownRow[]>(
      db,
      "get_workspace_breakdowns",
      { p_admin_id: adminId, p_days: days },
      fetchImpl,
    ),
    dbSelect<ClickEventRow[]>(
      db,
      "click_events",
      adminId
        ? `select=created_at,country,device,referrer&admin_id=eq.${adminId}&order=created_at.desc&limit=50`
        : "select=created_at,country,device,referrer&admin_id=is.null&order=created_at.desc&limit=50",
      fetchImpl,
    ),
    loadEffectiveTelegram(env, db, fetchImpl, adminId),
  ]);

  const botToken = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const botUsername = await resolveBotUsername(botToken, fetchImpl);
  const chatId = resolveTelegramChatId(
    adminId ? (actor.admin?.telegram_chat_id ?? "") : env.TELEGRAM_CHAT_ID,
    settings.url,
  );
  const stats = normalizeStats((summaryRows ?? [])[0]);

  const overview = {
    role: actor.role,
    user: {
      username: actor.username,
      display_name: actor.displayName,
      role: actor.role,
      admin_id: adminId,
    },
    workspace: {
      kind: adminId ? "admin" : "primary",
      id: adminId,
      username: actor.username,
      display_name: actor.admin?.display_name ?? "Primary page",
      public_slug: actor.admin?.username ?? null,
      is_active: actor.admin ? actor.admin.is_active : true,
      paid_until: actor.admin?.paid_until ?? null,
      is_payment_due: actor.admin ? isPaymentDue(actor.admin.paid_until) : false,
    },
    stats,
    telegramChatId: actor.admin?.telegram_chat_id ?? null,
    telegram: {
      url: settings.url,
      source: settings.source,
      is_placeholder: isPlaceholderTelegramUrl(settings.url),
      updated_at: settings.settingsUpdatedAt,
    },
    bot: {
      connected: Boolean(botToken && chatId),
      token_configured: Boolean(botToken),
      chat_id_configured: Boolean(chatId),
      webhook_configured: Boolean((env.TELEGRAM_WEBHOOK_SECRET ?? "").trim()),
      username: botUsername,
    },
    daily: normalizeDaily(dailyRows),
    hourly: normalizeHourly(hourlyRows),
    breakdowns: normalizeBreakdowns(breakdownRows),
    recent: normalizeRecent(recentRows),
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
  const usernameRaw = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  const username = usernameRaw || superUsername(env);
  if (!password) {
    return errorResponse(request, env, 400, "invalid_request", "Enter your username and password.");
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

  let sessionClaims: {
    role: AdminRole;
    adminId: string | null;
    username: string;
    sessionVersion: number;
    displayName: string;
  } | null = null;

  if (username === superUsername(env)) {
    const valid = await verifyPassword(password.slice(0, 512), env.ADMIN_PASSWORD ?? "");
    if (valid) {
      sessionClaims = {
        role: "super_admin",
        adminId: null,
        username: superUsername(env),
        sessionVersion: 0,
        displayName: superDisplayName(env),
      };
    }
  }

  if (!sessionClaims && username !== superUsername(env)) {
    let admin: AdminRow | null = null;
    try {
      const rows = await dbSelect<AdminRow[]>(
        db,
        "admins",
        `username=eq.${encodeURIComponent(username)}&select=id,username,display_name,password_hash,telegram_chat_id,is_active,session_version,paid_until,monthly_fee_cents,currency,created_at,updated_at,last_login_at&limit=1`,
        fetchImpl,
      );
      admin = rows[0] ?? null;
    } catch (error) {
      console.error("admin login lookup failed", error instanceof Error ? error.message : "unknown");
      return errorResponse(request, env, 500, "server_error", "Login is temporarily unavailable. Please try again.");
    }

    if (admin) {
      const valid = await verifyPasswordHash(password.slice(0, 512), admin.password_hash ?? "");
      if (valid && admin.is_active) {
        sessionClaims = {
          role: "admin",
          adminId: admin.id,
          username: admin.username,
          sessionVersion: admin.session_version,
          displayName: admin.display_name,
        };
      }
    } else {
      // Spend comparable work for unknown usernames to avoid a useful timing signal.
      await verifyPassword(password.slice(0, 512), env.ADMIN_PASSWORD ?? "");
    }
  }

  const valid = Boolean(sessionClaims);

  try {
    await dbInsert(
      db,
      "admin_login_attempts",
      { ip_hash: ipHash, username: username.slice(0, 64), success: valid },
      fetchImpl,
    );
    const staleBefore = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    await dbDelete(db, "admin_login_attempts", `attempted_at=lt.${encodeURIComponent(staleBefore)}`, fetchImpl);
  } catch (error) {
    console.error("admin login audit write failed", error instanceof Error ? error.message : "unknown");
  }

  if (!sessionClaims) {
    await delay(LOGIN_DELAY_MS);
    return errorResponse(request, env, 401, "invalid_password", "That username or password isn't right.");
  }

  if (sessionClaims.adminId) {
    try {
      await dbUpdate(
        db,
        "admins",
        `id=eq.${sessionClaims.adminId}`,
        { last_login_at: new Date().toISOString() },
        fetchImpl,
      );
    } catch (error) {
      console.error("admin last-login update failed", error instanceof Error ? error.message : "unknown");
    }
  }

  const session = await createAdminSession(
    env.ADMIN_SESSION_SECRET ?? "",
    SESSION_TTL_SECONDS,
    Date.now(),
    {
      role: sessionClaims.role,
      adminId: sessionClaims.adminId,
      username: sessionClaims.username,
      sessionVersion: sessionClaims.sessionVersion,
    },
  );
  return jsonResponse(request, env, {
    token: session.token,
    expires_at: session.expiresAt,
    expires_in: SESSION_TTL_SECONDS,
    user: {
      username: sessionClaims.username,
      display_name: sessionClaims.displayName,
      role: sessionClaims.role,
      admin_id: sessionClaims.adminId,
    },
  });
}

async function handleUpdateLink(
  request: Request,
  env: Env,
  db: Db,
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
  actor: Actor,
  days: number,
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
  let privateChatId = actor.admin?.telegram_chat_id ?? null;

  if (actor.admin && "telegram_chat_id" in body) {
    const chatIdResult = validateChatId(body.telegram_chat_id);
    if (!chatIdResult.ok) {
      return errorResponse(
        request,
        env,
        422,
        "invalid_chat_id",
        "Enter a numeric chat ID such as -1001234567890 or a public @channel username.",
      );
    }
    privateChatId = chatIdResult.value;
  }

  // Fetch private channel details while the admin saves the destination. This
  // stores the title, description and photo before anyone opens the public page.
  const meta = await channelMetaPatch(
    normalized,
    fetchImpl,
    actor.admin
      ? {
          chatId: privateChatId,
          botToken: env.TELEGRAM_BOT_TOKEN?.trim() || null,
          photoProxyBaseUrl: env.SUPABASE_URL
            ? `${env.SUPABASE_URL}/functions/v1/telegram-photo`
            : null,
        }
      : undefined,
  );

  if (actor.admin && "telegram_chat_id" in body) {
    await dbUpdate(
      db,
      "admins",
      `id=eq.${actor.admin.id}`,
      { telegram_chat_id: privateChatId, updated_at: now },
      fetchImpl,
    );
  }
  if (actor.admin) {
    const updated = await dbUpdate<AdminWorkspaceRow[]>(
      db,
      "admin_workspaces",
      `admin_id=eq.${actor.admin.id}`,
      { telegram_url: normalized, updated_at: now, ...meta },
      fetchImpl,
    );
    if (!updated || updated.length === 0) {
      await dbInsert(
        db,
        "admin_workspaces",
        { admin_id: actor.admin.id, telegram_url: normalized, updated_at: now, ...meta },
        fetchImpl,
        "return=minimal",
      );
    }
  } else {
    const updated = await dbUpdate<SettingsRow[]>(
      db,
      "app_settings",
      "id=eq.1",
      { telegram_url: normalized, updated_at: now, ...meta },
      fetchImpl,
    );
    if (!updated || updated.length === 0) {
      await dbInsert(
        db,
        "app_settings",
        { id: 1, telegram_url: normalized, updated_at: now, ...meta },
        fetchImpl,
        "return=minimal",
      );
    }
  }

  return buildOverview(request, env, db, fetchImpl, actor, days);
}

async function handleSyncTelegram(
  request: Request,
  env: Env,
  db: Db,
  fetchImpl: FetchLike,
  actor: Actor,
): Promise<Response> {
  const botToken = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const effective = await loadEffectiveTelegram(env, db, fetchImpl, actor.admin?.id ?? null);
  const chatId = resolveTelegramChatId(
    actor.admin ? (actor.admin.telegram_chat_id ?? "") : env.TELEGRAM_CHAT_ID,
    effective.url,
  );

  if (!botToken || !chatId) {
    const message = !botToken
      ? "Add TELEGRAM_BOT_TOKEN to Supabase secrets to sync joins."
      : actor.admin
        ? "Save a chat ID on this admin account, or use a public t.me/username link."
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
  if (actor.admin) {
    const rows = await dbUpdate<AdminWorkspaceRow[]>(
      db,
      "admin_workspaces",
      `admin_id=eq.${actor.admin.id}`,
      { total_joins: result.count, joins_updated_at: now, updated_at: now },
      fetchImpl,
    );
    return jsonResponse(request, env, {
      ok: true,
      stats: normalizeStats(
        rows[0] ?? { total_joins: result.count, joins_updated_at: now, updated_at: now },
      ),
    });
  }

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

// ---------------------------------------------------------------------------
// Super admin: all workspaces and detailed analytics
// ---------------------------------------------------------------------------

async function handleSuperOverview(
  request: Request,
  env: Env,
  db: Db,
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<Response> {
  const days = clampDays(body.days, 30);
  const [
    adminRows,
    workspaceRows,
    statsRows,
    settingsRows,
    summaryRows,
    dailyRows,
    hourlyRows,
    breakdownRows,
    recentRows,
  ] = await Promise.all([
    dbSelect<AdminRow[]>(
      db,
      "admins",
      "select=id,username,display_name,telegram_chat_id,is_active,session_version,paid_until,monthly_fee_cents,currency,created_at,updated_at,last_login_at&order=created_at.asc",
      fetchImpl,
    ),
    dbSelect<AdminWorkspaceRow[]>(
      db,
      "admin_workspaces",
      "select=admin_id,telegram_url,total_clicks,total_joins,joins_updated_at,updated_at",
      fetchImpl,
    ),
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
    dbRpc<SummaryRow[]>(db, "get_workspace_summaries", { p_days: days }, fetchImpl),
    dbRpc<DailyRow[]>(db, "get_super_daily_clicks", { p_days: days }, fetchImpl),
    dbRpc<HourlyRow[]>(db, "get_super_hourly", { p_days: days }, fetchImpl),
    dbRpc<BreakdownRow[]>(db, "get_super_breakdowns", { p_days: days }, fetchImpl),
    dbSelect<SuperClickEventRow[]>(
      db,
      "click_events",
      "select=created_at,country,device,referrer,admin_id&order=created_at.desc&limit=50",
      fetchImpl,
    ),
  ]);

  const summaryByWorkspace = new Map<string, SummaryRow>();
  for (const row of summaryRows ?? []) {
    summaryByWorkspace.set(row.admin_id ?? "primary", row);
  }
  const workspacesByAdmin = new Map<string, AdminWorkspaceRow>();
  for (const row of workspaceRows ?? []) workspacesByAdmin.set(row.admin_id, row);

  const primaryStats = normalizeStats(statsRows?.[0]);
  const primarySummary = summaryByWorkspace.get("primary");
  const primaryTelegram = resolveEffectiveTelegramUrl(
    env.TELEGRAM_INVITE_URL,
    settingsRows?.[0]?.telegram_url ?? null,
  );

  type WorkspaceSummary = {
    id: string;
    kind: "primary" | "admin";
    role: AdminRole;
    username: string;
    display_name: string;
    is_active: boolean;
    created_at: string | null;
    updated_at: string | null;
    last_login_at: string | null;
    telegram_chat_id: string | null;
    telegram_url: string;
    is_placeholder: boolean;
    public_slug: string | null;
    paid_until: string | null;
    monthly_fee_cents: number;
    currency: string;
    is_payment_due: boolean;
    is_public_active: boolean;
    stats: PublicStats;
    today_clicks: number;
    week_clicks: number;
    range_clicks: number;
    share_pct: number;
  };

  const workspaces: WorkspaceSummary[] = [
    {
      id: "primary",
      kind: "primary",
      role: "super_admin",
      username: superUsername(env),
      display_name: "Primary page",
      is_active: true,
      created_at: null,
      updated_at: primarySummary?.updated_at ?? primaryStats.updated_at,
      last_login_at: null,
      telegram_chat_id: null,
      telegram_url: primaryTelegram.url,
      is_placeholder: isPlaceholderTelegramUrl(primaryTelegram.url),
      public_slug: null,
      paid_until: null,
      monthly_fee_cents: 0,
      currency: "USD",
      is_payment_due: false,
      is_public_active: true,
      stats: {
        total_clicks: primarySummary ? toCount(primarySummary.total_clicks) : primaryStats.total_clicks,
        total_joins:
          primarySummary?.total_joins === undefined
            ? primaryStats.total_joins
            : primarySummary.total_joins === null
              ? null
              : toCount(primarySummary.total_joins),
        joins_updated_at: primarySummary?.joins_updated_at ?? primaryStats.joins_updated_at,
        updated_at: primarySummary?.updated_at ?? primaryStats.updated_at,
      },
      today_clicks: toCount(primarySummary?.today_clicks),
      week_clicks: toCount(primarySummary?.week_clicks),
      range_clicks: toCount(primarySummary?.range_clicks),
      share_pct: 0,
    },
  ];

  for (const admin of adminRows ?? []) {
    const workspace = workspacesByAdmin.get(admin.id);
    const summary = summaryByWorkspace.get(admin.id);
    const storedStats = normalizeStats(workspace);
    const telegram = resolveEffectiveTelegramUrl(null, workspace?.telegram_url ?? null).url;
    workspaces.push({
      id: admin.id,
      kind: "admin",
      role: "admin",
      username: admin.username,
      display_name: admin.display_name,
      is_active: admin.is_active,
      created_at: admin.created_at,
      updated_at: summary?.updated_at ?? workspace?.updated_at ?? admin.updated_at,
      last_login_at: admin.last_login_at,
      telegram_chat_id: admin.telegram_chat_id,
      telegram_url: telegram,
      is_placeholder: isPlaceholderTelegramUrl(telegram),
      public_slug: admin.username,
      paid_until: admin.paid_until ?? null,
      monthly_fee_cents: adminFeeCents(admin),
      currency: adminCurrency(admin),
      is_payment_due: isPaymentDue(admin.paid_until),
      is_public_active: admin.is_active && !isPaymentDue(admin.paid_until),
      stats: {
        total_clicks: summary ? toCount(summary.total_clicks) : storedStats.total_clicks,
        total_joins:
          summary?.total_joins === undefined
            ? storedStats.total_joins
            : summary.total_joins === null
              ? null
              : toCount(summary.total_joins),
        joins_updated_at: summary?.joins_updated_at ?? storedStats.joins_updated_at,
        updated_at: summary?.updated_at ?? storedStats.updated_at,
      },
      today_clicks: toCount(summary?.today_clicks),
      week_clicks: toCount(summary?.week_clicks),
      range_clicks: toCount(summary?.range_clicks),
      share_pct: 0,
    });
  }

  const totalRange = workspaces.reduce((sum, item) => sum + item.range_clicks, 0);
  for (const item of workspaces) {
    item.share_pct = totalRange > 0 ? Math.round((item.range_clicks / totalRange) * 1000) / 10 : 0;
  }

  const totalClicks = workspaces.reduce((sum, item) => sum + item.stats.total_clicks, 0);
  const todayClicks = workspaces.reduce((sum, item) => sum + item.today_clicks, 0);
  const weekClicks = workspaces.reduce((sum, item) => sum + item.week_clicks, 0);
  const syncedWorkspaces = workspaces.filter((item) => item.stats.total_joins !== null);
  const totalJoins = syncedWorkspaces.length
    ? syncedWorkspaces.reduce((sum, item) => sum + (item.stats.total_joins ?? 0), 0)
    : null;

  const adminById = new Map((adminRows ?? []).map((row) => [row.id, row]));
  const recent = (recentRows ?? []).map((row) => {
    const admin = row.admin_id ? adminById.get(row.admin_id) : null;
    return {
      created_at: row.created_at,
      country: row.country || null,
      device: row.device || "Unknown",
      referrer: row.referrer || null,
      workspace_id: row.admin_id ?? "primary",
      workspace_name: admin ? admin.display_name : "Primary page",
      workspace_username: admin ? admin.username : superUsername(env),
    };
  });

  return jsonResponse(request, env, {
    overview: {
      range_days: days,
      totals: {
        clicks: totalClicks,
        joins: totalJoins,
        joins_synced_count: syncedWorkspaces.length,
        workspaces: workspaces.length,
        active_workspaces: workspaces.filter((item) => item.is_public_active).length,
        payment_due_workspaces: workspaces.filter(
          (item) => item.kind === "admin" && item.is_payment_due,
        ).length,
        today_clicks: todayClicks,
        week_clicks: weekClicks,
        range_clicks: totalRange,
      },
      daily: normalizeDaily(dailyRows),
      hourly: normalizeHourly(hourlyRows),
      breakdowns: normalizeBreakdowns(breakdownRows),
      workspaces,
      recent,
      server_time: new Date().toISOString(),
      poll_after_seconds: 20,
    },
  });
}

async function handleWorkspaceDetail(
  request: Request,
  env: Env,
  db: Db,
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<Response> {
  const days = clampDays(body.days, 30);
  const workspaceIdRaw = typeof body.workspace_id === "string" ? body.workspace_id.trim() : "";
  if (workspaceIdRaw !== "primary" && !isUuid(workspaceIdRaw)) {
    return errorResponse(request, env, 400, "invalid_request", "Choose a workspace to inspect.");
  }
  const adminId = workspaceIdRaw === "primary" ? null : workspaceIdRaw;

  let admin: AdminRow | null = null;
  if (adminId) {
    const rows = await dbSelect<AdminRow[]>(
      db,
      "admins",
      `id=eq.${adminId}&select=id,username,display_name,telegram_chat_id,is_active,session_version,paid_until,monthly_fee_cents,currency,created_at,updated_at,last_login_at&limit=1`,
      fetchImpl,
    );
    admin = rows[0] ?? null;
    if (!admin) {
      return errorResponse(request, env, 404, "not_found", "That admin no longer exists.");
    }
  }

  const [statsRows, settingsRows, dailyRows, hourlyRows, breakdownRows, recentRows] = await Promise.all([
    adminId
      ? dbSelect<AdminWorkspaceRow[]>(
          db,
          "admin_workspaces",
          `admin_id=eq.${adminId}&select=admin_id,telegram_url,total_clicks,total_joins,joins_updated_at,updated_at&limit=1`,
          fetchImpl,
        )
      : dbSelect<StatsRow[]>(
          db,
          "stats",
          "id=eq.1&select=id,total_clicks,total_joins,joins_updated_at,updated_at&limit=1",
          fetchImpl,
        ),
    adminId
      ? Promise.resolve([] as SettingsRow[])
      : dbSelect<SettingsRow[]>(
          db,
          "app_settings",
          "id=eq.1&select=telegram_url,updated_at&limit=1",
          fetchImpl,
        ),
    dbRpc<DailyRow[]>(db, "get_workspace_daily_clicks", { p_admin_id: adminId, p_days: days }, fetchImpl),
    dbRpc<HourlyRow[]>(db, "get_workspace_hourly", { p_admin_id: adminId, p_days: days }, fetchImpl),
    dbRpc<BreakdownRow[]>(
      db,
      "get_workspace_breakdowns",
      { p_admin_id: adminId, p_days: days },
      fetchImpl,
    ),
    dbSelect<ClickEventRow[]>(
      db,
      "click_events",
      adminId
        ? `select=created_at,country,device,referrer&admin_id=eq.${adminId}&order=created_at.desc&limit=50`
        : "select=created_at,country,device,referrer&admin_id=is.null&order=created_at.desc&limit=50",
      fetchImpl,
    ),
  ]);

  const statsRow = (statsRows ?? [])[0];
  const stats = normalizeStats(statsRow);
  const daily = normalizeDaily(dailyRows);
  const rangeClicks = daily.reduce((sum, item) => sum + item.clicks, 0);
  const todayClicks = daily.length ? daily[daily.length - 1].clicks : 0;
  const weekClicks = daily.slice(-7).reduce((sum, item) => sum + item.clicks, 0);
  const peak = daily.reduce(
    (best, item) => (item.clicks > best.clicks ? item : best),
    { day: daily[0]?.day ?? "", clicks: 0 },
  );
  const activeDays = daily.filter((item) => item.clicks > 0).length;

  const effective = adminId
    ? resolveEffectiveTelegramUrl(null, (statsRow as AdminWorkspaceRow | undefined)?.telegram_url ?? null)
    : resolveEffectiveTelegramUrl(
        env.TELEGRAM_INVITE_URL,
        (settingsRows[0] as SettingsRow | undefined)?.telegram_url ?? null,
      );

  return jsonResponse(request, env, {
    detail: {
      range_days: days,
      workspace: {
        id: admin ? admin.id : "primary",
        kind: admin ? "admin" : "primary",
        role: admin ? "admin" : "super_admin",
        username: admin ? admin.username : superUsername(env),
        display_name: admin ? admin.display_name : "Primary page",
        is_active: admin ? admin.is_active : true,
        created_at: admin?.created_at ?? null,
        updated_at: admin?.updated_at ?? stats.updated_at,
        last_login_at: admin?.last_login_at ?? null,
        telegram_chat_id: admin?.telegram_chat_id ?? null,
        telegram_url: effective.url,
        is_placeholder: isPlaceholderTelegramUrl(effective.url),
        public_slug: admin?.username ?? null,
        paid_until: admin?.paid_until ?? null,
        monthly_fee_cents: admin ? adminFeeCents(admin) : 0,
        currency: admin ? adminCurrency(admin) : "USD",
        is_payment_due: admin ? isPaymentDue(admin.paid_until) : false,
        is_public_active: admin ? admin.is_active && !isPaymentDue(admin.paid_until) : true,
        stats,
        today_clicks: todayClicks,
        week_clicks: weekClicks,
        range_clicks: rangeClicks,
        share_pct: 0,
      },
      stats,
      daily,
      hourly: normalizeHourly(hourlyRows),
      breakdowns: normalizeBreakdowns(breakdownRows),
      recent: normalizeRecent(recentRows),
      totals: {
        range_clicks: rangeClicks,
        today_clicks: todayClicks,
        week_clicks: weekClicks,
        average_per_day: days > 0 ? Math.round((rangeClicks / days) * 10) / 10 : 0,
        peak_day: peak.day,
        peak_clicks: peak.clicks,
        active_days: activeDays,
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Super admin: manage admin accounts
// ---------------------------------------------------------------------------

async function handleCreateAdmin(
  request: Request,
  env: Env,
  db: Db,
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
  actor: Actor,
): Promise<Response> {
  const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  if (!USERNAME_RE.test(username)) {
    return errorResponse(
      request,
      env,
      422,
      "invalid_username",
      "Use 3 to 24 lowercase letters, numbers, hyphens or underscores, starting with a letter or number.",
    );
  }
  if (username === superUsername(env)) {
    return errorResponse(request, env, 409, "username_taken", "That username is reserved for the super admin.");
  }
  const displayName = validateDisplayName(body.display_name ?? username);
  if (!displayName) {
    return errorResponse(request, env, 422, "invalid_display_name", "Enter a display name up to 60 characters.");
  }
  const password = validatePassword(body.password);
  if (!password) {
    return errorResponse(request, env, 422, "invalid_password", "Use a password between 10 and 128 characters.");
  }
  const telegramUrl = normalizeTelegramUrl(body.telegram_url);
  if (!telegramUrl) {
    return errorResponse(
      request,
      env,
      422,
      "invalid_url",
      "Enter a valid Telegram link, such as https://t.me/your_channel or https://t.me/+inviteHash.",
    );
  }
  const chatIdResult = validateChatId(body.telegram_chat_id ?? null);
  if (!chatIdResult.ok) {
    return errorResponse(
      request,
      env,
      422,
      "invalid_chat_id",
      "Enter a numeric chat ID such as -1001234567890 or a public @channel username.",
    );
  }
  const paidUntilResult = validatePaidUntil(body.paid_until);
  if (!paidUntilResult.ok) {
    return errorResponse(
      request,
      env,
      422,
      "invalid_paid_until",
      "Enter a valid paid-until date (YYYY-MM-DD) or leave it empty.",
    );
  }
  const feeResult = validateMonthlyFeeCents(body.monthly_fee_cents);
  if (!feeResult.ok) {
    return errorResponse(
      request,
      env,
      422,
      "invalid_monthly_fee",
      "Enter a monthly fee between 0 and 1,000,000.",
    );
  }
  const currencyResult = validateCurrency(body.currency);
  if (!currencyResult.ok) {
    return errorResponse(
      request,
      env,
      422,
      "invalid_currency",
      "Use a three-letter currency code such as USD.",
    );
  }

  const passwordHash = await hashPassword(password);
  const now = new Date().toISOString();

  let created: AdminRow | undefined;
  try {
    const rows = await dbInsert<AdminRow[]>(
      db,
      "admins",
      {
        username,
        display_name: displayName,
        password_hash: passwordHash,
        telegram_chat_id: null,
        is_active: true,
        session_version: 1,
        paid_until: paidUntilResult.value,
        monthly_fee_cents: feeResult.value,
        currency: currencyResult.value,
        created_at: now,
        updated_at: now,
      },
      fetchImpl,
      "return=representation",
    );
    created = Array.isArray(rows) ? rows[0] : undefined;
  } catch (error) {
    if (error instanceof DbError && error.status === 409) {
      return errorResponse(request, env, 409, "username_taken", "That username is already in use.");
    }
    throw error;
  }
  if (!created?.id) {
    return errorResponse(request, env, 500, "server_error", "The admin account could not be created.");
  }

  const meta = await channelMetaPatch(telegramUrl, fetchImpl);
  try {
    await dbInsert(
      db,
      "admin_workspaces",
      { admin_id: created.id, telegram_url: telegramUrl, updated_at: now, ...meta },
      fetchImpl,
      "return=minimal",
    );
  } catch (error) {
    try {
      await dbDelete(db, "admins", `id=eq.${created.id}`, fetchImpl);
    } catch {
      // Best-effort cleanup; the admin row remains deletable from the Admins list.
    }
    throw error;
  }

  return jsonResponse(
    request,
    env,
    {
      admin: publicAdmin({
        ...created,
        telegram_chat_id: null,
        paid_until: paidUntilResult.value,
        monthly_fee_cents: feeResult.value,
        currency: currencyResult.value,
      }),
    },
    201,
  );
}

async function handleUpdateAdmin(
  request: Request,
  env: Env,
  db: Db,
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<Response> {
  const adminId = typeof body.admin_id === "string" ? body.admin_id : "";
  if (!isUuid(adminId)) {
    return errorResponse(request, env, 400, "invalid_request", "Choose an admin account to update.");
  }

  const rows = await dbSelect<AdminRow[]>(
    db,
    "admins",
    `id=eq.${adminId}&select=id,username,display_name,telegram_chat_id,is_active,session_version,paid_until,monthly_fee_cents,currency,created_at,updated_at,last_login_at&limit=1`,
    fetchImpl,
  );
  const existing = rows[0];
  if (!existing) {
    return errorResponse(request, env, 404, "not_found", "That admin no longer exists.");
  }

  const patch: Record<string, unknown> = {};
  if ("display_name" in body) {
    const displayName = validateDisplayName(body.display_name);
    if (!displayName) {
      return errorResponse(request, env, 422, "invalid_display_name", "Enter a display name up to 60 characters.");
    }
    patch.display_name = displayName;
  }
  if ("is_active" in body) {
    if (typeof body.is_active !== "boolean") {
      return errorResponse(request, env, 422, "invalid_request", "Active must be true or false.");
    }
    patch.is_active = body.is_active;
    if (!body.is_active) {
      patch.session_version = existing.session_version + 1;
    }
  }
  if ("paid_until" in body) {
    const paidUntilResult = validatePaidUntil(body.paid_until);
    if (!paidUntilResult.ok) {
      return errorResponse(
        request,
        env,
        422,
        "invalid_paid_until",
        "Enter a valid paid-until date (YYYY-MM-DD) or leave it empty.",
      );
    }
    patch.paid_until = paidUntilResult.value;
  }
  if ("monthly_fee_cents" in body) {
    const feeResult = validateMonthlyFeeCents(body.monthly_fee_cents);
    if (!feeResult.ok) {
      return errorResponse(
        request,
        env,
        422,
        "invalid_monthly_fee",
        "Enter a monthly fee between 0 and 1,000,000.",
      );
    }
    patch.monthly_fee_cents = feeResult.value;
  }
  if ("currency" in body) {
    const currencyResult = validateCurrency(body.currency);
    if (!currencyResult.ok) {
      return errorResponse(
        request,
        env,
        422,
        "invalid_currency",
        "Use a three-letter currency code such as USD.",
      );
    }
    patch.currency = currencyResult.value;
  }

  let workspaceUrl: string | null = null;
  if ("telegram_url" in body) {
    workspaceUrl = normalizeTelegramUrl(body.telegram_url);
    if (!workspaceUrl) {
      return errorResponse(
        request,
        env,
        422,
        "invalid_url",
        "Enter a valid Telegram link, such as https://t.me/your_channel or https://t.me/+inviteHash.",
      );
    }
  }

  if (Object.keys(patch).length === 0 && !workspaceUrl) {
    return errorResponse(request, env, 400, "invalid_request", "Nothing to update.");
  }

  const now = new Date().toISOString();
  if (Object.keys(patch).length > 0) {
    patch.updated_at = now;
    await dbUpdate(db, "admins", `id=eq.${adminId}`, patch, fetchImpl);
  }
  if (workspaceUrl) {
    const meta = await channelMetaPatch(workspaceUrl, fetchImpl);
    const updated = await dbUpdate<AdminWorkspaceRow[]>(
      db,
      "admin_workspaces",
      `admin_id=eq.${adminId}`,
      { telegram_url: workspaceUrl, updated_at: now, ...meta },
      fetchImpl,
    );
    if (!updated || updated.length === 0) {
      await dbInsert(
        db,
        "admin_workspaces",
        { admin_id: adminId, telegram_url: workspaceUrl, updated_at: now, ...meta },
        fetchImpl,
        "return=minimal",
      );
    }
  }

  return jsonResponse(request, env, {
    ok: true,
    admin: publicAdmin({
      ...existing,
      ...(patch.display_name !== undefined ? { display_name: patch.display_name as string } : {}),
      ...(patch.is_active !== undefined ? { is_active: patch.is_active as boolean } : {}),
      ...(patch.paid_until !== undefined ? { paid_until: patch.paid_until as string | null } : {}),
      ...(patch.monthly_fee_cents !== undefined
        ? { monthly_fee_cents: patch.monthly_fee_cents as number }
        : {}),
      ...(patch.currency !== undefined ? { currency: patch.currency as string } : {}),
      updated_at: now,
    }),
  });
}

async function handleResetAdminPassword(
  request: Request,
  env: Env,
  db: Db,
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<Response> {
  const adminId = typeof body.admin_id === "string" ? body.admin_id : "";
  if (!isUuid(adminId)) {
    return errorResponse(request, env, 400, "invalid_request", "Choose an admin account.");
  }
  const password = validatePassword(body.password);
  if (!password) {
    return errorResponse(request, env, 422, "invalid_password", "Use a password between 10 and 128 characters.");
  }
  const rows = await dbSelect<AdminRow[]>(
    db,
    "admins",
    `id=eq.${adminId}&select=id,username,session_version&limit=1`,
    fetchImpl,
  );
  const existing = rows[0];
  if (!existing) {
    return errorResponse(request, env, 404, "not_found", "That admin no longer exists.");
  }
  const passwordHash = await hashPassword(password);
  const now = new Date().toISOString();
  await dbUpdate(
    db,
    "admins",
    `id=eq.${adminId}`,
    {
      password_hash: passwordHash,
      session_version: existing.session_version + 1,
      updated_at: now,
    },
    fetchImpl,
  );
  return jsonResponse(request, env, { ok: true });
}

async function handleDeleteAdmin(
  request: Request,
  env: Env,
  db: Db,
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<Response> {
  const adminId = typeof body.admin_id === "string" ? body.admin_id : "";
  if (!isUuid(adminId)) {
    return errorResponse(request, env, 400, "invalid_request", "Choose an admin account to delete.");
  }
  const confirm = typeof body.confirm_username === "string" ? body.confirm_username.trim() : "";
  const rows = await dbSelect<Pick<AdminRow, "id" | "username">[]>(
    db,
    "admins",
    `id=eq.${adminId}&select=id,username&limit=1`,
    fetchImpl,
  );
  const existing = rows[0];
  if (!existing) {
    return errorResponse(request, env, 404, "not_found", "That admin no longer exists.");
  }
  if (confirm !== existing.username) {
    return errorResponse(
      request,
      env,
      400,
      "confirm_mismatch",
      `Type ${existing.username} exactly to confirm deletion.`,
    );
  }
  await dbDelete(db, "admins", `id=eq.${adminId}`, fetchImpl);
  return jsonResponse(request, env, { ok: true });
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

    let actor: Actor;
    if (session.role === "super_admin") {
      if (session.username.toLowerCase() !== superUsername(env)) {
        return errorResponse(request, env, 401, "unauthorized", "Your session is no longer valid. Sign in again.");
      }
      actor = {
        role: "super_admin",
        username: superUsername(env),
        displayName: superDisplayName(env),
        admin: null,
      };
    } else {
      const rows = await dbSelect<AdminRow[]>(
        db,
        "admins",
        `id=eq.${session.adminId}&select=id,username,display_name,telegram_chat_id,is_active,session_version,paid_until,monthly_fee_cents,currency,created_at,updated_at,last_login_at&limit=1`,
        fetchImpl,
      );
      const admin = rows[0];
      if (!admin || !admin.is_active || admin.session_version !== session.sv) {
        return errorResponse(request, env, 401, "unauthorized", "Your account is no longer active. Sign in again.");
      }
      actor = {
        role: "admin",
        username: admin.username,
        displayName: admin.display_name,
        admin,
      };
    }

    const days = clampDays(body.days, 14);

    switch (action) {
      case "overview":
        return await buildOverview(request, env, db, fetchImpl, actor, days);
      case "update-link":
        return await handleUpdateLink(request, env, db, body, fetchImpl, actor, days);
      case "sync-telegram":
        return await handleSyncTelegram(request, env, db, fetchImpl, actor);
      case "super-overview":
        if (actor.role !== "super_admin") {
          return errorResponse(request, env, 403, "forbidden", "Only the super admin can view all workspaces.");
        }
        return await handleSuperOverview(request, env, db, body, fetchImpl);
      case "super-workspace-detail":
        if (actor.role !== "super_admin") {
          return errorResponse(request, env, 403, "forbidden", "Only the super admin can view workspace details.");
        }
        return await handleWorkspaceDetail(request, env, db, body, fetchImpl);
      case "create-admin":
        if (actor.role !== "super_admin") {
          return errorResponse(request, env, 403, "forbidden", "Only the super admin can create admins.");
        }
        return await handleCreateAdmin(request, env, db, body, fetchImpl, actor);
      case "update-admin":
        if (actor.role !== "super_admin") {
          return errorResponse(request, env, 403, "forbidden", "Only the super admin can update admins.");
        }
        return await handleUpdateAdmin(request, env, db, body, fetchImpl);
      case "reset-admin-password":
        if (actor.role !== "super_admin") {
          return errorResponse(request, env, 403, "forbidden", "Only the super admin can reset passwords.");
        }
        return await handleResetAdminPassword(request, env, db, body, fetchImpl);
      case "delete-admin":
        if (actor.role !== "super_admin") {
          return errorResponse(request, env, 403, "forbidden", "Only the super admin can delete admins.");
        }
        return await handleDeleteAdmin(request, env, db, body, fetchImpl);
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
