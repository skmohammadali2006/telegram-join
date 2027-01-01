const numberFormatter = new Intl.NumberFormat("en-US");
const relativeFormatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const dayFormatter = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const fullFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const clockFormatter = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

export function formatNumber(value: number): string {
  return numberFormatter.format(Math.max(0, Math.trunc(value)));
}

export function formatMoney(cents: number, currency = "USD"): string {
  const safeCents = Math.max(0, Math.trunc(Number.isFinite(cents) ? cents : 0));
  const amount = safeCents / 100;
  const whole = safeCents % 100 === 0;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
    }).format(amount);
  } catch {
    return `${numberFormatter.format(amount)} ${currency || "USD"}`;
  }
}

export function formatJoinRate(joins: number | null, clicks: number): string {
  if (joins === null || clicks <= 0) return "—";
  const rate = (joins / clicks) * 100;
  if (rate >= 1000) return `${numberFormatter.format(Math.round(rate))}%`;
  const rounded = Math.round(rate * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
}

export function joinRatePercent(joins: number | null, clicks: number): number {
  if (joins === null || clicks <= 0) return 0;
  return Math.min(100, Math.max(0, (joins / clicks) * 100));
}

/** Friendly relative time, e.g. "just now", "4 minutes ago", "Yesterday". */
export function formatRelativeTime(iso: string | null | undefined, nowMs: number = Date.now()): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  const time = date.getTime();
  if (Number.isNaN(time)) return "Never";

  const diffSeconds = Math.round((time - nowMs) / 1000);
  const abs = Math.abs(diffSeconds);
  if (abs < 45) return "just now";
  if (abs < 60 * 60) return relativeFormatter.format(Math.round(diffSeconds / 60), "minute");
  if (abs < 24 * 60 * 60) return relativeFormatter.format(Math.round(diffSeconds / 3600), "hour");
  if (abs < 7 * 24 * 60 * 60) return relativeFormatter.format(Math.round(diffSeconds / 86400), "day");
  return dayFormatter.format(date);
}

export function formatFullDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : fullFormatter.format(date);
}

export function formatClock(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : clockFormatter.format(date);
}

/** "2027-01-01" → "Jan 1" (parsed as a calendar day in UTC, never local-shifted). */
export function formatDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return day;
  return dayFormatter.format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
}

export function greetingForNow(now: Date = new Date()): string {
  const hour = now.getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}
