import { sha256Hex } from "../_shared/auth.ts";
import { dbFromEnv, dbRpc, dbSelect, dbUpdate } from "../_shared/db.ts";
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
  fetchTelegramChannelInfo,
  normalizeTelegramUrl,
  referrerHost,
  resolveEffectiveTelegramUrl,
} from "../_shared/telegram.ts";

const RATE_LIMIT_CLICKS = 30;
const RATE_LIMIT_WINDOW_SECONDS = 60;
const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,23}$/;

type AdminRow = { id: string; is_active: boolean; paid_until: string | null; telegram_chat_id: string | null };
type SettingsRow = {
  telegram_url: string;
  channel_title: string | null;
  channel_description: string | null;
  channel_photo_url: string | null;
  channel_meta_url: string | null;
  channel_meta_at: string | null;
};
type AdminWorkspaceRow = {
  telegram_url: string;
  channel_title: string | null;
  channel_description: string | null;
  channel_photo_url: string | null;
  channel_meta_url: string | null;
  channel_meta_at: string | null;
};
type IdentityTarget = { kind: "primary" } | { kind: "admin"; adminId: string };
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
  const preview = body.preview === true;

  const db = dbFromEnv(env);

  const resolveIdentity = async (
    url: string,
    cached: Pick<
      SettingsRow,
      "channel_title" | "channel_description" | "channel_photo_url" | "channel_meta_url" | "channel_meta_at"
    > | null,
    target: IdentityTarget,
    privateChatId: string | null = null,
  ): Promise<{ title: string | null; description: string | null; photoUrl: string | null }> => {
    const hasCachedIdentity = Boolean(
      cached?.channel_title || cached?.channel_description || cached?.channel_photo_url,
    );
    if (cached?.channel_meta_url === url && hasCachedIdentity) {
      const age = cached.channel_meta_at ? Date.now() - Date.parse(cached.channel_meta_at) : Number.POSITIVE_INFINITY;
      if (Number.isFinite(age) && age >= 0 && age < 24 * 60 * 60 * 1000) {
        // Serve saved metadata immediately for both public and private links.
        // Only call Telegram's live API when the cache is missing or stale.
        return {
          title: cached.channel_title,
          description: cached.channel_description,
          photoUrl: cached.channel_photo_url,
        };
      }
    }

    const fresh = await fetchTelegramChannelInfo(url, fetchImpl, {
      chatId: privateChatId,
      botToken: env.TELEGRAM_BOT_TOKEN?.trim() || null,
      photoProxyBaseUrl: env.SUPABASE_URL ? `${env.SUPABASE_URL}/functions/v1/telegram-photo` : null,
    });
    if (db) {
      const patch = {
        channel_title: fresh.title,
        channel_description: fresh.description,
        channel_photo_url: fresh.photoUrl,
        channel_meta_url: url,
        channel_meta_at: new Date().toISOString(),
      };
      try {
        if (target.kind === "admin") {
          await dbUpdate(db, "admin_workspaces", `admin_id=eq.${target.adminId}`, patch, fetchImpl);
        } else {
          await dbUpdate(db, "app_settings", "id=eq.1", patch, fetchImpl);
        }
      } catch (error) {
        console.error("track-click failed to cache channel metadata", error instanceof Error ? error.message : "unknown");
      }
    }
    return { title: fresh.title, description: fresh.description, photoUrl: fresh.photoUrl };
  };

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
    const fallback = normalizeTelegramUrl(resolveEffectiveTelegramUrl(env.TELEGRAM_INVITE_URL, null).url) ?? "https://t.me/your_channel";
    if (!adminSlug || !db) {
      return jsonResponse(request, env, {
        url: fallback,
        tracked: false,
        clicks: null,
        title: null,
        description: null,
        photoUrl: null,
      });
    }

    let adminId: string | null = null;
    let storedUrl: string | null = null;
    let cached: AdminWorkspaceRow | null = null;
    let privateChatId: string | null = null;
    try {
      const admins = await dbSelect<AdminRow[]>(
        db,
        "admins",
        `username=eq.${encodeURIComponent(adminSlug)}&is_active=eq.true&select=id,is_active,paid_until,telegram_chat_id&limit=1`,
        fetchImpl,
      );
      const admin = admins[0];
      adminId = admin?.is_active && !isPaymentDue(admin.paid_until) ? admin.id : null;
      privateChatId = admin?.telegram_chat_id ?? null;
      if (adminId) {
        const workspaces = await dbSelect<AdminWorkspaceRow[]>(
          db,
          "admin_workspaces",
          `admin_id=eq.${adminId}&select=telegram_url,channel_title,channel_description,channel_photo_url,channel_meta_url,channel_meta_at&limit=1`,
          fetchImpl,
        );
        cached = workspaces[0] ?? null;
        storedUrl = cached?.telegram_url ?? null;
      }
    } catch (error) {
      console.error("track-click failed to resolve admin workspace", error instanceof Error ? error.message : "unknown");
    }

    if (!adminId) {
      return jsonResponse(request, env, {
        url: fallback,
        tracked: false,
        clicks: null,
        title: null,
        description: null,
        photoUrl: null,
      });
    }

    const target: IdentityTarget = { kind: "admin", adminId };
    const url = normalizeTelegramUrl(resolveEffectiveTelegramUrl(undefined, storedUrl).url) ?? fallback;
    if (preview) {
      const identity = await resolveIdentity(url, cached, target, privateChatId);
      return jsonResponse(request, env, {
        url,
        tracked: false,
        clicks: null,
        title: identity.title,
        description: identity.description,
        photoUrl: identity.photoUrl,
      });
    }

    const countedUrl = await recordClick("admin", adminId, storedUrl, undefined);
    const identity = await resolveIdentity(countedUrl, cached, target, privateChatId);
    return jsonResponse(request, env, {
      url: countedUrl,
      tracked,
      clicks,
      title: identity.title,
      description: identity.description,
      photoUrl: identity.photoUrl,
    });
  }

  let storedUrl: string | null = null;
  let cached: SettingsRow | null = null;
  if (db) {
    try {
      const rows = await dbSelect<SettingsRow[]>(
        db,
        "app_settings",
        "id=eq.1&select=telegram_url,channel_title,channel_description,channel_photo_url,channel_meta_url,channel_meta_at&limit=1",
        fetchImpl,
      );
      cached = rows[0] ?? null;
      storedUrl = cached?.telegram_url ?? null;
    } catch {
      // Fall back to the environment URL if settings cannot be read.
    }
  }

  const target: IdentityTarget = { kind: "primary" };
  const url = normalizeTelegramUrl(resolveEffectiveTelegramUrl(env.TELEGRAM_INVITE_URL, storedUrl).url) ?? "https://t.me/your_channel";
  if (preview) {
    const identity = await resolveIdentity(url, cached, target);
    return jsonResponse(request, env, {
      url,
      tracked: false,
      clicks: null,
      title: identity.title,
      description: identity.description,
      photoUrl: identity.photoUrl,
    });
  }

  const countedUrl = await recordClick("primary", null, storedUrl, env.TELEGRAM_INVITE_URL);
  const identity = await resolveIdentity(countedUrl, cached, target);
  return jsonResponse(request, env, {
    url: countedUrl,
    tracked,
    clicks,
    title: identity.title,
    description: identity.description,
    photoUrl: identity.photoUrl,
  });
}

if (typeof Deno !== "undefined") {
  Deno.serve((request) => handleTrackClick(request, Deno.env.toObject()));
}
