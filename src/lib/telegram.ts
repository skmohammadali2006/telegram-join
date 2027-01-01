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
