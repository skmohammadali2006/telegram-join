import { useEffect, useRef, useState, type MouseEvent } from "react";
import { BrandMark, PlaneIcon } from "../components/Brand";
import { fallbackTelegramUrl } from "../lib/config";
import { normalizeAdminSlug, requestTelegramDestination } from "../lib/track";

function readAdminSlug(): string | null {
  try {
    return normalizeAdminSlug(new URLSearchParams(window.location.search).get("admin"));
  } catch {
    return null;
  }
}

export function LandingPage() {
  const [opening, setOpening] = useState(false);
  const openingRef = useRef(false);
  const adminSlugRef = useRef<string | null>(readAdminSlug());

  // Restore the button when the visitor comes back via the browser's back button.
  useEffect(() => {
    const handlePageShow = () => {
      openingRef.current = false;
      setOpening(false);
    };
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  const handleJoin = (event: MouseEvent<HTMLAnchorElement>) => {
    // Respect modified clicks (new tab, copy link, etc.) and let the anchor's
    // href handle them with the fallback Telegram destination.
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    event.preventDefault();
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);

    void (async () => {
      const destination = await requestTelegramDestination(adminSlugRef.current);
      window.location.assign(destination);
    })();
  };

  return (
    <div className="landing">
      <header className="landing__header">
        <div className="landing__brand">
          <BrandMark size={32} />
          <span>Telegram Join</span>
        </div>
      </header>

      <main className="landing__main">
        <section className="landing__card" aria-labelledby="landing-title">
          <h1 id="landing-title" className="landing__title">
            Join us on Telegram.
          </h1>
          <p className="landing__sub">One tap opens the conversation.</p>

          <div className="landing__cta">
            <a
              className="join-button"
              href={fallbackTelegramUrl}
              onClick={handleJoin}
              aria-busy={opening}
              data-opening={opening ? "true" : undefined}
            >
              <PlaneIcon size={22} className="join-button__plane" />
              <span className="join-button__label">
                {opening ? "Opening Telegram" : "Join on Telegram"}
              </span>
              {opening ? (
                <span className="spinner join-button__spinner" aria-hidden="true" />
              ) : null}
            </a>
            <p className="landing__note" role="status" aria-live="polite">
              {opening ? "Taking you to Telegram…" : "Opens in the Telegram app or browser"}
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
