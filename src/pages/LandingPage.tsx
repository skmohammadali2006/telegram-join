import { useEffect, useRef, useState, type MouseEvent } from "react";
import { BrandMark, PlaneIcon } from "../components/Brand";
import { ArrowRightIcon } from "../components/Icons";
import { fallbackTelegramUrl } from "../lib/config";
import { requestTelegramDestination } from "../lib/track";

export function LandingPage() {
  const [opening, setOpening] = useState(false);
  const openingRef = useRef(false);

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
      const destination = await requestTelegramDestination();
      window.location.assign(destination);
    })();
  };

  return (
    <div className="landing">
      <div className="landing__backdrop" aria-hidden="true">
        <div className="landing__grid" />
        <div className="landing__orb landing__orb--one" />
        <div className="landing__orb landing__orb--two" />
        <div className="landing__ring landing__ring--one" />
        <div className="landing__ring landing__ring--two" />
        <span className="landing__dots" />
        <svg className="landing__trail" viewBox="0 0 520 420" fill="none">
          <path
            d="M14 404c108-46 126-112 216-118 90-6 128-74 198-126 34-25 56-56 76-112"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeDasharray="3 10"
            strokeLinecap="round"
          />
          <circle cx="14" cy="404" r="5" fill="currentColor" />
          <g transform="translate(462 14) scale(0.6) rotate(8 32 32)">
            <path
              d="M49.4 17.9 14.9 31.2c-1.6.6-1.6 1.6-.3 2l8.8 2.8 3.4 10.3c.4 1.1.2 1.6 1.4 1.6.9 0 1.3-.4 1.8-.9l4.3-4.2 8.9 6.6c1.6.9 2.8.4 3.2-1.5l5.8-27.4c.6-2.5-1-3.6-2.8-2.6Z"
              fill="currentColor"
            />
          </g>
        </svg>
      </div>

      <header className="landing__header">
        <div className="landing__brand">
          <BrandMark size={30} />
          <span>Telegram Join</span>
        </div>
      </header>

      <main className="landing__main">
        <div className="landing__content">
          <div className="landing__emblem-wrap">
            <span className="landing__emblem-halo" aria-hidden="true" />
            <span className="landing__orbit" aria-hidden="true">
              <span className="landing__orbit-dot" />
            </span>
            <div className="landing__emblem">
              <PlaneIcon size={42} />
            </div>
          </div>

          <p className="landing__eyebrow">
            <span className="landing__pulse" aria-hidden="true" />
            You&rsquo;re invited
          </p>

          <h1 className="landing__title">
            Join us on <em>Telegram.</em>
          </h1>

          <p className="landing__sub">
            One tap opens the conversation. Stay close to the updates, ideas, and people that
            matter.
          </p>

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
              ) : (
                <ArrowRightIcon size={20} className="join-button__arrow" />
              )}
            </a>
            <p className="landing__note" role="status" aria-live="polite">
              {opening ? "Taking you to Telegram…" : "Opens in the Telegram app or browser"}
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
