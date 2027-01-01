import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { PlaneIcon } from "../components/Brand";
import {
  ActivityIcon,
  CheckIcon,
  CopyIcon,
  CursorClickIcon,
  ExternalLinkIcon,
  InfoIcon,
  LinkIcon,
  RefreshIcon,
  TrendUpIcon,
} from "../components/Icons";
import {
  ApiError,
  getAdminOverview,
  syncTelegramJoins,
  updateTelegramLink,
  type Overview,
} from "../lib/adminApi";
import {
  formatClock,
  formatFullDate,
  formatJoinRate,
  formatNumber,
  formatRelativeTime,
  joinRatePercent,
} from "../lib/format";
import { subscribeToStats, type LiveStatus } from "../lib/realtime";
import { AdminShell, type SectionId } from "./AdminShell";
import { ClickChart } from "./ClickChart";

type Props = {
  token: string;
  onLogout: (message?: string) => void;
};

type Toast = { message: string; tone: "success" | "error" };

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path (e.g. non-secure contexts).
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function DashboardSkeleton() {
  return (
    <div className="dash-skeleton" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading dashboard…</span>
      <div className="dash-skeleton__head" aria-hidden="true">
        <span className="sk sk--crumb" />
        <span className="sk sk--title" />
        <span className="sk sk--line" />
      </div>
      <div className="dash-skeleton__kpis" aria-hidden="true">
        <span className="sk sk--kpi" />
        <span className="sk sk--kpi" />
        <span className="sk sk--kpi" />
      </div>
      <span className="sk sk--chart" aria-hidden="true" />
      <div className="dash-skeleton__grid" aria-hidden="true">
        <span className="sk sk--table" />
        <span className="sk sk--side" />
      </div>
    </div>
  );
}

export function AdminDashboard({ token, onLogout }: Props) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const overviewRef = useRef<Overview | null>(null);
  const lastServerUrl = useRef<string | null>(null);
  const refreshRef = useRef<() => void>(() => undefined);
  const toastTimer = useRef<number | null>(null);
  const copyTimer = useRef<number | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [live, setLive] = useState<LiveStatus>("connecting");
  const [active, setActive] = useState<SectionId>("overview");

  const [linkDraft, setLinkDraft] = useState("");
  const [savingLink, setSavingLink] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);

  const handleUnauthorized = useCallback(() => {
    onLogout("Your session expired. Sign in again.");
  }, [onLogout]);

  const applyOverview = useCallback((next: Overview) => {
    overviewRef.current = next;
    setOverview(next);
    if (lastServerUrl.current !== next.telegram.url) {
      lastServerUrl.current = next.telegram.url;
      setLinkDraft(next.telegram.url);
      setLinkError(null);
    }
  }, []);

  const refresh = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const next = await getAdminOverview(token);
        applyOverview(next);
        setInitialError(null);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          handleUnauthorized();
          return;
        }
        const message = error instanceof Error ? error.message : "Couldn't load the dashboard.";
        if (!overviewRef.current) setInitialError(message);
      } finally {
        if (!silent) setRefreshing(false);
        setLoading(false);
      }
    },
    [token, applyOverview, handleUnauthorized],
  );

  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  useEffect(() => {
    refreshRef.current = () => {
      void refresh(true);
    };
  }, [refresh]);

  // Realtime subscription + a 20-second safety poll + refresh when the tab wakes.
  useEffect(() => {
    let refreshTimer: number | null = null;

    const unsubscribe = subscribeToStats(
      (stats) => {
        setOverview((previous) => {
          if (!previous) return previous;
          const next = { ...previous, stats: { ...previous.stats, ...stats } };
          overviewRef.current = next;
          return next;
        });
        if (refreshTimer !== null) window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => {
          refreshTimer = null;
          refreshRef.current();
        }, 450);
      },
      setLive,
    );

    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshRef.current();
    }, 20_000);

    const handleVisibility = () => {
      if (document.visibilityState === "visible") refreshRef.current();
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      unsubscribe();
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", handleVisibility);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const showToast = (message: string, tone: Toast["tone"] = "success") => {
    setToast({ message, tone });
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast(null);
      toastTimer.current = null;
    }, 3800);
  };

  const handleNavigate = (section: SectionId) => {
    setActive(section);
    const target = document.getElementById(section);
    if (!target) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  };

  const handleLogoutClick = () => onLogout();

  const handleCopy = async () => {
    if (!overview) return;
    const ok = await copyText(overview.telegram.url);
    if (!ok) {
      showToast("Couldn't copy automatically. Select the link and copy it instead.", "error");
      return;
    }
    setCopied(true);
    showToast("Link copied.");
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => {
      setCopied(false);
      copyTimer.current = null;
    }, 1800);
  };

  const handleSaveLink = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingLink || !overview) return;
    const candidate = linkDraft.trim();
    if (!candidate) {
      setLinkError("Enter a Telegram link first.");
      return;
    }

    setSavingLink(true);
    setLinkError(null);
    try {
      const next = await updateTelegramLink(token, candidate);
      applyOverview(next);
      lastServerUrl.current = next.telegram.url;
      setLinkDraft(next.telegram.url);
      showToast("Telegram link updated. It's live now.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        handleUnauthorized();
        return;
      }
      setLinkError(error instanceof Error ? error.message : "Couldn't save the link. Please try again.");
    } finally {
      setSavingLink(false);
    }
  };

  const handleSync = async () => {
    if (syncing || !overview) return;
    setSyncing(true);
    setSyncError(null);
    try {
      const stats = await syncTelegramJoins(token);
      setOverview((previous) => {
        if (!previous) return previous;
        const next = {
          ...previous,
          stats: {
            ...previous.stats,
            total_joins: stats.total_joins,
            joins_updated_at: stats.joins_updated_at,
            updated_at: stats.updated_at ?? previous.stats.updated_at,
          },
        };
        overviewRef.current = next;
        return next;
      });
      showToast("Telegram joins synced.");
      void refresh(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        handleUnauthorized();
        return;
      }
      setSyncError(error instanceof Error ? error.message : "Couldn't sync joins. Please try again.");
    } finally {
      setSyncing(false);
    }
  };

  return (
    <AdminShell active={active} onNavigate={handleNavigate} live={live} onLogout={handleLogoutClick}>
      {!overview ? (
        loading ? (
          <DashboardSkeleton />
        ) : (
          <div className="admin-error" role="alert">
            <span className="admin-error__icon">
              <InfoIcon size={24} />
            </span>
            <h1>Couldn&rsquo;t load the dashboard</h1>
            <p>{initialError ?? "Something went wrong while loading your stats. Please try again."}</p>
            <div className="admin-error__actions">
              <button className="btn-primary" type="button" onClick={() => void refresh(false)}>
                <RefreshIcon size={17} />
                Try again
              </button>
              <button className="btn-secondary" type="button" onClick={handleLogoutClick}>
                Sign out
              </button>
            </div>
          </div>
        )
      ) : (
        <DashboardContent
          overview={overview}
          live={live}
          refreshing={refreshing}
          linkDraft={linkDraft}
          savingLink={savingLink}
          linkError={linkError}
          syncing={syncing}
          syncError={syncError}
          copied={copied}
          onRefresh={() => void refresh(false)}
          onLinkDraftChange={(value) => {
            setLinkDraft(value);
            if (linkError) setLinkError(null);
          }}
          onSaveLink={handleSaveLink}
          onSync={() => void handleSync()}
          onCopy={() => void handleCopy()}
        />
      )}

      {toast ? (
        <div
          className={`toast toast--${toast.tone}`}
          role={toast.tone === "error" ? "alert" : "status"}
          aria-live={toast.tone === "error" ? "assertive" : "polite"}
        >
          <span className="toast__icon">
            {toast.tone === "success" ? <CheckIcon size={15} /> : <InfoIcon size={16} />}
          </span>
          {toast.message}
        </div>
      ) : null}
    </AdminShell>
  );
}

type ContentProps = {
  overview: Overview;
  live: LiveStatus;
  refreshing: boolean;
  linkDraft: string;
  savingLink: boolean;
  linkError: string | null;
  syncing: boolean;
  syncError: string | null;
  copied: boolean;
  onRefresh: () => void;
  onLinkDraftChange: (value: string) => void;
  onSaveLink: (event: FormEvent<HTMLFormElement>) => void;
  onSync: () => void;
  onCopy: () => void;
};

function DashboardContent({
  overview,
  live,
  refreshing,
  linkDraft,
  savingLink,
  linkError,
  syncing,
  syncError,
  copied,
  onRefresh,
  onLinkDraftChange,
  onSaveLink,
  onSync,
  onCopy,
}: ContentProps) {
  const { total_clicks, total_joins, joins_updated_at } = overview.stats;
  const todayClicks = overview.daily.length > 0 ? overview.daily[overview.daily.length - 1].clicks : 0;
  const weekClicks = overview.daily.slice(-7).reduce((sum, day) => sum + day.clicks, 0);
  const periodClicks = overview.daily.reduce((sum, day) => sum + day.clicks, 0);
  const rateLabel = formatJoinRate(total_joins, total_clicks);
  const ratePercent = joinRatePercent(total_joins, total_clicks);
  const serverUrl = overview.telegram.url;
  const saveDisabled =
    savingLink || !linkDraft.trim() || linkDraft.trim() === serverUrl;

  return (
    <>
      <header className="topbar" id="overview">
        <div className="topbar__heading">
          <p className="topbar__crumb">
            <span>Dashboard</span>
            <span aria-hidden="true">/</span>
            <span>Overview</span>
          </p>
          <h1>Overview</h1>
          <p className="topbar__sub">How your Telegram invite is performing.</p>
        </div>
        <div className="topbar__actions">
          <span
            className={`live-pill live-pill--${live}`}
            role="status"
            title={
              live === "live"
                ? "Connected to Supabase Realtime"
                : "Realtime unavailable — counts refresh every 20 seconds"
            }
          >
            <span className="live-pill__dot" aria-hidden="true" />
            {live === "live" ? "Live" : live === "connecting" ? "Connecting" : "Auto-refresh"}
          </span>
          <button
            className="btn-secondary"
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label="Refresh dashboard"
          >
            <RefreshIcon size={17} className={refreshing ? "spin" : undefined} />
            <span>{refreshing ? "Refreshing…" : "Refresh"}</span>
          </button>
        </div>
      </header>

      <section className="kpi-grid" aria-label="Key metrics">
        <article className="kpi kpi--hero">
          <span className="kpi__glow" aria-hidden="true" />
          <div className="kpi__top">
            <span className="kpi__label">Total clicks</span>
            <span className="kpi__icon">
              <CursorClickIcon size={19} />
            </span>
          </div>
          <p className="kpi__value">{formatNumber(total_clicks)}</p>
          <div className="kpi__foot">
            <span className="kpi__chip kpi__chip--hero">+{formatNumber(todayClicks)} today</span>
            <span className="kpi__hint">+{formatNumber(weekClicks)} in the last 7 days</span>
          </div>
        </article>

        <article className="kpi">
          <div className="kpi__top">
            <span className="kpi__label">Telegram joins</span>
            <span className="kpi__icon kpi__icon--blue">
              <PlaneIcon size={18} />
            </span>
          </div>
          <p className="kpi__value">
            {total_joins === null ? (
              <span className="kpi__value-empty" aria-label="Not synced yet">
                —
              </span>
            ) : (
              formatNumber(total_joins)
            )}
          </p>
          <div className="kpi__foot">
            {total_joins === null ? (
              <span className="kpi__hint">Connect a Telegram bot in Settings to sync members.</span>
            ) : (
              <>
                <span className="kpi__chip">
                  {joins_updated_at ? `Synced ${formatRelativeTime(joins_updated_at)}` : "Not synced yet"}
                </span>
                <span className="kpi__hint">Current chat members</span>
              </>
            )}
          </div>
        </article>

        <article className="kpi">
          <div className="kpi__top">
            <span className="kpi__label">Join rate</span>
            <span className="kpi__icon kpi__icon--soft">
              <TrendUpIcon size={18} />
            </span>
          </div>
          <p className="kpi__value">{rateLabel}</p>
          <div className="kpi__meter" aria-hidden="true">
            <span style={{ width: `${ratePercent}%` }} />
          </div>
          <div className="kpi__foot">
            <span className="kpi__hint">
              {total_joins === null
                ? "Waiting for the first join sync."
                : total_clicks === 0
                  ? "No tracked clicks yet."
                  : "Current members ÷ tracked clicks"}
            </span>
          </div>
        </article>
      </section>

      <section className="panel chart-panel" id="clicks" aria-labelledby="clicks-title">
        <div className="panel__head">
          <div>
            <p className="panel__eyebrow">Analytics</p>
            <h2 id="clicks-title">Clicks over time</h2>
          </div>
          <div className="chart-panel__meta">
            <span className="chip chip--soft">
              {formatNumber(periodClicks)} {periodClicks === 1 ? "click" : "clicks"}
            </span>
            <span className="panel__muted">Last 14 days · UTC</span>
          </div>
        </div>
        <ClickChart daily={overview.daily} />
      </section>

      <div className="admin-grid">
        <section className="panel activity-panel" id="activity" aria-labelledby="activity-title">
          <div className="panel__head">
            <div>
              <p className="panel__eyebrow">Live feed</p>
              <h2 id="activity-title">Recent activity</h2>
            </div>
            <span className="panel__muted">Last 8 clicks</span>
          </div>

          {overview.recent.length === 0 ? (
            <div className="empty-state">
              <span className="empty-state__icon">
                <ActivityIcon size={22} />
              </span>
              <p>No clicks yet</p>
              <span>Share your landing page and each tap will show up here.</span>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="activity-table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Device</th>
                    <th scope="col">Country</th>
                    <th scope="col">Came from</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.recent.map((event, index) => (
                    <tr key={`${event.created_at}-${index}`}>
                      <td>
                        <span className="time-cell" title={formatFullDate(event.created_at)}>
                          {formatRelativeTime(event.created_at)}
                        </span>
                        <span className="time-cell__exact">{formatClock(event.created_at)}</span>
                      </td>
                      <td>
                        <span className="device-tag">{event.device}</span>
                      </td>
                      <td>
                        {event.country ? (
                          <span className="country-tag">{event.country}</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="referrer-cell" title={event.referrer ?? "Direct visit"}>
                        {event.referrer ?? "Direct"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="side-stack" id="settings">
          <section className="panel destination-panel" aria-labelledby="destination-title">
            <div className="panel__head">
              <div>
                <p className="panel__eyebrow">Destination</p>
                <h2 id="destination-title">Telegram link</h2>
              </div>
              <span className="icon-tile">
                <LinkIcon size={18} />
              </span>
            </div>
            <p className="panel__text">
              Where the Join button sends visitors. Changes go live immediately — no redeploy.
            </p>

            {overview.telegram.is_placeholder ? (
              <p className="notice notice--warning">
                <InfoIcon size={15} />
                <span>You&rsquo;re using the placeholder link. Replace it before sharing your page.</span>
              </p>
            ) : null}

            <div className="current-link">
              <div className="current-link__head">
                <span>Live link</span>
                <span className="source-tag">
                  {overview.telegram.source === "dashboard"
                    ? "Saved here"
                    : overview.telegram.source === "environment"
                      ? "Server default"
                      : "Placeholder"}
                </span>
              </div>
              <div className="current-link__row">
                <a
                  className="current-link__url"
                  href={serverUrl}
                  target="_blank"
                  rel="noreferrer"
                  title={serverUrl}
                >
                  <span>{serverUrl.replace(/^https?:\/\//, "")}</span>
                  <ExternalLinkIcon size={14} />
                </a>
                <button
                  type="button"
                  className={`icon-btn${copied ? " is-copied" : ""}`}
                  onClick={onCopy}
                  aria-label={copied ? "Link copied" : "Copy live Telegram link"}
                  title={copied ? "Copied!" : "Copy link"}
                >
                  {copied ? <CheckIcon size={17} /> : <CopyIcon size={17} />}
                </button>
              </div>
            </div>

            <form className="link-form" onSubmit={onSaveLink} noValidate>
              <label htmlFor="telegram-link">Change link</label>
              <div className="link-form__row">
                <input
                  id="telegram-link"
                  name="telegram-link"
                  type="url"
                  inputMode="url"
                  placeholder="https://t.me/your_channel"
                  value={linkDraft}
                  onChange={(event) => onLinkDraftChange(event.target.value)}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={savingLink}
                  aria-invalid={Boolean(linkError)}
                  aria-describedby={linkError ? "telegram-link-error" : "telegram-link-help"}
                />
                <button
                  className="btn-primary btn-primary--compact"
                  type="submit"
                  disabled={saveDisabled}
                >
                  {savingLink ? (
                    <>
                      <span className="spinner spinner--small" aria-hidden="true" />
                      Saving
                    </>
                  ) : (
                    "Save link"
                  )}
                </button>
              </div>
              {linkError ? (
                <p className="field-error" id="telegram-link-error" role="alert">
                  {linkError}
                </p>
              ) : (
                <p className="field-help" id="telegram-link-help">
                  Works with t.me/your_channel, t.me/+inviteHash or a bot start link. Only t.me links
                  are accepted.
                </p>
              )}
            </form>
          </section>

          <section className="panel sync-panel" aria-labelledby="sync-title">
            <div className="panel__head">
              <div>
                <p className="panel__eyebrow">Telegram Bot API</p>
                <h2 id="sync-title">Join sync</h2>
              </div>
              <span className={`sync-badge${overview.bot.connected ? " is-on" : ""}`}>
                <span className="sync-badge__dot" aria-hidden="true" />
                {overview.bot.connected ? "Connected" : "Not connected"}
              </span>
            </div>

            <div className={`sync-status${overview.bot.connected ? " is-connected" : ""}`}>
              <span className="sync-status__icon">
                {overview.bot.connected ? <CheckIcon size={16} /> : <InfoIcon size={16} />}
              </span>
              <div>
                <strong>{overview.bot.connected ? "Bot is syncing joins" : "Bot setup needed"}</strong>
                <p>
                  {overview.bot.connected
                    ? overview.bot.webhook_configured
                      ? "Member changes refresh automatically through the Telegram webhook."
                      : "The webhook isn't set up yet, so press Sync now whenever you want a fresh count."
                    : overview.bot.token_configured
                      ? "Add TELEGRAM_CHAT_ID to Supabase secrets so the bot knows which chat to count."
                      : "Add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to Supabase secrets to track joins."}
                </p>
              </div>
            </div>

            <div className="sync-panel__foot">
              <span className="sync-panel__updated">
                {joins_updated_at ? (
                  <>
                    Last synced{" "}
                    <time dateTime={joins_updated_at} title={formatFullDate(joins_updated_at)}>
                      {formatRelativeTime(joins_updated_at)}
                    </time>
                  </>
                ) : (
                  "Never synced"
                )}
              </span>
              <button
                className="btn-secondary btn-secondary--compact"
                type="button"
                onClick={onSync}
                disabled={syncing || !overview.bot.connected}
              >
                {syncing ? (
                  <>
                    <span className="spinner spinner--small spinner--dark" aria-hidden="true" />
                    Syncing…
                  </>
                ) : (
                  <>
                    <RefreshIcon size={16} />
                    Sync now
                  </>
                )}
              </button>
            </div>

            {syncError ? (
              <p className="field-error" role="alert">
                {syncError}
              </p>
            ) : null}
          </section>
        </div>
      </div>

      <footer className="admin__footer">
        <span>Telegram Join Admin</span>
        <span>
          {live === "live" ? "Counts stream in live via Supabase Realtime." : "Counts auto-refresh every 20 seconds."}{" "}
          Last update {formatRelativeTime(overview.stats.updated_at)}.
        </span>
      </footer>
    </>
  );
}
