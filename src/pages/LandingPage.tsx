import { useEffect, useRef, useState } from "react";
import { BrandMark } from "../components/Brand";
import { fallbackTelegramUrl } from "../lib/config";
import {
  normalizeAdminSlug,
  recordTelegramClick,
  requestTelegramPreview,
} from "../lib/track";

function readAdminSlug(): string | null {
  try {
    return normalizeAdminSlug(new URLSearchParams(window.location.search).get("admin"));
  } catch {
    return null;
  }
}

export function LandingPage() {
  const [telegramUrl, setTelegramUrl] = useState<string | null>(null);
  const [channelTitle, setChannelTitle] = useState<string | null>(null);
  const [status, setStatus] = useState("Finding your Telegram channel...");
  const adminSlugRef = useRef<string | null>(readAdminSlug());
  const redirectStarted = useRef(false);
  const clickTracked = useRef(false);

  useEffect(() => {
    let active = true;

    void (async () => {
      const preview = await requestTelegramPreview(adminSlugRef.current);
      if (!active || redirectStarted.current) return;

      if (!preview) {
        setStatus(
          adminSlugRef.current
            ? "Couldn't load this workspace's Telegram destination. Please try again."
            : "Couldn't load the Telegram destination. Please try again.",
        );
        return;
      }

      redirectStarted.current = true;
      setTelegramUrl(preview.url);
      setChannelTitle(preview.title);

      // Count the landing-page visit once. Tracking never controls navigation.
      if (!clickTracked.current) {
        clickTracked.current = true;
        recordTelegramClick(adminSlugRef.current);
      }

      setStatus("Opening Telegram...");
      // Use Telegram's HTTPS invite URL. Android and iOS can hand this link to
      // the installed app, while desktop or browsers without the app open web.
      window.location.replace(preview.url);
    })();

    return () => {
      active = false;
    };
  }, []);

  const fallbackUrl = telegramUrl ?? (adminSlugRef.current ? null : fallbackTelegramUrl);

  return (
    <div className="landing">
      <header className="landing__header">
        <div className="landing__brand">
          <BrandMark size={32} />
          <span>Telegram Join</span>
        </div>
      </header>

      <main className="landing__main">
        <section className="landing__card" aria-live="polite">
          <div className="landing__identity">
            <span className="landing__logo landing__logo--fallback" aria-hidden="true">
              <span className="spinner" />
            </span>
            <div className="landing__intro">
              <h1 className="landing__title">{channelTitle ? `Opening ${channelTitle}` : "Opening Telegram"}</h1>
              <p className="landing__description">{status}</p>
            </div>
          </div>

          {fallbackUrl ? (
            <div className="landing__cta">
              <a className="join-button" href={fallbackUrl}>
                <span className="join-button__label">Continue to Telegram</span>
              </a>
            </div>
          ) : null}
        </section>
      </main>
    </div>
  );
}
