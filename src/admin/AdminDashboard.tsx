import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { CheckIcon, InfoIcon, RefreshIcon } from "../components/Icons";
import {
  ApiError,
  getAdminOverview,
  getSuperOverview,
  getSuperWorkspaceDetail,
  syncTelegramJoins,
  updateTelegramLink,
  type AdminRole,
  type Overview,
  type SuperOverview,
  type WorkspaceDetail,
} from "../lib/adminApi";
import { copyText } from "../lib/clipboard";
import { workspaceLandingHref } from "../lib/paths";
import { formatRelativeTime } from "../lib/format";
import { subscribeToStats, type LiveStatus } from "../lib/realtime";
import { AdminsSection } from "./AdminsSection";
import { AdminShell, type SectionId } from "./AdminShell";
import {
  ActivitySection,
  AnalyticsSection,
  OverviewSection,
  SettingsSection,
} from "./sections";
import { isRangeDays, type RangeDays } from "./ui";

const SECTIONS: SectionId[] = ["overview", "clicks", "activity", "admins", "settings"];
const WORKSPACE_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

type Toast = { message: string; tone: "success" | "error" };

function sectionFromHash(hash: string): SectionId | null {
  const name = hash.replace(/^#/, "").trim().toLowerCase();
  return (SECTIONS as string[]).includes(name) ? (name as SectionId) : null;
}

function readInitialSection(): SectionId {
  return sectionFromHash(window.location.hash) ?? "overview";
}

function readInitialDays(): RangeDays | null {
  try {
    const value = Number(new URLSearchParams(window.location.search).get("days"));
    return isRangeDays(value) ? value : null;
  } catch {
    return null;
  }
}

function readInitialWorkspace(): string {
  try {
    const value = new URLSearchParams(window.location.search).get("workspace") ?? "";
    return value === "all" || WORKSPACE_RE.test(value) ? value : "all";
  } catch {
    return "all";
  }
}

function writeUrlState(state: { section?: SectionId; days?: RangeDays; workspace?: string }) {
  try {
    const url = new URL(window.location.href);
    if (state.section) url.hash = state.section;
    if (state.days) url.searchParams.set("days", String(state.days));
    if (state.workspace) {
      if (state.workspace === "all") url.searchParams.delete("workspace");
      else url.searchParams.set("workspace", state.workspace);
    }
    window.history.replaceState(null, "", url);
  } catch {
    // URL sync is a convenience; the dashboard still works without it.
  }
}

function pushSectionUrl(section: SectionId) {
  try {
    const url = new URL(window.location.href);
    url.hash = section;
    window.history.pushState(null, "", url);
  } catch {
    // Ignore history failures in locked-down browsers.
  }
}

function DashboardSkeleton() {
  return (
    <div className="section-skeleton" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading dashboard</span>
      <span className="sk sk--title" aria-hidden="true" />
      <span className="sk sk--line" aria-hidden="true" />
      <div className="section-skeleton__stats" aria-hidden="true">
        <span className="sk sk--stat" />
        <span className="sk sk--stat" />
        <span className="sk sk--stat" />
        <span className="sk sk--stat" />
      </div>
      <span className="sk sk--chart" aria-hidden="true" />
      <span className="sk sk--table" aria-hidden="true" />
    </div>
  );
}

type Props = {
  token: string;
  onLogout: (message?: string) => void;
};

export function AdminDashboard({ token, onLogout }: Props) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const overviewRef = useRef<Overview | null>(null);
  const [superData, setSuperData] = useState<SuperOverview | null>(null);
  const superDataRef = useRef<SuperOverview | null>(null);
  const [superError, setSuperError] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkspaceDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [live, setLive] = useState<LiveStatus>("connecting");

  const [days, setDaysState] = useState<RangeDays>(() => readInitialDays() ?? 14);
  const [workspaceId, setWorkspaceIdState] = useState<string>(() => readInitialWorkspace());
  const [active, setActive] = useState<SectionId>(() => readInitialSection());

  const [linkDraft, setLinkDraft] = useState("");
  const [chatIdDraft, setChatIdDraft] = useState("");
  const [savingLink, setSavingLink] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);

  const lastServerUrl = useRef<string | null>(null);
  const daysRef = useRef<RangeDays>(days);
  const workspaceRef = useRef<string>(workspaceId);
  const roleRef = useRef<AdminRole | null>(null);
  const daysTouched = useRef<boolean>(readInitialDays() !== null);
  const overviewSeq = useRef(0);
  const superSeq = useRef(0);
  const detailSeq = useRef(0);
  const refreshRef = useRef<(silent?: boolean) => void>(() => undefined);
  const toastTimer = useRef<number | null>(null);
  const copyTimer = useRef<number | null>(null);

  const handleUnauthorized = useCallback(() => {
    onLogout("Your session expired. Sign in again.");
  }, [onLogout]);

  const showToast = useCallback((message: string, tone: Toast["tone"] = "success") => {
    setToast({ message, tone });
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast(null);
      toastTimer.current = null;
    }, 3800);
  }, []);

  const applyOverview = useCallback((next: Overview) => {
    overviewRef.current = next;
    roleRef.current = next.role;
    setOverview(next);
    if (lastServerUrl.current !== next.telegram.url) {
      lastServerUrl.current = next.telegram.url;
      setLinkDraft(next.telegram.url);
      setChatIdDraft(next.telegramChatId ?? "");
      setLinkError(null);
    }
    if (!daysTouched.current) {
      const preferred: RangeDays = next.role === "super_admin" ? 30 : 14;
      if (preferred !== daysRef.current) {
        daysRef.current = preferred;
        setDaysState(preferred);
      }
    }
  }, []);

  const applySuperData = useCallback((next: SuperOverview | null) => {
    superDataRef.current = next;
    setSuperData(next);
  }, []);

  const changeWorkspace = useCallback((next: string) => {
    const clean = next === "all" || WORKSPACE_RE.test(next) ? next : "all";
    workspaceRef.current = clean;
    setWorkspaceIdState(clean);
    setDetail(null);
    setDetailError(null);
    writeUrlState({ workspace: clean });
  }, []);

  const loadDetail = useCallback(async () => {
    const workspace = workspaceRef.current;
    const seq = ++detailSeq.current;
    if (workspace === "all") {
      setDetail(null);
      setDetailError(null);
      return;
    }
    setDetailError(null);
    try {
      const next = await getSuperWorkspaceDetail(token, workspace, daysRef.current);
      if (seq !== detailSeq.current) return;
      setDetail(next);
    } catch (error) {
      if (seq !== detailSeq.current) return;
      if (error instanceof ApiError && error.status === 401) {
        handleUnauthorized();
        return;
      }
      setDetailError(
        error instanceof Error ? error.message : "Couldn't load this workspace. Please try again.",
      );
    }
  }, [token, handleUnauthorized]);

  const loadSuperData = useCallback(async () => {
    const seq = ++superSeq.current;
    if (workspaceRef.current !== "all") setDetailError(null);
    try {
      const next = await getSuperOverview(token, daysRef.current);
      if (seq !== superSeq.current) return;
      applySuperData(next);
      setSuperError(null);
      const workspace = workspaceRef.current;
      if (workspace !== "all" && !next.workspaces.some((item) => item.id === workspace)) {
        changeWorkspace("all");
        ++detailSeq.current;
        setDetail(null);
        setDetailError(null);
        return;
      }
    } catch (error) {
      if (seq !== superSeq.current) return;
      if (error instanceof ApiError && error.status === 401) {
        handleUnauthorized();
        return;
      }
      const message =
        error instanceof Error ? error.message : "Couldn't load workspace analytics. Please try again.";
      setSuperError(message);
      if (superDataRef.current) showToast(message, "error");
    }
    await loadDetail();
  }, [token, handleUnauthorized, applySuperData, changeWorkspace, loadDetail, showToast]);

  const loadOverview = useCallback(async (): Promise<Overview | null> => {
    const seq = ++overviewSeq.current;
    try {
      const next = await getAdminOverview(token, daysRef.current);
      if (seq !== overviewSeq.current) return null;
      applyOverview(next);
      setInitialError(null);
      if (next.role !== "super_admin") {
        ++superSeq.current;
        ++detailSeq.current;
        applySuperData(null);
        setSuperError(null);
        setDetail(null);
        setDetailError(null);
      }
      return next;
    } catch (error) {
      if (seq !== overviewSeq.current) return null;
      if (error instanceof ApiError && error.status === 401) {
        handleUnauthorized();
        return null;
      }
      const message = error instanceof Error ? error.message : "Couldn't load the dashboard.";
      if (!overviewRef.current) setInitialError(message);
      else showToast(message, "error");
      return null;
    }
  }, [token, handleUnauthorized, applyOverview, applySuperData, showToast]);

  const refreshAll = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const next = await loadOverview();
        if (next?.role === "super_admin" && roleRef.current === "super_admin") {
          await loadSuperData();
        }
      } finally {
        if (!silent) setRefreshing(false);
        setLoading(false);
      }
    },
    [loadOverview, loadSuperData],
  );

  useEffect(() => {
    void refreshAll(false);
  }, [refreshAll, days]);

  useEffect(() => {
    workspaceRef.current = workspaceId;
    if (roleRef.current === "super_admin") void loadDetail();
  }, [workspaceId, loadDetail]);

  useEffect(() => {
    refreshRef.current = (silent = true) => {
      void refreshAll(silent);
    };
  }, [refreshAll]);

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
          refreshRef.current(true);
        }, 450);
      },
      setLive,
    );

    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshRef.current(true);
    }, 20_000);

    const handleVisibility = () => {
      if (document.visibilityState === "visible") refreshRef.current(true);
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      unsubscribe();
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", handleVisibility);
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
  }, []);

  useEffect(() => {
    const syncSection = () => {
      const hash = window.location.hash;
      const next = sectionFromHash(hash);
      if (next) setActive(next);
      else if (hash === "" || hash === "#") setActive("overview");
    };
    window.addEventListener("hashchange", syncSection);
    window.addEventListener("popstate", syncSection);
    return () => {
      window.removeEventListener("hashchange", syncSection);
      window.removeEventListener("popstate", syncSection);
    };
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const role = overview?.role ?? null;
  const section: SectionId = active === "admins" && role !== "super_admin" ? "overview" : active;

  const handleNavigate = (next: SectionId) => {
    const clean = next === "admins" && role !== "super_admin" ? "overview" : next;
    setActive(clean);
    pushSectionUrl(clean);
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
  };

  const handleDaysChange = (next: RangeDays) => {
    daysTouched.current = true;
    daysRef.current = next;
    setDaysState(next);
    if (roleRef.current === "super_admin") setDetailError(null);
    writeUrlState({ days: next });
  };

  const handleRefresh = () => {
    if (!overviewRef.current) setLoading(true);
    void refreshAll(false);
  };

  const handleRetrySuper = () => {
    void loadSuperData();
  };

  const handleRetryDetail = () => {
    void loadDetail();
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
      const next = await updateTelegramLink(
        token,
        candidate,
        daysRef.current,
        overview.role === "admin" ? chatIdDraft.trim() || null : undefined,
      );
      applyOverview(next);
      lastServerUrl.current = next.telegram.url;
      setLinkDraft(next.telegram.url);
      setChatIdDraft(next.telegramChatId ?? "");
      showToast("Telegram settings saved.");
      if (roleRef.current === "super_admin") void loadSuperData();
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
      void refreshAll(true);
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

  const handleAdminsChanged = (message: string) => {
    showToast(message);
    void refreshAll(true);
  };

  const handleInspectWorkspace = (workspace: string) => {
    changeWorkspace(workspace);
    handleNavigate("clicks");
  };

  // Single source for the header landing button and the Settings public
  // landing page field, so both always open this admin's own page.
  const workspaceLanding = workspaceLandingHref(
    role ?? "admin",
    overview?.workspace.username,
  );
  let workspaceLandingAbsolute = workspaceLanding;
  try {
    workspaceLandingAbsolute = new URL(workspaceLanding, window.location.origin).href;
  } catch {
    // Keep the relative URL when the origin is unavailable.
  }

  return (
    <AdminShell
      active={section}
      onNavigate={handleNavigate}
      live={live}
      role={role ?? "admin"}
      displayName={overview?.user.display_name ?? "Admin"}
      username={overview?.user.username ?? "admin"}
      landingUrl={workspaceLandingAbsolute}
      onLogout={handleLogoutClick}
    >
      {!overview ? (
        loading ? (
          <DashboardSkeleton />
        ) : (
          <div className="state-block" role="alert">
            <h1>Couldn&rsquo;t load the dashboard</h1>
            <p>{initialError ?? "Something went wrong while loading your stats. Please try again."}</p>
            <div className="state-block__actions">
              <button className="btn-primary btn-primary--compact" type="button" onClick={handleRefresh}>
                <RefreshIcon size={16} />
                Try again
              </button>
              <button className="btn-secondary" type="button" onClick={handleLogoutClick}>
                Sign out
              </button>
            </div>
          </div>
        )
      ) : (
        <>
          {section === "overview" ? (
            <OverviewSection
              role={overview.role}
              overview={overview}
              superData={superData}
              superError={superError}
              days={days}
              refreshing={refreshing}
              onDaysChange={handleDaysChange}
              onRefresh={handleRefresh}
              onRetrySuper={handleRetrySuper}
              onInspectWorkspace={handleInspectWorkspace}
              onNavigate={handleNavigate}
            />
          ) : null}

          {section === "clicks" ? (
            <AnalyticsSection
              role={overview.role}
              overview={overview}
              superData={superData}
              superError={superError}
              detail={detail}
              detailError={detailError}
              days={days}
              workspaceId={workspaceId}
              refreshing={refreshing}
              onDaysChange={handleDaysChange}
              onWorkspaceChange={changeWorkspace}
              onRefresh={handleRefresh}
              onRetrySuper={handleRetrySuper}
              onRetryDetail={handleRetryDetail}
            />
          ) : null}

          {section === "activity" ? (
            <ActivitySection
              role={overview.role}
              overview={overview}
              superData={superData}
              superError={superError}
              detail={detail}
              detailError={detailError}
              workspaceId={workspaceId}
              refreshing={refreshing}
              onWorkspaceChange={changeWorkspace}
              onRefresh={handleRefresh}
              onRetrySuper={handleRetrySuper}
              onRetryDetail={handleRetryDetail}
            />
          ) : null}

          {section === "admins" && overview.role === "super_admin" ? (
            !superData ? (
              superError ? (
                <div className="state-block" role="alert">
                  <h1>Couldn&rsquo;t load admin accounts</h1>
                  <p>{superError}</p>
                  <div className="state-block__actions">
                    <button className="btn-primary btn-primary--compact" type="button" onClick={handleRetrySuper}>
                      <RefreshIcon size={16} />
                      Try again
                    </button>
                  </div>
                </div>
              ) : (
                <DashboardSkeleton />
              )
            ) : (
              <AdminsSection
                token={token}
                workspaces={superData.workspaces}
                days={days}
                refreshing={refreshing}
                onRefresh={handleRefresh}
                onChanged={handleAdminsChanged}
                onUnauthorized={handleUnauthorized}
                onNotify={showToast}
                onInspect={handleInspectWorkspace}
              />
            )
          ) : null}

          {section === "settings" ? (
            <SettingsSection
              role={overview.role}
              overview={overview}
              pageUrl={workspaceLandingAbsolute}
              days={days}
              linkDraft={linkDraft}
              chatIdDraft={chatIdDraft}
              savingLink={savingLink}
              linkError={linkError}
              syncing={syncing}
              syncError={syncError}
              copied={copied}
              onLinkDraftChange={(value) => {
                setLinkDraft(value);
                if (linkError) setLinkError(null);
              }}
              onChatIdDraftChange={(value) => {
                setChatIdDraft(value);
                if (linkError) setLinkError(null);
              }}
              onSaveLink={handleSaveLink}
              onSync={() => void handleSync()}
              onCopy={() => void handleCopy()}
              onNotify={showToast}
              onRefresh={handleRefresh}
              refreshing={refreshing}
            />
          ) : null}

          <footer className="admin__footer">
            <span>Telegram Join Admin</span>
            <span>
              {live === "live"
                ? "Refreshes live and every 20 seconds."
                : "Refreshes every 20 seconds."}{" "}
              Last update {formatRelativeTime(overview.stats.updated_at)}.
            </span>
          </footer>
        </>
      )}

      {toast ? (
        <div
          className={`toast toast--${toast.tone}`}
          role={toast.tone === "error" ? "alert" : "status"}
          aria-live={toast.tone === "error" ? "assertive" : "polite"}
        >
          {toast.tone === "success" ? <CheckIcon size={15} /> : <InfoIcon size={16} />}
          <span>{toast.message}</span>
        </div>
      ) : null}
    </AdminShell>
  );
}
