import type { Env, FetchLike } from "./http.ts";

export type Db = {
  url: string;
  serviceKey: string;
};

export class DbError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(`database_error_${status}`);
    this.name = "DbError";
    this.status = status;
    this.detail = detail;
  }
}

/** Returns null when the Supabase server-side configuration is absent. */
export function dbFromEnv(env: Env): Db | null {
  const url = (env.SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (!url || !serviceKey) return null;
  return { url, serviceKey };
}

function authHeaders(db: Db): Record<string, string> {
  return {
    apikey: db.serviceKey,
    Authorization: `Bearer ${db.serviceKey}`,
  };
}

async function parseResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!response.ok) throw new DbError(response.status, text.slice(0, 500));
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new DbError(502, "invalid_json_from_database");
  }
}

export async function dbSelect<T>(
  db: Db,
  table: string,
  query: string,
  fetchImpl: FetchLike = fetch,
): Promise<T[]> {
  const response = await fetchImpl(`${db.url}/rest/v1/${table}?${query}`, {
    method: "GET",
    headers: { ...authHeaders(db), Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  return parseResponse<T[]>(response);
}

export async function dbRpc<T>(
  db: Db,
  fn: string,
  args: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<T> {
  const response = await fetchImpl(`${db.url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: {
      ...authHeaders(db),
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  return parseResponse<T>(response);
}

export async function dbInsert<T>(
  db: Db,
  table: string,
  row: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
  prefer = "return=minimal",
): Promise<T> {
  const response = await fetchImpl(`${db.url}/rest/v1/${table}`, {
    method: "POST",
    headers: {
      ...authHeaders(db),
      "Content-Type": "application/json",
      Accept: "application/json",
      Prefer: prefer,
    },
    body: JSON.stringify(row),
    signal: AbortSignal.timeout(8000),
  });
  return parseResponse<T>(response);
}

export async function dbUpdate<T>(
  db: Db,
  table: string,
  query: string,
  patch: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<T[]> {
  const response = await fetchImpl(`${db.url}/rest/v1/${table}?${query}`, {
    method: "PATCH",
    headers: {
      ...authHeaders(db),
      "Content-Type": "application/json",
      Accept: "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(patch),
    signal: AbortSignal.timeout(8000),
  });
  return parseResponse<T[]>(response);
}

export async function dbDelete(
  db: Db,
  table: string,
  query: string,
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  const response = await fetchImpl(`${db.url}/rest/v1/${table}?${query}`, {
    method: "DELETE",
    headers: { ...authHeaders(db), Prefer: "return=minimal" },
    signal: AbortSignal.timeout(8000),
  });
  await parseResponse<unknown>(response);
}
