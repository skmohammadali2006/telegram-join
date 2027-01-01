export const PLACEHOLDER_TELEGRAM_URL = "https://t.me/your_channel";

const TELEGRAM_HOSTS = new Set(["t.me", "telegram.me", "telegram.dog"]);

/** Browser-side mirror of the Edge Function's Telegram URL validation. */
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

  const path = url.pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!path) return null;

  return `https://t.me/${path}${url.search}`;
}

const RESERVED_TELEGRAM_PATHS = new Set([
  "addemoji",
  "addlist",
  "addstickers",
  "boost",
  "confirmphone",
  "contact",
  "invoice",
  "iv",
  "joinchat",
  "login",
  "proxy",
  "setlanguage",
  "share",
  "socks",
]);

/** Extract a public @username from a single-segment t.me/username link. */
export function publicTelegramUsername(url: string | null | undefined): string | null {
  const normalized = normalizeTelegramUrl(url);
  if (!normalized) return null;
  const parsed = new URL(normalized);
  const path = parsed.pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!path || path.includes("/")) return null;
  if (!/^[A-Za-z][A-Za-z0-9_]{3,}$/.test(path)) return null;
  if (RESERVED_TELEGRAM_PATHS.has(path.toLowerCase())) return null;
  return path;
}

/**
 * Telegram serves a public channel avatar at this stable URL and redirects to
 * the current CDN copy. The backend preview is still the primary source; this
 * fallback covers older deployments that only stored a title.
 */
export function publicTelegramAvatarUrl(url: string | null | undefined): string | null {
  const username = publicTelegramUsername(url);
  if (!username) return null;
  return `https://t.me/i/userpic/320/${encodeURIComponent(username)}.jpg`;
}

const GENERIC_TELEGRAM_DESC_RE = /^You can view and join @[A-Za-z0-9_]+ right away\.?$/i;

/** Collapse whitespace and ignore Telegram's generic "join @channel" boilerplate. */
export function cleanPublicChannelDescription(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s+/g, " ").trim().slice(0, 280);
  if (!clean || GENERIC_TELEGRAM_DESC_RE.test(clean)) return null;
  return clean;
}

const DATA_SVG_PHOTO_RE = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=\s]+$/i;
const MAX_DATA_PHOTO_LENGTH = 120000;

/**
 * Accept only channel photo sources we can safely render in an <img>:
 * Telegram CDN avatars, the stable t.me userpic URL, or Telegram's own
 * generated default-avatar SVG data URI (channels with no set photo).
 */
export function usableChannelPhotoUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  if (DATA_SVG_PHOTO_RE.test(value)) {
    return value.length <= MAX_DATA_PHOTO_LENGTH ? value : null;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (/^cdn[0-9]+\.telesco\.pe$/.test(host)) return url.href;
    if (host === "t.me" && /^\/i\/userpic\/\d+\//.test(url.pathname)) return url.href;
    return null;
  } catch {
    return null;
  }
}
