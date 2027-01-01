export const PLACEHOLDER_TELEGRAM_URL = "https://t.me/your_channel";

const TELEGRAM_HOSTS = new Set(["t.me", "telegram.me", "telegram.dog"]);

/**
 * Normalize a user-supplied Telegram destination to an https://t.me/... URL.
 * Accepts "t.me/name" shorthand and upgrades http:// to https://.
 * Returns null for anything that is not a Telegram link.
 */
export function normalizeTelegramUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let input = raw.trim();
  if (!input || input.length > 500) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(input)) input = `https://${input}`;

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!TELEGRAM_HOSTS.has(host)) return null;

  // Collapse leading slashes in the path (e.g. https://t.me//name) and trim a
  // trailing slash, then require at least one path segment.
  const path = url.pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!path) return null;

  return `https://t.me/${path}${url.search}`;
}

export function isPlaceholderTelegramUrl(url: string | null | undefined): boolean {
  if (!url) return true;
  const normalized = normalizeTelegramUrl(url);
  return !normalized || normalized.toLowerCase() === PLACEHOLDER_TELEGRAM_URL;
}

/**
 * Choose the effective destination: a custom value saved in the dashboard
 * wins, then the deployment secret, then whatever placeholder is available.
 */
export function resolveEffectiveTelegramUrl(
  envUrl: string | undefined,
  storedUrl: string | null | undefined,
): { url: string; source: "dashboard" | "environment" | "placeholder" } {
  const stored = normalizeTelegramUrl(storedUrl);
  const fromEnv = normalizeTelegramUrl(envUrl);

  if (stored && !isPlaceholderTelegramUrl(stored)) {
    return { url: stored, source: "dashboard" };
  }
  if (fromEnv && !isPlaceholderTelegramUrl(fromEnv)) {
    return { url: fromEnv, source: "environment" };
  }
  return { url: stored ?? fromEnv ?? PLACEHOLDER_TELEGRAM_URL, source: "placeholder" };
}

/**
 * Resolve which chat `getChatMemberCount` should query.
 * An explicit TELEGRAM_CHAT_ID wins. Otherwise a public @username is derived
 * from the destination; private invite links need an explicit chat id.
 */
export function resolveTelegramChatId(
  configuredChatId: string | undefined,
  telegramUrl: string | undefined,
): string | null {
  const configured = (configuredChatId ?? "").trim();
  if (configured) return configured;

  const normalized = normalizeTelegramUrl(telegramUrl);
  if (!normalized) return null;

  const path = new URL(normalized).pathname.replace(/^\/+/, "");
  const first = path.split("/")[0] ?? "";
  if (!first) return null;
  if (first.startsWith("+") || first === "joinchat" || first === "c" || first === "s") return null;
  if (!/^[A-Za-z][A-Za-z0-9_]{3,}$/.test(first)) return null;
  return `@${first}`;
}

/** Does a Telegram update's chat object refer to the tracked chat? */
export function matchesTrackedChat(
  trackedChatId: string,
  chat: { id?: number | string; username?: string } | undefined | null,
): boolean {
  if (!chat) return false;
  if (trackedChatId.startsWith("@")) {
    return (chat.username ?? "").toLowerCase() === trackedChatId.slice(1).toLowerCase();
  }
  return chat.id !== undefined && String(chat.id) === trackedChatId;
}

export type ChannelInfo = {
  title: string | null;
  description: string | null;
  photoUrl: string | null;
};

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&#39;/gi, "'")
    .replace(/&apos;/gi, "'");
}

function safeTelegramPhotoUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase();
    if (!/^cdn[0-9]+\.telesco\.pe$/.test(host)) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Fetch public Telegram channel identity for a public t.me/username URL. */
export async function fetchTelegramChannelInfo(
  telegramUrl: string,
  fetchImpl: FetchLike = fetch,
  privateChat?: { chatId: string | null; botToken: string | null; photoProxyBaseUrl?: string | null },
): Promise<ChannelInfo> {
  const normalized = normalizeTelegramUrl(telegramUrl);
  if (!normalized) return { title: null, description: null, photoUrl: null };

  const url = new URL(normalized);
  const username = url.pathname.replace(/^\/+/, "").split("/")[0] ?? "";
  const isPrivateInvite = username.startsWith("+") || username === "joinchat";
  if (isPrivateInvite && privateChat?.chatId && privateChat.botToken) {
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${privateChat.botToken}/getChat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: privateChat.chatId }),
        signal: AbortSignal.timeout(7000),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        result?: { title?: unknown; description?: unknown; photo?: { big_file_id?: unknown; small_file_id?: unknown } };
      } | null;
      if (response.ok && payload?.ok && payload.result) {
        const title = typeof payload.result.title === "string" ? payload.result.title.trim().slice(0, 120) : null;
        const description = typeof payload.result.description === "string" ? payload.result.description.trim().slice(0, 280) || null : null;
        const fileId = typeof payload.result.photo?.big_file_id === "string"
          ? payload.result.photo.big_file_id
          : typeof payload.result.photo?.small_file_id === "string" ? payload.result.photo.small_file_id : null;
        const photoUrl = fileId && privateChat.photoProxyBaseUrl
          ? `${privateChat.photoProxyBaseUrl}?file_id=${encodeURIComponent(fileId)}`
          : null;
        return { title, description, photoUrl };
      }
    } catch {
      return { title: null, description: null, photoUrl: null };
    }
    return { title: null, description: null, photoUrl: null };
  }
  if (!username || isPrivateInvite || username === "c" || username === "s") {
    return { title: null, description: null, photoUrl: null };
  }
  if (!/^[A-Za-z][A-Za-z0-9_]{3,}$/i.test(username)) {
    return { title: null, description: null, photoUrl: null };
  }

  try {
    const response = await fetchImpl(`https://t.me/${encodeURIComponent(username)}`, {
      headers: { "User-Agent": "TelegramJoinPublicPreview/1.0" },
      signal: AbortSignal.timeout(5000),
      redirect: "follow",
    });
    if (!response.ok) return { title: null, description: null, photoUrl: null };
    const html = await response.text();

    const ogTitleMatch = /<meta\s[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(html);
    const titleMatch = /<div\s[^>]*class=["'][^"']*tgme_page_title[^"']*["'][^>]*>\s*<span[^>]*>(.*?)<\/span>/is.exec(html);
    const ogImageMatch = /<meta\s[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(html);
    const photoMatch = /<img\s[^>]*class=["'][^"']*tgme_page_photo_image[^"']*["'][^>]*src=["']([^"']+)["'][^>]*>/i.exec(html);
    const descriptionMatch = /<div\s[^>]*class=["'][^"']*tgme_page_description[^"']*["'][^>]*>(.*?)<\/div>/is.exec(html);
    const ogDescriptionMatch = /<meta\s[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(html);

    let title = ogTitleMatch?.[1] ? decodeHtmlEntities(ogTitleMatch[1].trim()) : null;
    if (titleMatch?.[1]) {
      title = decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()) || title;
    }
    if (title && /^Telegram:\s*Contact\s*@/i.test(title)) title = null;

    let description = descriptionMatch?.[1]
      ? decodeHtmlEntities(
          descriptionMatch[1]
            .replace(/<br\s*\/?>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
        )
      : null;
    if (!description && ogDescriptionMatch?.[1]) {
      const ogDescription = decodeHtmlEntities(ogDescriptionMatch[1].trim());
      if (!/^You can view and join @[A-Za-z0-9_]+ right away\.?$/i.test(ogDescription)) {
        description = ogDescription;
      }
    }

    const photoRaw = photoMatch?.[1] ?? ogImageMatch?.[1] ?? null;
    const photoUrl = safeTelegramPhotoUrl(photoRaw);
    if (title) title = title.slice(0, 120);
    if (description) description = description.slice(0, 280).trim() || null;
    return { title, description, photoUrl };
  } catch {
    return { title: null, description: null, photoUrl: null };
  }
}

export type MemberCountResult =
  | { ok: true; count: number }
  | { ok: false; description: string };

/** Resolve the configured bot's public username via getMe. The token is never returned or logged. */
export async function fetchTelegramBotUsername(
  botToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const token = botToken.trim();
  if (!token) return null;

  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/getMe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(5000),
    });
    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; result?: { username?: unknown } }
      | null;
    const username = payload?.result?.username;
    if (!response.ok || !payload?.ok || typeof username !== "string") return null;
    const clean = username.trim().replace(/^@/, "");
    return /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(clean) ? clean : null;
  } catch {
    return null;
  }
}

/** Call Telegram's getChatMemberCount. The bot token is never returned or logged. */
export async function fetchTelegramMemberCount(
  botToken: string,
  chatId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MemberCountResult> {
  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/getChatMemberCount`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId }),
      signal: AbortSignal.timeout(8000),
    });
    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; result?: unknown; description?: string }
      | null;
    if (!response.ok || !payload?.ok) {
      return {
        ok: false,
        description: typeof payload?.description === "string" ? payload.description : `http_${response.status}`,
      };
    }
    if (typeof payload.result !== "number" || !Number.isFinite(payload.result) || payload.result < 0) {
      return { ok: false, description: "invalid_member_count" };
    }
    return { ok: true, count: Math.trunc(payload.result) };
  } catch {
    return { ok: false, description: "telegram_request_failed" };
  }
}

/** Short, human-friendly device label derived from a User-Agent string. */
export function describeDevice(userAgent: string | null | undefined): string {
  const ua = (userAgent ?? "").toLowerCase();
  if (!ua) return "Unknown";
  const bot = /bot|crawler|spider|preview|facebookexternalhit|slackbot|whatsapp|telegrambot/.test(ua);
  if (bot) return "Bot / preview";

  let os = "Desktop";
  if (/iphone|ipod/.test(ua)) os = "iPhone";
  else if (/ipad/.test(ua)) os = "iPad";
  else if (/android/.test(ua)) os = "Android";
  else if (/windows/.test(ua)) os = "Windows";
  else if (/macintosh|mac os x/.test(ua)) os = "macOS";
  else if (/cros/.test(ua)) os = "ChromeOS";
  else if (/linux/.test(ua)) os = "Linux";

  let browser = "Browser";
  // Order matters: Edge and Opera also contain "chrome"; Chrome contains "safari".
  if (/edg\//.test(ua)) browser = "Edge";
  else if (/opr\/|opera/.test(ua)) browser = "Opera";
  else if (/firefox\/|fxios\//.test(ua)) browser = "Firefox";
  else if (/chrome\/|crios\//.test(ua)) browser = "Chrome";
  else if (/safari\//.test(ua)) browser = "Safari";

  return `${os} · ${browser}`;
}

/** Reduce a Referer header to a bare hostname (no paths or query strings). */
export function referrerHost(referer: string | null | undefined): string | null {
  if (!referer) return null;
  try {
    const host = new URL(referer).hostname.toLowerCase().replace(/^www\./, "");
    return host ? host.slice(0, 120) : null;
  } catch {
    return null;
  }
}
