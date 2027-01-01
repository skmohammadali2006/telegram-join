import { functionsUrl, supabaseConfig } from "./config";

const REQUEST_TIMEOUT_MS = 15_000;

export type AdminRole = "super_admin" | "admin";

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

export type HourlyClicks = {
  hour: number;
  clicks: number;
};

export type BreakdownItem = {
  label: string;
  clicks: number;
};

export type Breakdowns = {
  device: BreakdownItem[];
  country: BreakdownItem[];
  referrer: BreakdownItem[];
};

export type RecentClick = {
  created_at: string;
  country: string | null;
  device: string;
  referrer: string | null;
};

export type SuperRecentClick = RecentClick & {
  workspace_id: string;
  workspace_name: string;
  workspace_username: string;
};

export type SessionUser = {
  username: string;
  display_name: string;
  role: AdminRole;
  admin_id: string | null;
};

export type WorkspaceInfo = {
  kind: "primary" | "admin";
  id: string | null;
  username: string;
  display_name: string;
  public_slug: string | null;
  is_active: boolean;
  paid_until: string | null;
  is_payment_due: boolean;
};

export type Overview = {
  role: AdminRole;
  user: SessionUser;
  workspace: WorkspaceInfo;
  stats: PublicStats;
  telegramChatId: string | null;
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
    username: string | null;
  };
  daily: DailyClicks[];
  hourly: HourlyClicks[];
  breakdowns: Breakdowns;
  recent: RecentClick[];
  server_time: string;
  poll_after_seconds: number;
};

export type WorkspaceSummary = {
  id: string;
  kind: "primary" | "admin";
  role: AdminRole;
  username: string;
  display_name: string;
  is_active: boolean;
  created_at: string | null;
  updated_at: string | null;
  last_login_at: string | null;
  telegram_chat_id: string | null;
  telegram_url: string;
  is_placeholder: boolean;
  public_slug: string | null;
  paid_until: string | null;
  monthly_fee_cents: number;
  currency: string;
  is_payment_due: boolean;
  is_public_active: boolean;
  stats: PublicStats;
  today_clicks: number;
  week_clicks: number;
  range_clicks: number;
  share_pct: number;
};

export type SuperOverview = {
  range_days: number;
  totals: {
    clicks: number;
    joins: number | null;
    joins_synced_count: number;
    workspaces: number;
    active_workspaces: number;
    payment_due_workspaces: number;
    today_clicks: number;
    week_clicks: number;
    range_clicks: number;
  };
  daily: DailyClicks[];
  hourly: HourlyClicks[];
  breakdowns: Breakdowns;
  workspaces: WorkspaceSummary[];
  recent: SuperRecentClick[];
  server_time: string;
  poll_after_seconds: number;
};

export type WorkspaceDetailWorkspace = WorkspaceSummary;

export type WorkspaceTotals = {
  range_clicks: number;
  today_clicks: number;
  week_clicks: number;
  average_per_day: number;
  peak_day: string;
  peak_clicks: number;
  active_days: number;
};

export type WorkspaceDetail = {
  range_days: number;
  workspace: WorkspaceDetailWorkspace;
  stats: PublicStats;
  daily: DailyClicks[];
  hourly: HourlyClicks[];
  breakdowns: Breakdowns;
  recent: RecentClick[];
  totals: WorkspaceTotals;
};

export type AdminAccount = {
  id: string;
  username: string;
  display_name: string;
  telegram_chat_id: string | null;
  is_active: boolean;
  paid_until: string | null;
  monthly_fee_cents: number;
  currency: string;
  is_payment_due: boolean;
  is_public_active: boolean;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
};

export type LoginResult = {
  token: string;
  expires_at: number;
  expires_in: number;
  user: SessionUser;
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

export function loginAdmin(username: string, password: string): Promise<LoginResult> {
  return adminRequest<LoginResult>({ action: "login", username, password });
}

export async function getAdminOverview(token: string, days = 14): Promise<Overview> {
  const response = await adminRequest<{ overview: Overview }>({ action: "overview", days }, token);
  return response.overview;
}

export async function updateTelegramLink(
  token: string,
  telegramUrl: string,
  days = 14,
  telegramChatId?: string | null,
): Promise<Overview> {
  const response = await adminRequest<{ overview: Overview }>(
    {
      action: "update-link",
      telegram_url: telegramUrl,
      days,
      ...(telegramChatId !== undefined ? { telegram_chat_id: telegramChatId } : {}),
    },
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

export async function getSuperOverview(token: string, days = 30): Promise<SuperOverview> {
  const response = await adminRequest<{ overview: SuperOverview }>(
    { action: "super-overview", days },
    token,
  );
  return response.overview;
}

export async function getSuperWorkspaceDetail(
  token: string,
  workspaceId: string,
  days = 30,
): Promise<WorkspaceDetail> {
  const response = await adminRequest<{ detail: WorkspaceDetail }>(
    { action: "super-workspace-detail", workspace_id: workspaceId, days },
    token,
  );
  return response.detail;
}

export async function createAdmin(
  token: string,
  input: {
    username: string;
    display_name: string;
    password: string;
    telegram_url: string;
    paid_until?: string | null;
    monthly_fee_cents?: number;
    currency?: string;
  },
): Promise<AdminAccount> {
  const response = await adminRequest<{ admin: AdminAccount }>(
    {
      action: "create-admin",
      ...input,
      paid_until: input.paid_until || null,
    },
    token,
  );
  return response.admin;
}

export async function updateAdmin(
  token: string,
  input: {
    admin_id: string;
    display_name?: string;
    telegram_chat_id?: string | null;
    telegram_url?: string;
    is_active?: boolean;
    paid_until?: string | null;
    monthly_fee_cents?: number;
    currency?: string;
  },
): Promise<AdminAccount> {
  const response = await adminRequest<{ ok: boolean; admin: AdminAccount }>(
    { action: "update-admin", ...input },
    token,
  );
  return response.admin;
}

export async function resetAdminPassword(
  token: string,
  adminId: string,
  password: string,
): Promise<void> {
  await adminRequest<{ ok: boolean }>(
    { action: "reset-admin-password", admin_id: adminId, password },
    token,
  );
}

export async function deleteAdmin(
  token: string,
  adminId: string,
  confirmUsername: string,
): Promise<void> {
  await adminRequest<{ ok: boolean }>(
    { action: "delete-admin", admin_id: adminId, confirm_username: confirmUsername },
    token,
  );
}
