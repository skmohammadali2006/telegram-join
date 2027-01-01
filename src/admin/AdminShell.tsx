import type { ReactNode } from "react";
import { BrandMark } from "../components/Brand";
import {
  ActivityIcon,
  BarChartIcon,
  ExternalLinkIcon,
  LayoutIcon,
  LogOutIcon,
  SettingsIcon,
} from "../components/Icons";
import { landingHref } from "../lib/paths";
import type { LiveStatus } from "../lib/realtime";

export type SectionId = "overview" | "clicks" | "activity" | "settings";

const NAV_ITEMS = [
  { id: "overview", label: "Overview", icon: LayoutIcon },
  { id: "clicks", label: "Clicks", icon: BarChartIcon },
  { id: "activity", label: "Activity", icon: ActivityIcon },
  { id: "settings", label: "Settings", icon: SettingsIcon },
] as const;

type ShellProps = {
  active: SectionId;
  onNavigate: (section: SectionId) => void;
  live: LiveStatus;
  onLogout: () => void;
  children: ReactNode;
};

function Sidebar({ active, onNavigate, live, onLogout }: Omit<ShellProps, "children">) {
  return (
    <aside className="sidebar">
      <div className="sidebar__brand">
        <BrandMark size={36} />
        <div className="sidebar__brand-text">
          <span className="sidebar__name">Telegram Join</span>
          <span className="sidebar__role">Admin</span>
        </div>
      </div>

      <nav className="sidebar__nav" aria-label="Dashboard sections">
        <p className="sidebar__group">Workspace</p>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <a
              key={item.id}
              href={`#${item.id}`}
              className={`sidebar__nav-item${isActive ? " is-active" : ""}`}
              aria-current={isActive ? "page" : undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
                  return;
                }
                event.preventDefault();
                onNavigate(item.id);
              }}
            >
              <Icon size={18} />
              <span>{item.label}</span>
            </a>
          );
        })}
      </nav>

      <div className="sidebar__bottom">
        <div className={`sidebar__live sidebar__live--${live}`}>
          <span className="sidebar__live-dot" aria-hidden="true" />
          <div>
            <strong>
              {live === "live" ? "Live tracking" : live === "connecting" ? "Connecting live feed" : "Auto-refresh on"}
            </strong>
            <span>
              {live === "live"
                ? "Clicks and joins update in real time."
                : "Counts refresh every 20 seconds."}
            </span>
          </div>
        </div>

        <a className="sidebar__utility" href={landingHref} target="_blank" rel="noreferrer">
          <ExternalLinkIcon size={17} />
          <span>View landing page</span>
        </a>
        <button className="sidebar__utility sidebar__utility--button" type="button" onClick={onLogout}>
          <LogOutIcon size={17} />
          <span>Sign out</span>
        </button>
      </div>
    </aside>
  );
}

function MobileBar({ onLogout }: { onLogout: () => void }) {
  return (
    <header className="mobilebar">
      <div className="mobilebar__brand">
        <BrandMark size={28} />
        <span>Telegram Join</span>
        <span className="mobilebar__role">Admin</span>
      </div>
      <div className="mobilebar__actions">
        <a href={landingHref} target="_blank" rel="noreferrer" aria-label="View landing page">
          <ExternalLinkIcon size={19} />
        </a>
        <button type="button" onClick={onLogout} aria-label="Sign out">
          <LogOutIcon size={19} />
        </button>
      </div>
    </header>
  );
}

export function AdminShell({ active, onNavigate, live, onLogout, children }: ShellProps) {
  return (
    <div className="admin">
      <a className="skip-link" href="#admin-main">
        Skip to dashboard
      </a>
      <Sidebar active={active} onNavigate={onNavigate} live={live} onLogout={onLogout} />
      <MobileBar onLogout={onLogout} />
      <div className="admin__main" id="admin-main">
        {children}
      </div>
    </div>
  );
}
