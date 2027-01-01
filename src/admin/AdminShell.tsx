import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { BrandMark } from "../components/Brand";
import { ExternalLinkIcon, LogOutIcon } from "../components/Icons";
import type { AdminRole } from "../lib/adminApi";
import { landingHref } from "../lib/paths";
import type { LiveStatus } from "../lib/realtime";

export type SectionId = "overview" | "clicks" | "activity" | "admins" | "settings";

const NAV_ITEMS: { id: SectionId; label: string; superOnly?: boolean }[] = [
  { id: "overview", label: "Overview" },
  { id: "clicks", label: "Analytics" },
  { id: "activity", label: "Activity" },
  { id: "admins", label: "Admins", superOnly: true },
  { id: "settings", label: "Settings" },
];

type ShellProps = {
  active: SectionId;
  onNavigate: (section: SectionId) => void;
  live: LiveStatus;
  role: AdminRole;
  displayName: string;
  username: string;
  onLogout: () => void;
  children: ReactNode;
};

export function AdminShell({
  active,
  onNavigate,
  live,
  role,
  displayName,
  username,
  onLogout,
  children,
}: ShellProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const navRef = useRef<HTMLDivElement>(null);
  const navItems = NAV_ITEMS.filter((item) => !item.superOnly || role === "super_admin");
  const currentLabel = navItems.find((item) => item.id === active)?.label ?? "Overview";

  useEffect(() => {
    setMenuOpen(false);
  }, [active]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    const handlePointer = (event: PointerEvent) => {
      if (navRef.current && !navRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("keydown", handleKey);
    document.addEventListener("pointerdown", handlePointer);
    return () => {
      document.removeEventListener("keydown", handleKey);
      document.removeEventListener("pointerdown", handlePointer);
    };
  }, [menuOpen]);

  const handleNavClick = (event: MouseEvent<HTMLAnchorElement>, section: SectionId) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    setMenuOpen(false);
    onNavigate(section);
  };

  const liveLabel = live === "live" ? "Live" : live === "connecting" ? "Connecting" : "Auto-refresh";

  return (
    <div className="admin">
      <a className="skip-link" href="#admin-main">
        Skip to dashboard
      </a>

      <header className="admin-header">
        <div className="admin-header__bar">
          <a
            className="admin-header__brand"
            href="#overview"
            onClick={(event) => handleNavClick(event, "overview")}
          >
            <BrandMark size={30} />
            <span>Telegram Join</span>
          </a>

          <div className="admin-header__who">
            <span className="admin-header__role">
              {role === "super_admin" ? "Super admin" : "Admin"}
            </span>
            <span className="admin-header__name" title={`@${username}`}>
              {displayName}
            </span>
          </div>

          <div className="admin-header__actions">
            <span className={`admin-header__live admin-header__live--${live}`}>{liveLabel}</span>
            <a
              className="admin-header__link"
              href={landingHref}
              target="_blank"
              rel="noreferrer"
              aria-label="Open landing page in a new tab"
              title="Landing page"
            >
              <ExternalLinkIcon size={16} />
              <span>Landing page</span>
            </a>
            <button
              className="admin-header__link admin-header__link--button"
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOutIcon size={16} />
              <span>Sign out</span>
            </button>
          </div>
        </div>

        <div className="admin-nav" ref={navRef}>
          <div className="admin-nav__inner">
            <button
              type="button"
              className="admin-nav__toggle"
              aria-expanded={menuOpen}
              aria-controls="admin-nav-links"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <span className="admin-nav__toggle-label">Sections</span>
              <span className="admin-nav__current">{currentLabel}</span>
            </button>

            <nav
              id="admin-nav-links"
              className={`admin-nav__links${menuOpen ? " is-open" : ""}`}
              aria-label="Dashboard sections"
            >
              {navItems.map((item) => {
                const isActive = active === item.id;
                return (
                  <a
                    key={item.id}
                    href={`#${item.id}`}
                    className={`admin-nav__link${isActive ? " is-active" : ""}`}
                    aria-current={isActive ? "page" : undefined}
                    onClick={(event) => handleNavClick(event, item.id)}
                  >
                    {item.label}
                  </a>
                );
              })}
            </nav>
          </div>
        </div>
      </header>

      <div className="admin__main" id="admin-main">
        {children}
      </div>
    </div>
  );
}
