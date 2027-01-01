import { functionsUrl, supabaseConfig } from "./config";

const REQUEST_TIMEOUT_MS = 15_000;

export type PublicStats = {
  total_clicks: number;
  total_joins: number | null;
  joins_updated_at: string | null;
  updated_at: string | null;
};

export type DailyClicks = {
  day: string;
  clicks: number;
};

export type RecentClick = {
  created_at: string;
  country: string | null;
  device: string;
  referrer: string | null;
};

export type Overview = {
  stats: PublicStats;
  telegram: {
    url: string;
    source: "dashboard" | "environment" | "placeholder";
    is_placeholder: boolean;
    updated_at: string | null;
  };
  bot: {
    connected: boolean;
    token_configured: boolean;
    chat_id_configured: boolean;
    webhook_configured: boolean;
  };
  daily: DailyClicks[];
  recent: RecentClick[];
  server_time: string;
  poll_after_seconds: number;
};

export type LoginResult = {
  token: string;
  expires_at: number;
  expires_in: number;
};

export class ApiError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;

  constructor(status: number, code: string, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function adminRequest<T>(
  payload: Record<string, unknown>,
  token?: string,
): Promise<T> {
  if (!supabaseConfig.configured) {
    throw new ApiError(
      503,
      "not_configured",
      "This app isn't connected to Supabase yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, then rebuild.",
    );
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(`${functionsUrl}/admin`, {
      method: "POST",
      headers: {
        apikey: supabaseConfig.anonKey,
        "Content-Type": "application/json",
        ...(token ? { "x-admin-token": token } : {}),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    window.clearTimeout(timer);
    const aborted = error instanceof DOMException && error.name === "AbortError";
    throw new ApiError(
      0,
      aborted ? "timeout" : "network",
      aborted
        ? "The server took too long to respond. Please try again."
        : "Couldn't reach the server. Check your connection and try again.",
    );
  } finally {
    window.clearTimeout(timer);
  }

  const data: unknown = await response.json().catch(() => null);
  const body = data && typeof data === "object" ? (data as Record<string, unknown>) : null;

  if (!response.ok) {
    const code = typeof body?.error === "string" ? body.error : "request_failed";
    const fallbackMessage =
      response.status === 404
        ? "The admin function isn't deployed yet. Run the Supabase setup steps first."
        : "Something went wrong. Please try again.";
    const message = typeof body?.message === "string" ? body.message : fallbackMessage;
    const retryAfter = typeof body?.retry_after_seconds === "number" ? body.retry_after_seconds : undefined;
    throw new ApiError(response.status, code, message, retryAfter);
  }

  if (!body) {
    throw new ApiError(502, "bad_response", "The server sent an unexpected response. Please try again.");
  }

  return body as T;
}

export function loginAdmin(password: string): Promise<LoginResult> {
  return adminRequest<LoginResult>({ action: "login", password });
}

export async function getAdminOverview(token: string): Promise<Overview> {
  const response = await adminRequest<{ overview: Overview }>({ action: "overview" }, token);
  return response.overview;
}

export async function updateTelegramLink(token: string, telegramUrl: string): Promise<Overview> {
  const response = await adminRequest<{ overview: Overview }>(
    { action: "update-link", telegram_url: telegramUrl },
    token,
  );
  return response.overview;
}

export async function syncTelegramJoins(token: string): Promise<PublicStats> {
  const response = await adminRequest<{ ok: boolean; stats: PublicStats }>(
    { action: "sync-telegram" },
    token,
  );
  return response.stats;
}
