export const MAX_MONTHLY_FEE_CENTS = 100_000_000;
export const CURRENCY_RE = /^[A-Z]{3}$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** UTC calendar day as YYYY-MM-DD. */
export function utcDateString(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * A payment schedule is due once its paid-until date is before today's UTC
 * date. A missing date means no payment schedule is set, so it never expires.
 */
export function isPaymentDue(
  paidUntil: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!paidUntil || !DATE_RE.test(paidUntil)) return false;
  return paidUntil < utcDateString(now);
}

export function validatePaidUntil(
  value: unknown,
): { ok: true; value: string | null } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  if (!DATE_RE.test(trimmed)) return { ok: false };
  const year = Number(trimmed.slice(0, 4));
  if (year < 2000 || year > 2100) return { ok: false };
  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

export function validateMonthlyFeeCents(
  value: unknown,
): { ok: true; value: number } | { ok: false } {
  if (value === null || value === undefined || value === "") return { ok: true, value: 0 };
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(numeric) || !Number.isInteger(numeric)) return { ok: false };
  if (numeric < 0 || numeric > MAX_MONTHLY_FEE_CENTS) return { ok: false };
  return { ok: true, value: numeric };
}

export function validateCurrency(value: unknown): { ok: true; value: string } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, value: "USD" };
  if (typeof value !== "string") return { ok: false };
  const clean = value.trim().toUpperCase();
  if (!clean) return { ok: true, value: "USD" };
  if (!CURRENCY_RE.test(clean)) return { ok: false };
  return { ok: true, value: clean };
}
