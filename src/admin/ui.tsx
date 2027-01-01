import type { CSSProperties, ReactNode } from "react";
import { RefreshIcon } from "../components/Icons";
import type {
  BreakdownItem,
  DailyClicks,
  HourlyClicks,
  WorkspaceTotals,
} from "../lib/adminApi";
import { formatNumber } from "../lib/format";

export const RANGE_OPTIONS = [7, 14, 30, 90] as const;
export type RangeDays = (typeof RANGE_OPTIONS)[number];

export function isRangeDays(value: unknown): value is RangeDays {
  return RANGE_OPTIONS.includes(Number(value) as RangeDays);
}

export function workspaceStatusLabel(workspace: {
  kind?: "primary" | "admin";
  is_active: boolean;
  is_payment_due?: boolean;
}): string {
  if (workspace.kind === "primary") return "Active";
  if (!workspace.is_active) return "Paused";
  if (workspace.is_payment_due) return "Payment due";
  return "Active";
}

export function totalsFromDaily(daily: DailyClicks[]): WorkspaceTotals {
  const rangeClicks = daily.reduce((sum, item) => sum + item.clicks, 0);
  const todayClicks = daily.length ? daily[daily.length - 1].clicks : 0;
  const weekClicks = daily.slice(-7).reduce((sum, item) => sum + item.clicks, 0);
  const peak = daily.reduce(
    (best, item) => (item.clicks > best.clicks ? item : best),
    { day: daily[0]?.day ?? "", clicks: 0 },
  );
  const activeDays = daily.filter((item) => item.clicks > 0).length;
  return {
    range_clicks: rangeClicks,
    today_clicks: todayClicks,
    week_clicks: weekClicks,
    average_per_day: daily.length ? Math.round((rangeClicks / daily.length) * 10) / 10 : 0,
    peak_day: peak.day,
    peak_clicks: peak.clicks,
    active_days: activeDays,
  };
}

export function PageHead({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="page-head__copy">
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {actions ? <div className="page-head__actions">{actions}</div> : null}
    </header>
  );
}

export function RangeSelector({
  days,
  onChange,
  label = "Time range",
}: {
  days: RangeDays;
  onChange: (days: RangeDays) => void;
  label?: string;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {RANGE_OPTIONS.map((option) => (
        <button
          key={option}
          type="button"
          className={`segmented__button${days === option ? " is-active" : ""}`}
          aria-pressed={days === option}
          onClick={() => onChange(option)}
        >
          {option} days
        </button>
      ))}
    </div>
  );
}

export function RefreshButton({
  refreshing,
  onRefresh,
}: {
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <button
      className="btn-secondary"
      type="button"
      onClick={onRefresh}
      disabled={refreshing}
      aria-label="Refresh dashboard"
    >
      <RefreshIcon size={16} className={refreshing ? "spin" : undefined} />
      <span>{refreshing ? "Refreshing" : "Refresh"}</span>
    </button>
  );
}

export type StatItem = {
  label: string;
  value: ReactNode;
  note?: ReactNode;
};

export function StatRow({ items, label }: { items: StatItem[]; label: string }) {
  return (
    <dl className="stat-row" aria-label={label}>
      {items.map((item) => (
        <div className="stat" key={item.label}>
          <dt className="stat__label">{item.label}</dt>
          <dd className="stat__value">{item.value}</dd>
          {item.note ? <p className="stat__note">{item.note}</p> : null}
        </div>
      ))}
    </dl>
  );
}

export function BreakdownList({
  title,
  items,
}: {
  title: string;
  items: BreakdownItem[];
}) {
  const max = Math.max(1, ...items.map((item) => item.clicks));
  return (
    <div className="breakdown">
      <h3>{title}</h3>
      {items.length === 0 ? (
        <p className="muted breakdown__empty">No clicks in this range.</p>
      ) : (
        <ul className="breakdown__list">
          {items.map((item) => (
            <li className="breakdown__row" key={item.label}>
              <span className="breakdown__label" title={item.label}>
                {item.label}
              </span>
              <span className="breakdown__value">{formatNumber(item.clicks)}</span>
              <span className="breakdown__track" aria-hidden="true">
                <span style={{ transform: `scaleX(${item.clicks / max})` }} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function HourlyChart({ hourly }: { hourly: HourlyClicks[] }) {
  const total = hourly.reduce((sum, item) => sum + item.clicks, 0);
  const max = Math.max(1, ...hourly.map((item) => item.clicks));

  if (hourly.length === 0) {
    return <p className="chart-empty">No hourly data yet.</p>;
  }

  return (
    <figure className="chart chart--hourly">
      <figcaption className="sr-only">
        Clicks by hour of day in UTC. Busiest hour total is {formatNumber(max)}. Total:{" "}
        {formatNumber(total)} {total === 1 ? "click" : "clicks"}.
      </figcaption>

      <div className="chart-scroll">
        <div
          className="chart__plot"
          aria-hidden="true"
          style={{ "--days": 24, "--chart-min": "360px" } as CSSProperties}
        >
          <div className="chart__grid">
            <span className="chart__grid-line" style={{ bottom: "100%" }}>
              <em>{formatNumber(max)}</em>
            </span>
            <span className="chart__grid-line" style={{ bottom: "0%" }}>
              <em>0</em>
            </span>
          </div>
          <ol className="chart__bars chart__bars--hourly">
            {hourly.map((item) => {
              const height = item.clicks > 0 ? Math.max(4, (item.clicks / max) * 100) : 0;
              const title = `${String(item.hour).padStart(2, "0")}:00 UTC: ${formatNumber(item.clicks)} ${
                item.clicks === 1 ? "click" : "clicks"
              }`;
              return (
                <li key={item.hour} className={`chart__bar-wrap${item.clicks === 0 ? " is-empty" : ""}`}>
                  <div className="chart__bar-area">
                    <div className="chart__bar" style={{ "--bar": height / 100 } as CSSProperties} title={title}>
                      <span className="chart__tooltip">{formatNumber(item.clicks)}</span>
                    </div>
                  </div>
                  <span className="chart__xlabel">
                    {item.hour % 6 === 0 ? `${String(item.hour).padStart(2, "0")}:00` : ""}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      <ol className="sr-only">
        {hourly.map((item) => (
          <li key={item.hour}>
            {String(item.hour).padStart(2, "0")}:00 UTC: {formatNumber(item.clicks)}{" "}
            {item.clicks === 1 ? "click" : "clicks"}
          </li>
        ))}
      </ol>
    </figure>
  );
}
