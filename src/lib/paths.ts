/** Base-aware paths so the app works at a domain root and under a GitHub Pages subpath. */
function normalizeBase(raw: string | undefined): string {
  if (!raw || raw === "/") return "/";
  const withLead = raw.startsWith("/") ? raw : `/${raw}`;
  return withLead.endsWith("/") ? withLead : `${withLead}/`;
}

export const appBase = normalizeBase(import.meta.env?.BASE_URL);

/** Landing page URL for the current deploy target. */
export const landingHref = appBase;

/** Build a hash-free asset URL relative to the deployed base. */
export function assetHref(path: string): string {
  return `${appBase}${path.replace(/^\/+/, "")}`;
}

export type WorkspaceLandingRole = "super_admin" | "admin";

/**
 * The one public landing URL for a workspace, shared by the dashboard header
 * button and the Settings "Public landing page" field so they always match:
 * the super admin gets the bare primary page, every other admin gets their
 * own ?admin=<slug> page.
 */
export function workspaceLandingHref(
  role: WorkspaceLandingRole,
  slug: string | null | undefined,
): string {
  const clean = (slug ?? "").trim().toLowerCase();
  if (role === "super_admin" || !clean) return landingHref;
  return `${landingHref}?admin=${encodeURIComponent(clean)}`;
}
