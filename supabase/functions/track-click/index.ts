import { sha256Hex } from "../_shared/auth.ts";
import { dbFromEnv, dbRpc, dbSelect } from "../_shared/db.ts";
import {
  clientCountry,
  clientIp,
  errorResponse,
  jsonResponse,
  preflightResponse,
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

type SettingsRow = { telegram_url: string };
type ClickResultRow = { counted: boolean; click_total: number | string };

/**
 * Public endpoint used by the landing page.
 * It always answers 200 with a Telegram destination when possible, so a
 * database hiccup can never trap a visitor on the landing page.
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

  const db = dbFromEnv(env);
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

  const effective = resolveEffectiveTelegramUrl(env.TELEGRAM_INVITE_URL, storedUrl);
  let tracked = false;
  let clicks: number | null = null;

  if (db) {
    try {
      const ip = clientIp(request);
      const salt = env.IP_HASH_SALT || env.SUPABASE_SERVICE_ROLE_KEY || "telegram-join-local-salt";
      const utcDay = new Date().toISOString().slice(0, 10);
      // Rotating daily salt: useful for short-lived rate limits, not long-term tracking.
      const ipHash = await sha256Hex(`${salt}:click:${utcDay}:${ip}`);

      const rows = await dbRpc<ClickResultRow[]>(
        db,
        "record_click",
        {
          p_ip_hash: ipHash,
          p_referrer: referrerHost(request.headers.get("referer")),
          p_country: clientCountry(request),
          p_device: describeDevice(request.headers.get("user-agent")),
          p_limit: RATE_LIMIT_CLICKS,
          p_window_seconds: RATE_LIMIT_WINDOW_SECONDS,
        },
        fetchImpl,
      );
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

  const url = normalizeTelegramUrl(effective.url) ?? "https://t.me/your_channel";
  return jsonResponse(request, env, { url, tracked, clicks });
}

if (typeof Deno !== "undefined") {
  Deno.serve((request) => handleTrackClick(request, Deno.env.toObject()));
}
