/** Base-aware paths so the app works at a domain root and under a GitHub Pages subpath. */
function normalizeBase(raw: string): string {
  if (!raw || raw === "/") return "/";
  const withLead = raw.startsWith("/") ? raw : `/${raw}`;
  return withLead.endsWith("/") ? withLead : `${withLead}/`;
}

export const appBase = normalizeBase(import.meta.env.BASE_URL);

/** Landing page URL for the current deploy target. */
export const landingHref = appBase;

/** Build a hash-free asset URL relative to the deployed base. */
export function assetHref(path: string): string {
  return `${appBase}${path.replace(/^\/+/, "")}`;
}
