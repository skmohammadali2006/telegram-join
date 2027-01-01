export type Env = Record<string, string | undefined>;

export type FetchLike = typeof fetch;

/**
 * Build CORS headers from an optional comma-separated allowlist.
 * "*" (the default) allows any origin. Otherwise the caller's origin is echoed
 * only when it is on the list; non-browser requests get the first entry.
 */
export function buildCorsHeaders(request: Request, allowedOriginsRaw = "*"): Record<string, string> {
  const origin = request.headers.get("origin");
  const allowed = (allowedOriginsRaw || "*")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  let allowOrigin = "*";
  if (!allowed.includes("*") && allowed.length > 0) {
    allowOrigin = origin && allowed.includes(origin) ? origin : allowed[0];
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-admin-token",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export function preflightResponse(request: Request, env: Env): Response {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(request, env.ALLOWED_ORIGINS),
  });
}

export function jsonResponse(
  request: Request,
  env: Env,
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...buildCorsHeaders(request, env.ALLOWED_ORIGINS),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

export function errorResponse(
  request: Request,
  env: Env,
  status: number,
  error: string,
  message: string,
  extra: Record<string, unknown> = {},
  extraHeaders: Record<string, string> = {},
): Response {
  return jsonResponse(request, env, { error, message, ...extra }, status, extraHeaders);
}

/** Read a small JSON object body. Returns null for invalid, oversized or non-object bodies. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return null;
  }
  if (text.length > 10_000) return null;
  if (!text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function clientIp(request: Request): string {
  const direct =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-real-ip") ??
    request.headers.get("x-vercel-forwarded-for") ??
    request.headers.get("x-forwarded-for");
  if (!direct) return "unknown";
  const first = direct.split(",")[0]?.trim() ?? "";
  return (first || "unknown").slice(0, 128);
}

export function clientCountry(request: Request): string | null {
  const raw =
    request.headers.get("cf-ipcountry") ??
    request.headers.get("x-vercel-ip-country") ??
    request.headers.get("x-country-code");
  const value = raw?.trim().toUpperCase() ?? "";
  if (!/^[A-Z]{2}$/.test(value) || value === "XX") return null;
  return value;
}
