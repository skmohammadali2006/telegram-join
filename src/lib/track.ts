import { fallbackTelegramUrl, functionsUrl, supabaseConfig } from "./config";
import { normalizeTelegramUrl } from "./telegram";

const TRACK_TIMEOUT_MS = 900;

/**
 * Ask the `track-click` Edge Function to count this click and return the
 * current destination. Resolves after at most ~900 ms so a slow network never
 * delays the redirect; the request uses `keepalive` so it can finish after the
 * browser leaves the page.
 */
export async function requestTelegramDestination(): Promise<string> {
  if (!supabaseConfig.configured) return fallbackTelegramUrl;

  const request = fetch(`${functionsUrl}/track-click`, {
    method: "POST",
    headers: {
      apikey: supabaseConfig.anonKey,
      Authorization: `Bearer ${supabaseConfig.anonKey}`,
      "Content-Type": "application/json",
    },
    body: "{}",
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
