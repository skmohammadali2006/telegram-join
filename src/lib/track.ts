import { fallbackTelegramUrl, functionsUrl, supabaseConfig } from "./config";
import {
  cleanPublicChannelDescription,
  normalizeTelegramUrl,
  publicTelegramAvatarUrl,
  publicTelegramUsername,
  usableChannelPhotoUrl,
} from "./telegram";

const TRACK_TIMEOUT_MS = 900;
const ADMIN_SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,23}$/;
const PUBLIC_META_CACHE_PREFIX = "telegram-join:public-meta:v2:";
const PUBLIC_META_MAX_AGE_MS = 30 * 60 * 1000;
const PUBLIC_META_TIMEOUT_MS = 3500;

export function normalizeAdminSlug(value: string | null | undefined): string | null {
  const slug = (value ?? "").trim().toLowerCase();
  return ADMIN_SLUG_RE.test(slug) ? slug : null;
}

/**
 * Ask the `track-click` Edge Function to count this click and return the
 * current destination. When an admin slug is present the click is counted
 * against that admin's workspace instead of the primary page. Resolves after
 * at most ~900 ms so a slow network never delays the redirect; the request
 * uses `keepalive` so it can finish after the browser leaves the page.
 */
export type TelegramPreview = {
  url: string;
  title: string | null;
  description: string | null;
  photoUrl: string | null;
  tracked: boolean;
  clicks: number | null;
};

export async function requestTelegramPreview(adminSlug?: string | null): Promise<TelegramPreview | null> {
  if (!supabaseConfig.configured) return null;
  const slug = normalizeAdminSlug(adminSlug);
  const request = fetch(`${functionsUrl}/track-click`, {
    method: "POST",
    headers: {
      apikey: supabaseConfig.anonKey,
      Authorization: `Bearer ${supabaseConfig.anonKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ...(slug ? { admin: slug } : {}), preview: true }),
  });

  try {
    const response = await request;
    if (!response.ok) return null;
    const data: unknown = await response.json().catch(() => null);
    if (!data || typeof data !== "object") return null;
    const row = data as {
      url?: unknown;
      title?: unknown;
      description?: unknown;
      photoUrl?: unknown;
      tracked?: unknown;
      clicks?: unknown;
    };
    const url = normalizeTelegramUrl(row.url);
    if (!url) return null;
    return {
      url,
      title: typeof row.title === "string" && row.title.trim() ? row.title.trim().slice(0, 120) : null,
      description:
        typeof row.description === "string" && row.description.trim()
          ? row.description.trim().slice(0, 280)
          : null,
      photoUrl:
        typeof row.photoUrl === "string" && row.photoUrl
          ? row.photoUrl
          : publicTelegramAvatarUrl(url),
      tracked: row.tracked === true,
      clicks: typeof row.clicks === "number" ? row.clicks : null,
    };
  } catch {
    return null;
  }
}

export type PublicChannelFallback = {
  title: string | null;
  description: string | null;
  logoUrl: string | null;
};

/**
 * Best-effort fallback when the deployed preview function predates channel
 * descriptions. Reads the public t.me metadata through a CORS-enabled reader,
 * caches it per session, and silently gives up on any failure.
 */
export async function requestPublicChannelFallback(
  url: string,
): Promise<PublicChannelFallback | null> {
  const username = publicTelegramUsername(url);
  if (!username) return null;

  const cacheKey = `${PUBLIC_META_CACHE_PREFIX}${username.toLowerCase()}`;
  try {
    const raw = window.sessionStorage.getItem(cacheKey);
    if (raw) {
      const cached = JSON.parse(raw) as {
        title?: unknown;
        description?: unknown;
        logoUrl?: unknown;
        at?: unknown;
      };
      const age = typeof cached.at === "number" ? Date.now() - cached.at : -1;
      if (age >= 0 && age < PUBLIC_META_MAX_AGE_MS) {
        const title =
          typeof cached.title === "string" && cached.title.trim()
            ? cached.title.trim().slice(0, 120)
            : null;
        const description = cleanPublicChannelDescription(cached.description);
        const logoUrl = usableChannelPhotoUrl(cached.logoUrl);
        if (title || description || logoUrl) return { title, description, logoUrl };
      }
    }
  } catch {
    // Storage can be unavailable in private browsing; continue without cache.
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), PUBLIC_META_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://api.microlink.io/?url=${encodeURIComponent(`https://t.me/${username}`)}`,
      { headers: { Accept: "application/json" }, signal: controller.signal },
    );
    if (!response.ok) return null;
    const payload: unknown = await response.json().catch(() => null);
    const data =
      payload && typeof payload === "object" ? (payload as { data?: unknown }).data : null;
    if (!data || typeof data !== "object") return null;
    const row = data as {
      title?: unknown;
      description?: unknown;
      logo?: unknown;
    };
    const rawTitle = typeof row.title === "string" ? row.title.trim() : "";
    const title =
      rawTitle && !/^Telegram:\s*Contact\s*@/i.test(rawTitle) ? rawTitle.slice(0, 120) : null;
    const description = cleanPublicChannelDescription(row.description);
    const logoRaw =
      typeof row.logo === "string"
        ? row.logo
        : row.logo && typeof row.logo === "object"
          ? (row.logo as { url?: unknown }).url
          : null;
    const logoUrl = usableChannelPhotoUrl(logoRaw);
    if (!title && !description && !logoUrl) return null;
    try {
      window.sessionStorage.setItem(
        cacheKey,
        JSON.stringify({ title, description, logoUrl, at: Date.now() }),
      );
    } catch {
      // Ignore storage failures.
    }
    return { title, description, logoUrl };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function requestTelegramDestination(
  adminSlug?: string | null,
): Promise<string> {
  if (!supabaseConfig.configured) return fallbackTelegramUrl;

  const slug = normalizeAdminSlug(adminSlug);
  const request = fetch(`${functionsUrl}/track-click`, {
    method: "POST",
    headers: {
      apikey: supabaseConfig.anonKey,
      Authorization: `Bearer ${supabaseConfig.anonKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(slug ? { admin: slug } : {}),
    keepalive: true,
  })
    .then(async (response) => {
      if (!response.ok) return null;
      const data: unknown = await response.json().catch(() => null);
      if (!data || typeof data !== "object") return null;
      return normalizeTelegramUrl((data as { url?: unknown }).url);
    })
    .catch(() => null);

  const timeout = new Promise<null>((resolve) => {
    window.setTimeout(() => resolve(null), TRACK_TIMEOUT_MS);
  });

  const destination = await Promise.race([request, timeout]);
  return destination ?? fallbackTelegramUrl;
}
