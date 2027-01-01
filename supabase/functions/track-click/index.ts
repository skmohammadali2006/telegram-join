import { sha256Hex } from "../_shared/auth.ts";
import { dbFromEnv, dbRpc, dbSelect } from "../_shared/db.ts";
import { isPaymentDue } from "../_shared/payments.ts";
import {
  clientCountry,
  clientIp,
  errorResponse,
  jsonResponse,
  preflightResponse,
  readJsonObject,
  type Env,
  type FetchLike,
} from "../_shared/http.ts";
import {
  describeDevice,
  normalizeTelegramUrl,
  referrerHost,
  resolveEffectiveTelegramUrl,
} from "../_shared/telegram.ts";

const RATE_LIMIT_CLICKS = 30;
const RATE_LIMIT_WINDOW_SECONDS = 60;
const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,23}$/;

type SettingsRow = { telegram_url: string };
type AdminRow = { id: string; is_active: boolean; paid_until: string | null };
type AdminWorkspaceRow = { telegram_url: string };
type ClickResultRow = { counted: boolean; click_total: number | string };

/**
 * Public endpoint used by the landing page.
 * It always answers 200 with a Telegram destination when possible, so a
 * database hiccup can never trap a visitor on the landing page.
 *
 * A `?admin=<username>` landing link sends `{ "admin": "<username>" }`; those
 * clicks are counted against that admin's workspace instead of the primary
 * page. An unknown, paused or payment-overdue admin never redirects into, or
 * counts against, another workspace.
 */
export async function handleTrackClick(
  request: Request,
  env: Env,
  fetchImpl: FetchLike = fetch,
): Promise<Response> {
  if (request.method === "OPTIONS") return preflightResponse(request, env);
  if (request.method !== "POST") {
    return errorResponse(request, env, 405, "method_not_allowed", "Use POST.", {}, { Allow: "POST, OPTIONS" });
  }

  const body = (await readJsonObject(request)) ?? {};
  const rawAdmin = typeof body.admin === "string" ? body.admin.trim().toLowerCase() : "";
  const adminSlug = USERNAME_RE.test(rawAdmin) ? rawAdmin : "";
  const wantsAdmin = Boolean(rawAdmin);

  const db = dbFromEnv(env);
  let tracked = false;
  let clicks: number | null = null;

  const recordClick = async (
    mode: "primary" | "admin",
    adminId: string | null,
    storedUrl: string | null,
    effectiveEnvUrl: string | undefined,
  ): Promise<string> => {
    const effective = resolveEffectiveTelegramUrl(effectiveEnvUrl, storedUrl);
    if (db) {
      try {
        const ip = clientIp(request);
        const salt = env.IP_HASH_SALT || env.SUPABASE_SERVICE_ROLE_KEY || "telegram-join-local-salt";
        const utcDay = new Date().toISOString().slice(0, 10);
        // Rotating daily salt: useful for short-lived rate limits, not long-term tracking.
        const ipHash = await sha256Hex(`${salt}:click:${utcDay}:${ip}`);
        const args = {
          p_ip_hash: ipHash,
          p_referrer: referrerHost(request.headers.get("referer")),
          p_country: clientCountry(request),
          p_device: describeDevice(request.headers.get("user-agent")),
          p_limit: RATE_LIMIT_CLICKS,
          p_window_seconds: RATE_LIMIT_WINDOW_SECONDS,
        };
        const rows =
          mode === "admin" && adminId
            ? await dbRpc<ClickResultRow[]>(db, "record_admin_click", { p_admin_id: adminId, ...args }, fetchImpl)
            : await dbRpc<ClickResultRow[]>(db, "record_click", args, fetchImpl);
        const row = rows[0];
        if (row) {
          tracked = Boolean(row.counted);
          const total = Number(row.click_total);
          clicks = Number.isFinite(total) ? total : null;
        }
      } catch (error) {
        console.error("track-click failed to record click", error instanceof Error ? error.message : "unknown");
      }
    }
    return normalizeTelegramUrl(effective.url) ?? "https://t.me/your_channel";
  };

  if (wantsAdmin) {
    // A workspace link must resolve to an active admin before anything is counted.
    if (!adminSlug || !db) {
      return jsonResponse(request, env, {
        url: normalizeTelegramUrl(resolveEffectiveTelegramUrl(env.TELEGRAM_INVITE_URL, null).url) ?? "https://t.me/your_channel",
        tracked: false,
        clicks: null,
      });
    }

    let adminId: string | null = null;
    let storedUrl: string | null = null;
    try {
      const admins = await dbSelect<AdminRow[]>(
        db,
        "admins",
        `username=eq.${encodeURIComponent(adminSlug)}&is_active=eq.true&select=id,is_active,paid_until&limit=1`,
        fetchImpl,
      );
      const admin = admins[0];
      adminId = admin?.is_active && !isPaymentDue(admin.paid_until) ? admin.id : null;
      if (adminId) {
        const workspaces = await dbSelect<AdminWorkspaceRow[]>(
          db,
          "admin_workspaces",
          `admin_id=eq.${adminId}&select=telegram_url&limit=1`,
          fetchImpl,
        );
        storedUrl = workspaces[0]?.telegram_url ?? null;
      }
    } catch (error) {
      console.error(
        "track-click failed to resolve admin workspace",
        error instanceof Error ? error.message : "unknown",
      );
    }

    if (!adminId) {
      return jsonResponse(request, env, {
        url: normalizeTelegramUrl(resolveEffectiveTelegramUrl(env.TELEGRAM_INVITE_URL, null).url) ?? "https://t.me/your_channel",
        tracked: false,
        clicks: null,
      });
    }

    const url = await recordClick("admin", adminId, storedUrl, undefined);
    return jsonResponse(request, env, { url, tracked, clicks });
  }

  let storedUrl: string | null = null;
  if (db) {
    try {
      const rows = await dbSelect<SettingsRow[]>(
        db,
        "app_settings",
        "id=eq.1&select=telegram_url&limit=1",
        fetchImpl,
      );
      storedUrl = rows[0]?.telegram_url ?? null;
    } catch {
      // Fall back to the environment URL if settings cannot be read.
    }
  }

  const url = await recordClick("primary", null, storedUrl, env.TELEGRAM_INVITE_URL);
  return jsonResponse(request, env, { url, tracked, clicks });
}

if (typeof Deno !== "undefined") {
  Deno.serve((request) => handleTrackClick(request, Deno.env.toObject()));
}
