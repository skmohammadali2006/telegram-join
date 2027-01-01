import { normalizeTelegramUrl, PLACEHOLDER_TELEGRAM_URL } from "./telegram";

function clean(value: string | undefined): string {
  return (value ?? "").trim();
}

const supabaseUrl = clean(import.meta.env.VITE_SUPABASE_URL).replace(/\/+$/, "");
const supabaseAnonKey = clean(import.meta.env.VITE_SUPABASE_ANON_KEY);
const looksLikePlaceholder =
  !supabaseUrl ||
  !supabaseAnonKey ||
  /YOUR-PROJECT/i.test(supabaseUrl) ||
  /YOUR-ANON/i.test(supabaseAnonKey);

export const supabaseConfig = {
  url: supabaseUrl,
  anonKey: supabaseAnonKey,
  configured: !looksLikePlaceholder,
} as const;

export const functionsUrl = supabaseUrl ? `${supabaseUrl}/functions/v1` : "";

/** Destination used when the backend is unreachable or env vars are not set yet. */
export const fallbackTelegramUrl =
  normalizeTelegramUrl(import.meta.env.VITE_TELEGRAM_URL) ?? PLACEHOLDER_TELEGRAM_URL;
