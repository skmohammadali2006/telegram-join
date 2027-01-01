import type { CSSProperties } from "react";
import type { DailyClicks } from "../lib/adminApi";
import { formatDay, formatNumber } from "../lib/format";

function niceMax(value: number): number {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

export function ClickChart({ daily }: { daily: DailyClicks[] }) {
  if (daily.length === 0) {
    return <p className="chart-empty">No click data yet. It will appear after the first tracked click.</p>;
  }

  const days = daily.length;
  const total = daily.reduce((sum, item) => sum + item.clicks, 0);
  const yMax = niceMax(Math.max(0, ...daily.map((item) => item.clicks)));

  return (
    <figure className="chart">
      <figcaption className="sr-only">
        Daily clicks for the last {days} days, oldest to newest. Total: {formatNumber(total)}{" "}
        {total === 1 ? "click" : "clicks"}.
      </figcaption>

      <div className="chart__plot" aria-hidden="true" style={{ "--days": days } as CSSProperties}>
        <div className="chart__grid">
          <span className="chart__grid-line" style={{ bottom: "100%" }}>
            <em>{formatNumber(yMax)}</em>
          </span>
          <span className="chart__grid-line" style={{ bottom: "50%" }}>
            <em>{formatNumber(yMax / 2)}</em>
          </span>
          <span className="chart__grid-line" style={{ bottom: "0%" }}>
            <em>0</em>
          </span>
        </div>

        <ol className="chart__bars">
          {daily.map((item, index) => {
            const isToday = index === days - 1;
            const showLabel = isToday || index % 3 === 0;
            const height = item.clicks > 0 ? Math.max(4, (item.clicks / yMax) * 100) : 0;
            const title = `${formatDay(item.day)}: ${formatNumber(item.clicks)} ${
              item.clicks === 1 ? "click" : "clicks"
            }`;

            return (
              <li
                key={item.day}
                className={`chart__bar-wrap${isToday ? " is-today" : ""}${
                  item.clicks === 0 ? " is-empty" : ""
                }`}
              >
                <div className="chart__bar-area">
                  <div className="chart__bar" style={{ "--bar": height / 100 } as CSSProperties} title={title}>
                    <span className="chart__tooltip">{formatNumber(item.clicks)}</span>
                  </div>
                </div>
                <span className="chart__xlabel">{showLabel ? (isToday ? "Today" : formatDay(item.day)) : ""}</span>
              </li>
            );
          })}
        </ol>
      </div>

      {total === 0 ? (
        <p className="chart__empty">
          <strong>No clicks yet.</strong> They&rsquo;ll appear here the moment someone taps Join.
        </p>
      ) : null}

      <ol className="sr-only">
        {daily.map((item) => (
          <li key={item.day}>
            {formatDay(item.day)}: {formatNumber(item.clicks)} {item.clicks === 1 ? "click" : "clicks"}
          </li>
        ))}
      </ol>
    </figure>
  );
}
