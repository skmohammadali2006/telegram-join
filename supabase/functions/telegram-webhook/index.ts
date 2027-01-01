import { constantTimeEqualStrings } from "../_shared/auth.ts";
import { dbFromEnv, dbSelect, dbUpdate } from "../_shared/db.ts";
import { jsonResponse, type Env, type FetchLike } from "../_shared/http.ts";
import {
  fetchTelegramMemberCount,
  matchesTrackedChat,
  resolveEffectiveTelegramUrl,
  resolveTelegramChatId,
} from "../_shared/telegram.ts";

type TelegramChat = { id?: number | string; username?: string };
type TelegramUpdate = {
  update_id?: number;
  chat_member?: { chat?: TelegramChat };
  my_chat_member?: { chat?: TelegramChat };
};

type SettingsRow = { telegram_url: string };

function plainJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * Telegram Bot API webhook. Configure it with:
 *   pnpm set-webhook
 * which registers the secret token and subscribes to `chat_member` updates.
 * Whenever someone joins or leaves the tracked chat, the live member count is
 * refreshed in `stats`, and the admin dashboard receives it over Realtime.
 */
export async function handleTelegramWebhook(
  request: Request,
  env: Env,
  fetchImpl: FetchLike = fetch,
): Promise<Response> {
  if (request.method !== "POST") return plainJson({ ok: false, error: "method_not_allowed" }, 405);

  const secret = (env.TELEGRAM_WEBHOOK_SECRET ?? "").trim();
  if (!secret) return plainJson({ ok: false, error: "not_configured" }, 503);

  const provided = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!(await constantTimeEqualStrings(provided, secret))) {
    return plainJson({ ok: false, error: "unauthorized" }, 401);
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return plainJson({ ok: true, ignored: true });
  }

  try {
    const db = dbFromEnv(env);
    const botToken = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
    const chat = update.chat_member?.chat ?? update.my_chat_member?.chat;
    if (!db || !botToken || !chat) return plainJson({ ok: true, ignored: true });

    let storedUrl: string | null = null;
    try {
      const rows = await dbSelect<SettingsRow[]>(
        db,
        "app_settings",
        "id=eq.1&select=telegram_url&limit=1",
        fetchImpl,
      );
      storedUrl = rows[0]?.telegram_url ?? null;
    } catch {
      // Environment URL is a valid fallback.
    }

    const effective = resolveEffectiveTelegramUrl(env.TELEGRAM_INVITE_URL, storedUrl);
    const trackedChatId = resolveTelegramChatId(env.TELEGRAM_CHAT_ID, effective.url);
    if (!trackedChatId || !matchesTrackedChat(trackedChatId, chat)) {
      return plainJson({ ok: true, ignored: true });
    }

    const result = await fetchTelegramMemberCount(botToken, trackedChatId, fetchImpl);
    if (!result.ok) {
      console.error("telegram webhook member refresh failed", result.description);
      return plainJson({ ok: true, synced: false });
    }

    const now = new Date().toISOString();
    await dbUpdate(
      db,
      "stats",
      "id=eq.1",
      { total_joins: result.count, joins_updated_at: now, updated_at: now },
      fetchImpl,
    );
    return plainJson({ ok: true, synced: true });
  } catch (error) {
    // Always acknowledge valid updates so Telegram does not retry in a loop.
    // The admin can still press "Sync now" at any time.
    console.error("telegram webhook error", error instanceof Error ? error.message : "unknown");
    return plainJson({ ok: true, synced: false });
  }
}

if (typeof Deno !== "undefined") {
  Deno.serve((request) => handleTelegramWebhook(request, Deno.env.toObject()));
}
