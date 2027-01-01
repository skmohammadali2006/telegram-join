import { fallbackTelegramUrl, functionsUrl, supabaseConfig } from "./config";
import { normalizeTelegramUrl } from "./telegram";

const TRACK_TIMEOUT_MS = 900;
const ADMIN_SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,23}$/;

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
