import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseConfig } from "./config";
import type { PublicStats } from "./adminApi";

export type LiveStatus = "connecting" | "live" | "offline";

let client: SupabaseClient | null = null;

function getClient(): SupabaseClient {
  if (!client) {
    client = createClient(supabaseConfig.url, supabaseConfig.anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      realtime: {
        params: { eventsPerSecond: 5 },
      },
    });
  }
  return client;
}

function toNumber(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/**
 * Subscribe to UPDATE events on the public `stats` row. The anon role has a
 * SELECT policy only on that aggregate row, so this exposes no private data.
 */
export function subscribeToStats(
  onStats: (stats: PublicStats) => void,
  onStatus: (status: LiveStatus) => void,
): () => void {
  if (!supabaseConfig.configured) {
    onStatus("offline");
    return () => undefined;
  }

  const supabase = getClient();
  onStatus("connecting");

  const channel = supabase
    .channel(`stats-live-${Math.random().toString(36).slice(2, 10)}`)
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "stats" },
      (payload) => {
        const row = (payload.new ?? {}) as Record<string, unknown>;
        onStats({
          total_clicks: toNumber(row.total_clicks),
          total_joins:
            row.total_joins === null || row.total_joins === undefined
              ? null
              : toNumber(row.total_joins),
          joins_updated_at: typeof row.joins_updated_at === "string" ? row.joins_updated_at : null,
          updated_at: typeof row.updated_at === "string" ? row.updated_at : null,
        });
      },
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") onStatus("live");
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        onStatus("offline");
      }
    });

  return () => {
    void supabase.removeChannel(channel);
  };
}
