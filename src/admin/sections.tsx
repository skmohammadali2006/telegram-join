import { useEffect, useRef, useState, type FormEvent } from "react";
import { CheckIcon, CopyIcon, ExternalLinkIcon, RefreshIcon } from "../components/Icons";
import type {
  AdminRole,
  Breakdowns,
  DailyClicks,
  HourlyClicks,
  Overview,
  PublicStats,
  RecentClick,
  SuperOverview,
  WorkspaceDetail,
  WorkspaceSummary,
} from "../lib/adminApi";
import { copyText } from "../lib/clipboard";
import {
  formatClock,
  formatDay,
  formatFullDate,
  formatJoinRate,
  formatNumber,
  formatRelativeTime,
} from "../lib/format";
import { ClickChart } from "./ClickChart";
import {
  BreakdownList,
  HourlyChart,
  PageHead,
  RangeSelector,
  RefreshButton,
  StatRow,
  totalsFromDaily,
  workspaceStatusLabel,
  type RangeDays,
  type StatItem,
} from "./ui";

type Notify = (message: string, tone?: "success" | "error") => void;

type RecentRow = RecentClick & {
  workspace_id?: string;
  workspace_name?: string;
  workspace_username?: string;
};

function SectionSkeleton({ label = "Loading section" }: { label?: string }) {
  return (
    <div className="section-skeleton" aria-busy="true" aria-live="polite">
      <span className="sr-only">{label}</span>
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

function SectionError({
  title,
  message,
  onRetry,
  onSignOut,
}: {
  title: string;
  message: string;
  onRetry: () => void;
  onSignOut?: () => void;
}) {
  return (
    <div className="state-block" role="alert">
      <h2>{title}</h2>
      <p>{message}</p>
      <div className="state-block__actions">
        <button className="btn-primary btn-primary--compact" type="button" onClick={onRetry}>
          <RefreshIcon size={16} />
          Try again
        </button>
        {onSignOut ? (
          <button className="btn-secondary" type="button" onClick={onSignOut}>
            Sign out
          </button>
        ) : null}
      </div>
    </div>
  );
}

function EmptyClicks() {
  return (
    <div className="empty-state">
      <p>No clicks yet</p>
      <span>Share the landing page and every tap will show up here.</span>
    </div>
  );
}

function RecentClicksTable({
  rows,
  showWorkspace,
}: {
  rows: RecentRow[];
  showWorkspace: boolean;
}) {
  if (rows.length === 0) return <EmptyClicks />;
  return (
    <div className="table-wrap table-wrap--activity">
      <table className="data-table activity-table">
        <caption className="sr-only">Recent tracked clicks</caption>
        <thead>
          <tr>
            <th scope="col">When</th>
            {showWorkspace ? <th scope="col">Workspace</th> : null}
            <th scope="col">Device</th>
            <th scope="col">Country</th>
            <th scope="col">Came from</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((event, index) => (
            <tr key={`${event.created_at}-${index}`}>
              <td data-label="When">
                <span className="time-cell" title={formatFullDate(event.created_at)}>
                  {formatRelativeTime(event.created_at)}
                </span>
                <span className="time-cell__exact">{formatClock(event.created_at)}</span>
              </td>
              {showWorkspace ? (
                <td data-label="Workspace">
                  <span className="cell-title">{event.workspace_name ?? "Primary page"}</span>
                  {event.workspace_id && event.workspace_id !== "primary" ? (
                    <span className="cell-sub">@{event.workspace_username ?? "admin"}</span>
                  ) : null}
                </td>
              ) : null}
              <td data-label="Device">{event.device}</td>
              <td data-label="Country">{event.country ?? <span className="muted">Unknown</span>}</td>
              <td
                className="referrer-cell"
                data-label="Came from"
                title={event.referrer ?? "Direct visit"}
              >
                {event.referrer ?? "Direct"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WorkspaceSelect({
  id,
  workspaces,
  value,
  onChange,
  label = "Workspace",
}: {
  id: string;
  workspaces: WorkspaceSummary[];
  value: string;
  onChange: (id: string) => void;
  label?: string;
}) {
  return (
    <div className="control-group">
      <label className="control-label" htmlFor={id}>
        {label}
      </label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="all">All workspaces</option>
        {workspaces.map((workspace) => {
          const status = workspaceStatusLabel(workspace);
          return (
            <option key={workspace.id} value={workspace.id}>
              {workspace.kind === "primary" ? "Primary page" : workspace.display_name} (@
              {workspace.username}){status === "Active" ? "" : ` - ${status.toLowerCase()}`}
            </option>
          );
        })}
      </select>
    </div>
  );
}

function joinNote(stats: PublicStats): string {
  if (stats.total_joins === null) return "No join count synced yet.";
  if (stats.total_clicks <= 0) return "No tracked clicks yet.";
  const rate = formatJoinRate(stats.total_joins, stats.total_clicks);
  return `Join rate ${rate} from ${formatNumber(stats.total_clicks)} tracked clicks.`;
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

type OverviewProps = {
  role: AdminRole;
  overview: Overview;
  superData: SuperOverview | null;
  superError: string | null;
  days: RangeDays;
  refreshing: boolean;
  onDaysChange: (days: RangeDays) => void;
  onRefresh: () => void;
  onRetrySuper: () => void;
  onInspectWorkspace: (id: string) => void;
  onNavigate: (section: "activity" | "admins") => void;
};

function WorkspaceLedger({
  workspaces,
  days,
  onInspect,
  onCreateAdmin,
}: {
  workspaces: WorkspaceSummary[];
  days: RangeDays;
  onInspect: (id: string) => void;
  onCreateAdmin: () => void;
}) {
  const adminCount = workspaces.filter((workspace) => workspace.kind === "admin").length;
  return (
    <section className="section-block" aria-labelledby="workspaces-title">
      <div className="section-head">
        <div>
          <h2 id="workspaces-title">Workspaces</h2>
          <p>Compare the primary page with every admin landing page in the selected range.</p>
        </div>
      </div>

      <div className="table-wrap table-wrap--ledger">
        <table className="data-table ledger-table">
          <caption className="sr-only">Workspace performance ledger</caption>
          <thead>
            <tr>
              <th scope="col">Workspace</th>
              <th scope="col">Status</th>
              <th scope="col" className="num">Total clicks</th>
              <th scope="col" className="num">Today</th>
              <th scope="col" className="num">Last 7 days</th>
              <th scope="col" className="num">Last {days} days</th>
              <th scope="col">Share</th>
              <th scope="col" className="num">Joins</th>
              <th scope="col">Last login</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {workspaces.map((workspace) => {
              const status = workspaceStatusLabel(workspace);
              return (
                <tr key={workspace.id}>
                  <td data-label="Workspace">
                    <span className="cell-title">
                      {workspace.kind === "primary" ? "Primary page" : workspace.display_name}
                    </span>
                    <span className="cell-sub">
                      {workspace.kind === "primary" ? "Main landing page" : `@${workspace.username}`}
                    </span>
                  </td>
                  <td data-label="Status">
                    {status === "Active" ? "Active" : <span className="state-paused">{status}</span>}
                  </td>
                  <td className="num" data-label="Total clicks">
                    {formatNumber(workspace.stats.total_clicks)}
                  </td>
                  <td className="num" data-label="Today">
                    {formatNumber(workspace.today_clicks)}
                  </td>
                  <td className="num" data-label="Last 7 days">
                    {formatNumber(workspace.week_clicks)}
                  </td>
                  <td className="num" data-label={`Last ${days} days`}>
                    {formatNumber(workspace.range_clicks)}
                  </td>
                  <td data-label="Share">
                    <div className="share-cell">
                      <span className="share-cell__value">{workspace.share_pct}%</span>
                      <span className="share-cell__track" aria-hidden="true">
                        <span
                          style={{ transform: `scaleX(${Math.min(100, workspace.share_pct) / 100})` }}
                        />
                      </span>
                    </div>
                  </td>
                  <td className="num" data-label="Joins">
                    {workspace.stats.total_joins === null
                      ? "Not synced"
                      : formatNumber(workspace.stats.total_joins)}
                  </td>
                  <td data-label="Last login">
                    {workspace.kind === "primary"
                      ? "Server login"
                      : workspace.last_login_at
                        ? formatRelativeTime(workspace.last_login_at)
                        : "Never"}
                  </td>
                  <td data-label="Actions">
                    <button
                      className="btn-secondary btn-secondary--compact"
                      type="button"
                      onClick={() => onInspect(workspace.id)}
                    >
                      Inspect
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {adminCount === 0 ? (
        <p className="section-note">
          Only the primary page is tracked so far.{" "}
          <button className="text-link text-link--button" type="button" onClick={onCreateAdmin}>
            Create an admin account
          </button>{" "}
          to add a workspace.
        </p>
      ) : null}
    </section>
  );
}

export function OverviewSection({
  role,
  overview,
  superData,
  superError,
  days,
  refreshing,
  onDaysChange,
  onRefresh,
  onRetrySuper,
  onInspectWorkspace,
  onNavigate,
}: OverviewProps) {
  const isSuper = role === "super_admin";
  const view = isSuper ? superData : null;

  if (isSuper && (!view || view.range_days !== days)) {
    if (superError) {
      return (
        <SectionError
          title="Couldn't load workspace data"
          message={superError}
          onRetry={onRetrySuper}
        />
      );
    }
    return <SectionSkeleton label="Loading overview" />;
  }

  const daily = view ? view.daily : overview.daily;
  const totals = totalsFromDaily(daily);
  const stats = overview.stats;
  const statsItems: StatItem[] = isSuper && view
    ? [
        {
          label: "Total clicks",
          value: formatNumber(view.totals.clicks),
          note: `${formatNumber(view.totals.today_clicks)} today, ${formatNumber(view.totals.week_clicks)} in the last 7 days`,
        },
        {
          label: "Telegram joins",
          value: view.totals.joins === null ? "Not synced" : formatNumber(view.totals.joins),
          note:
            view.totals.joins === null
              ? "No workspace has synced joins yet."
              : `Synced across ${view.totals.joins_synced_count} ${
                  view.totals.joins_synced_count === 1 ? "workspace" : "workspaces"
                }.`,
        },
        {
          label: "Active workspaces",
          value: `${formatNumber(view.totals.active_workspaces)} of ${formatNumber(view.totals.workspaces)}`,
          note:
            view.totals.payment_due_workspaces > 0
              ? `${formatNumber(view.totals.payment_due_workspaces)} ${
                  view.totals.payment_due_workspaces === 1 ? "admin is" : "admins are"
                } past the payment date.`
              : "Primary page and every admin page with current payment.",
        },
        {
          label: `Clicks in ${days} days`,
          value: formatNumber(view.totals.range_clicks),
          note: `${formatNumber(totals.average_per_day)} per day on average.`,
        },
      ]
    : [
        {
          label: "Total clicks",
          value: formatNumber(stats.total_clicks),
          note: `${formatNumber(totals.today_clicks)} today, ${formatNumber(totals.week_clicks)} in the last 7 days`,
        },
        {
          label: "Telegram joins",
          value: stats.total_joins === null ? "Not synced" : formatNumber(stats.total_joins),
          note:
            stats.total_joins === null
              ? "Connect join sync in Settings."
              : stats.joins_updated_at
                ? `Updated ${formatRelativeTime(stats.joins_updated_at)}.`
                : "Current chat members.",
        },
        {
          label: "Join rate",
          value: formatJoinRate(stats.total_joins, stats.total_clicks),
          note: joinNote(stats),
        },
        {
          label: `Clicks in ${days} days`,
          value: formatNumber(totals.range_clicks),
          note: `${formatNumber(totals.average_per_day)} per day on average.`,
        },
      ];

  const recent = view ? view.recent.slice(0, 8) : overview.recent.slice(0, 8);

  return (
    <>
      <PageHead
        title="Overview"
        description={
          isSuper
            ? "Clicks across the primary page and every admin workspace."
            : `Clicks and joins for @${overview.workspace.username}.`
        }
        actions={
          <>
            <RangeSelector days={days} onChange={onDaysChange} />
            <RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
          </>
        }
      />

      <StatRow items={statsItems} label="Key metrics" />

      <section className="section-block" aria-labelledby="clicks-title">
        <div className="section-head">
          <div>
            <h2 id="clicks-title">{isSuper ? "Clicks across all pages" : "Clicks over time"}</h2>
            <p>
              {formatNumber(totals.range_clicks)} {totals.range_clicks === 1 ? "click" : "clicks"} in the last{" "}
              {days} days (UTC).
            </p>
          </div>
        </div>
        <ClickChart daily={daily} />
      </section>

      {isSuper && view ? (
        <WorkspaceLedger
          workspaces={view.workspaces}
          days={days}
          onInspect={onInspectWorkspace}
          onCreateAdmin={() => onNavigate("admins")}
        />
      ) : null}

      <section className="section-block" aria-labelledby="recent-preview-title">
        <div className="section-head">
          <div>
            <h2 id="recent-preview-title">Recent activity</h2>
            <p>
              Last {recent.length} tracked {recent.length === 1 ? "click" : "clicks"}.
            </p>
          </div>
          <button className="text-link text-link--button" type="button" onClick={() => onNavigate("activity")}>
            All activity
          </button>
        </div>
        <RecentClicksTable rows={recent} showWorkspace={isSuper} />
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

type AnalyticsProps = {
  role: AdminRole;
  overview: Overview;
  superData: SuperOverview | null;
  superError: string | null;
  detail: WorkspaceDetail | null;
  detailError: string | null;
  days: RangeDays;
  workspaceId: string;
  refreshing: boolean;
  onDaysChange: (days: RangeDays) => void;
  onWorkspaceChange: (id: string) => void;
  onRefresh: () => void;
  onRetrySuper: () => void;
  onRetryDetail: () => void;
};

export function AnalyticsSection({
  role,
  overview,
  superData,
  superError,
  detail,
  detailError,
  days,
  workspaceId,
  refreshing,
  onDaysChange,
  onWorkspaceChange,
  onRefresh,
  onRetrySuper,
  onRetryDetail,
}: AnalyticsProps) {
  const isSuper = role === "super_admin";
  const showAll = isSuper && workspaceId === "all";
  const activeSuper = showAll && superData && superData.range_days === days ? superData : null;
  const activeDetail =
    isSuper && !showAll && detail && detail.workspace.id === workspaceId && detail.range_days === days
      ? detail
      : null;
  const waiting =
    isSuper && (showAll ? !activeSuper && !superError : !activeDetail && !detailError);

  let daily: DailyClicks[] = overview.daily;
  let hourly: HourlyClicks[] = overview.hourly;
  let breakdowns: Breakdowns = overview.breakdowns;
  let recent: RecentRow[] = overview.recent;
  let stats = overview.stats;
  let joinStats: PublicStats = overview.stats;
  let joinsNote = joinNote(overview.stats);
  let title = `@${overview.workspace.username}`;
  let description = `Detailed click analytics for @${overview.workspace.username}.`;

  if (showAll && activeSuper) {
    daily = activeSuper.daily;
    hourly = activeSuper.hourly;
    breakdowns = activeSuper.breakdowns;
    recent = activeSuper.recent;
    stats = {
      total_clicks: activeSuper.totals.clicks,
      total_joins: activeSuper.totals.joins,
      joins_updated_at: null,
      updated_at: null,
    };
    joinStats = stats;
    joinsNote =
      activeSuper.totals.joins === null
        ? "No workspace has synced joins yet."
        : `Synced across ${activeSuper.totals.joins_synced_count} ${
            activeSuper.totals.joins_synced_count === 1 ? "workspace" : "workspaces"
          }.`;
    title = "All workspaces";
    description = "Aggregate performance across the primary page and every admin workspace.";
  } else if (isSuper && activeDetail) {
    daily = activeDetail.daily;
    hourly = activeDetail.hourly;
    breakdowns = activeDetail.breakdowns;
    recent = activeDetail.recent;
    stats = activeDetail.stats;
    joinStats = activeDetail.stats;
    title = activeDetail.workspace.display_name;
    description = `Detailed click analytics for @${activeDetail.workspace.username}.`;
  }

  const totals = isSuper && activeDetail ? activeDetail.totals : totalsFromDaily(daily);
  const statsItems: StatItem[] = [
    {
      label: "Total clicks",
      value: formatNumber(stats.total_clicks),
      note: `${formatNumber(totals.average_per_day)} per day on average in range.`,
    },
    {
      label: `Clicks in ${days} days`,
      value: formatNumber(totals.range_clicks),
      note: `${formatNumber(totals.today_clicks)} today, ${formatNumber(totals.week_clicks)} in the last 7 days.`,
    },
    {
      label: "Active days",
      value: `${formatNumber(totals.active_days)} of ${formatNumber(days)}`,
      note:
        totals.peak_clicks > 0 && totals.peak_day
          ? `Peak ${formatNumber(totals.peak_clicks)} on ${formatDay(totals.peak_day)}.`
          : "No clicks in this range yet.",
    },
    {
      label: "Telegram joins",
      value: joinStats.total_joins === null ? "Not synced" : formatNumber(joinStats.total_joins),
      note: joinsNote,
    },
  ];

  return (
    <>
      <PageHead
        title="Analytics"
        description={description}
        actions={
          <>
            {isSuper ? (
              <WorkspaceSelect
                id="analytics-scope"
                workspaces={superData?.workspaces ?? []}
                value={workspaceId}
                onChange={onWorkspaceChange}
              />
            ) : null}
            <RangeSelector days={days} onChange={onDaysChange} />
            <RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
          </>
        }
      />

      {waiting ? (
        <SectionSkeleton label="Loading analytics" />
      ) : isSuper && showAll && !activeSuper ? (
        <SectionError
          title="Couldn't load workspace analytics"
          message={superError ?? "Workspace analytics could not be loaded. Try again."}
          onRetry={onRetrySuper}
        />
      ) : isSuper && !showAll && !activeDetail ? (
        <SectionError
          title="Couldn't load this workspace"
          message={detailError ?? "The workspace could not be loaded. Try again."}
          onRetry={onRetryDetail}
        />
      ) : (
        <>
          <p className="scope-note">
            Viewing <strong>{title}</strong>.
          </p>

          <StatRow items={statsItems} label="Analytics summary" />

          <section className="section-block" aria-labelledby="daily-title">
            <div className="section-head">
              <div>
                <h2 id="daily-title">Daily clicks</h2>
                <p>
                  {formatNumber(totals.range_clicks)} {totals.range_clicks === 1 ? "click" : "clicks"} in the
                  last {days} days (UTC).
                </p>
              </div>
            </div>
            <ClickChart daily={daily} />
          </section>

          <div className="analytics-grid">
            <section className="section-block" aria-labelledby="hourly-title">
              <div className="section-head">
                <div>
                  <h2 id="hourly-title">Clicks by hour</h2>
                  <p>UTC hour of day across the selected range.</p>
                </div>
              </div>
              <HourlyChart hourly={hourly} />
            </section>

            <section className="section-block" aria-labelledby="breakdowns-title">
              <div className="section-head">
                <div>
                  <h2 id="breakdowns-title">Where clicks come from</h2>
                  <p>Device, country and referrer for the selected range.</p>
                </div>
              </div>
              <div className="breakdowns">
                <BreakdownList title="Device" items={breakdowns.device} />
                <BreakdownList title="Country" items={breakdowns.country} />
                <BreakdownList title="Referrer" items={breakdowns.referrer} />
              </div>
            </section>
          </div>

          <section className="section-block" aria-labelledby="analytics-recent-title">
            <div className="section-head">
              <div>
                <h2 id="analytics-recent-title">Recent clicks</h2>
                <p>
                  Last {recent.length} tracked {recent.length === 1 ? "click" : "clicks"} for {title}.
                </p>
              </div>
            </div>
            <RecentClicksTable rows={recent} showWorkspace={showAll} />
          </section>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

type ActivityProps = {
  role: AdminRole;
  overview: Overview;
  superData: SuperOverview | null;
  superError: string | null;
  detail: WorkspaceDetail | null;
  detailError: string | null;
  workspaceId: string;
  refreshing: boolean;
  onWorkspaceChange: (id: string) => void;
  onRefresh: () => void;
  onRetrySuper: () => void;
  onRetryDetail: () => void;
};

export function ActivitySection({
  role,
  overview,
  superData,
  superError,
  detail,
  detailError,
  workspaceId,
  refreshing,
  onWorkspaceChange,
  onRefresh,
  onRetrySuper,
  onRetryDetail,
}: ActivityProps) {
  const isSuper = role === "super_admin";
  const showAll = isSuper && workspaceId === "all";
  const activeDetail = isSuper && !showAll && detail && detail.workspace.id === workspaceId ? detail : null;
  const waiting =
    (isSuper && showAll && !superData && !superError) ||
    (isSuper && !showAll && !activeDetail && !detailError);

  let rows: RecentRow[] = overview.recent;
  let scopeLabel = `@${overview.workspace.username}`;
  let description = "The latest tracked clicks on this landing page.";

  if (showAll && superData) {
    rows = superData.recent;
    scopeLabel = "all workspaces";
    description = "The latest tracked clicks across every workspace.";
  } else if (isSuper && activeDetail) {
    rows = activeDetail.recent;
    scopeLabel = `@${activeDetail.workspace.username}`;
    description = `The latest tracked clicks for @${activeDetail.workspace.username}.`;
  }

  return (
    <>
      <PageHead
        title="Activity"
        description={description}
        actions={
          <>
            {isSuper ? (
              <WorkspaceSelect
                id="activity-scope"
                workspaces={superData?.workspaces ?? []}
                value={workspaceId}
                onChange={onWorkspaceChange}
              />
            ) : null}
            <RefreshButton refreshing={refreshing} onRefresh={onRefresh} />
          </>
        }
      />

      {waiting ? (
        <SectionSkeleton label="Loading activity" />
      ) : isSuper && showAll && !superData ? (
        <SectionError
          title="Couldn't load activity"
          message={superError ?? "Activity could not be loaded. Try again."}
          onRetry={onRetrySuper}
        />
      ) : isSuper && !showAll && !activeDetail ? (
        <SectionError
          title="Couldn't load this workspace"
          message={detailError ?? "The workspace could not be loaded. Try again."}
          onRetry={onRetryDetail}
        />
      ) : (
        <section className="section-block" aria-labelledby="activity-list-title">
          <div className="section-head">
            <div>
              <h2 id="activity-list-title">Recent clicks</h2>
              <p>
                Last {rows.length} tracked {rows.length === 1 ? "click" : "clicks"} for {scopeLabel}.
              </p>
            </div>
          </div>
          <RecentClicksTable rows={rows} showWorkspace={showAll} />
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

type SettingsProps = {
  role: AdminRole;
  overview: Overview;
  pageUrl: string;
  days: RangeDays;
  linkDraft: string;
  chatIdDraft: string;
  savingLink: boolean;
  linkError: string | null;
  syncing: boolean;
  syncError: string | null;
  copied: boolean;
  onLinkDraftChange: (value: string) => void;
  onChatIdDraftChange: (value: string) => void;
  onSaveLink: (event: FormEvent<HTMLFormElement>) => void;
  onSync: () => void;
  onCopy: () => void;
  onNotify: Notify;
  onRefresh: () => void;
  refreshing: boolean;
};

export function SettingsSection({
  role,
  overview,
  pageUrl,
  days,
  linkDraft,
  chatIdDraft,
  savingLink,
  linkError,
  syncing,
  syncError,
  copied,
  onLinkDraftChange,
  onChatIdDraftChange,
  onSaveLink,
  onSync,
  onCopy,
  onNotify,
  onRefresh,
  refreshing,
}: SettingsProps) {
  const [copiedPage, setCopiedPage] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const serverUrl = overview.telegram.url;
  const saveDisabled = savingLink || !linkDraft.trim() || linkDraft.trim() === serverUrl;
  const isAdminWorkspace = overview.workspace.kind === "admin";

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const handleCopyPage = async () => {
    const ok = await copyText(pageUrl);
    if (!ok) {
      onNotify("Couldn't copy automatically. Select the link and copy it instead.", "error");
      return;
    }
    setCopiedPage(true);
    onNotify("Landing page link copied.");
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => {
      setCopiedPage(false);
      copyTimer.current = null;
    }, 1800);
  };

  const botUsername = overview.bot.username;
  const syncMessage = overview.bot.connected
    ? overview.bot.webhook_configured
      ? "Member changes refresh automatically through the Telegram webhook."
      : "Press Sync now whenever you want a fresh count."
    : !overview.bot.token_configured
      ? "Join sync needs TELEGRAM_BOT_TOKEN configured in the server secrets."
      : isAdminWorkspace
        ? "Use a public t.me/username link, or enter the private channel chat ID in this Settings page."
        : "Add TELEGRAM_CHAT_ID to the server secrets so the bot knows which chat to count.";

  return (
    <>
      <PageHead
        title="Settings"
        description="Share your landing page, change its Telegram destination and refresh Telegram joins."
        actions={<RefreshButton refreshing={refreshing} onRefresh={onRefresh} />}
      />

      <section className="section-block" aria-labelledby="public-page-title">
        <div className="section-head">
          <div>
            <h2 id="public-page-title">Public landing page</h2>
            <p>
              {role === "super_admin"
                ? "This is the primary page. Every click on it is counted here."
                : "Share this link so clicks are counted for your workspace."}
            </p>
          </div>
        </div>
        {overview.workspace.is_payment_due ? (
          <p className="notice notice--warning" role="status">
            Your public link is paused because the payment date has passed. Contact the super admin to
            renew it.
          </p>
        ) : null}
        <div className="copy-row">
          <input
            id="public-page-url"
            name="public-page-url"
            type="text"
            readOnly
            value={pageUrl}
            onFocus={(event) => event.currentTarget.select()}
            aria-label="Public landing page URL"
          />
          <button
            type="button"
            className={`icon-btn${copiedPage ? " is-copied" : ""}`}
            onClick={() => void handleCopyPage()}
            aria-label={copiedPage ? "Landing page link copied" : "Copy landing page link"}
            title={copiedPage ? "Copied" : "Copy link"}
          >
            {copiedPage ? <CheckIcon size={17} /> : <CopyIcon size={17} />}
          </button>
          <a
            className="btn-secondary"
            href={pageUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="Open public landing page in a new tab"
          >
            <ExternalLinkIcon size={16} />
            <span>Open</span>
          </a>
        </div>
      </section>

      <section className="section-block" aria-labelledby="destination-title">
        <div className="section-head">
          <div>
            <h2 id="destination-title">Telegram link</h2>
            <p>Where the Join button sends visitors. Changes go live immediately, with no redeploy.</p>
          </div>
        </div>

        {overview.telegram.is_placeholder ? (
          <p className="notice notice--warning" role="status">
            You are using the placeholder link. Replace it before sharing your page.
          </p>
        ) : null}

        <div className="current-link">
          <div className="current-link__head">
            <span>Live link</span>
            <span className="muted">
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
              aria-label={copied ? "Telegram link copied" : "Copy live Telegram link"}
              title={copied ? "Copied" : "Copy link"}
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
            <button className="btn-primary btn-primary--compact" type="submit" disabled={saveDisabled}>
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
              Works with t.me/your_channel, t.me/+inviteHash or a bot start link. Only t.me links are
              accepted.
            </p>
          )}
        </form>

        {role === "admin" ? (
          <form
            className="link-form"
            style={{ marginTop: "var(--space-md)" }}
            onSubmit={onSaveLink}
            noValidate
          >
            <label htmlFor="telegram-private-chat-id">Private channel chat ID (admin only)</label>
            <div className="link-form__row">
              <input
                id="telegram-private-chat-id"
                name="telegram_private_chat_id"
                type="text"
                value={chatIdDraft}
                onChange={(event) => onChatIdDraftChange(event.target.value)}
                placeholder="-1001234567890"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={savingLink}
                aria-describedby="telegram-private-chat-id-help"
              />
              <button
                className="btn-primary btn-primary--compact"
                type="submit"
                disabled={savingLink || !chatIdDraft.trim() || chatIdDraft.trim() === (overview.telegramChatId ?? "")}
              >
                {savingLink ? (
                  <>
                    <span className="spinner spinner--small" aria-hidden="true" />
                    Saving
                  </>
                ) : (
                  "Save chat ID"
                )}
              </button>
            </div>
            <p className="field-help" id="telegram-private-chat-id-help">
              Enter this only for a private t.me/+invite link. Public t.me/username channels do not need a chat ID.
            </p>
          </form>
        ) : null}
      </section>

      <section className="section-block" aria-labelledby="sync-title">
        <div className="section-head">
          <div>
            <h2 id="sync-title">Join sync</h2>
            <p>Pull the current Telegram member count into this workspace.</p>
          </div>
          <span className={overview.bot.connected ? "state-ok" : "state-muted"}>
            {overview.bot.connected ? "Connected" : "Not connected"}
          </span>
        </div>

        <p className="section-text">{syncMessage}</p>

        {botUsername ? (
          <p className="section-text">
            Add{" "}
            <a
              className="text-link"
              href={`https://t.me/${botUsername}`}
              target="_blank"
              rel="noreferrer"
            >
              @{botUsername}
            </a>{" "}
            as an administrator in this channel, then use Sync now once. Later join and leave updates
            arrive automatically through the webhook.
          </p>
        ) : null}

        <div className="sync-row">
          <span className="muted">
            {overview.stats.joins_updated_at ? (
              <>
                Last synced{" "}
                <time dateTime={overview.stats.joins_updated_at} title={formatFullDate(overview.stats.joins_updated_at)}>
                  {formatRelativeTime(overview.stats.joins_updated_at)}
                </time>
              </>
            ) : (
              "Never synced"
            )}
          </span>
          <button
            className="btn-secondary"
            type="button"
            onClick={onSync}
            disabled={syncing || !overview.bot.connected}
          >
            {syncing ? (
              <>
                <span className="spinner spinner--small spinner--dark" aria-hidden="true" />
                Syncing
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

      <p className="section-note">
        Clicks are grouped in UTC. Current range: last {days} days. Last updated{" "}
        {formatRelativeTime(overview.stats.updated_at)}.
      </p>
    </>
  );
}
