import { useEffect, useRef, useState } from "react";
import { BrandMark, PlaneIcon } from "../components/Brand";
import { fallbackTelegramUrl } from "../lib/config";
import {
  normalizeAdminSlug,
  recordTelegramClick,
  requestTelegramPreview,
  type TelegramPreview,
} from "../lib/track";
import { publicTelegramUsername } from "../lib/telegram";

const AUTO_REDIRECT_DELAY_MS = 7000;

function readAdminSlug(): string | null {
  try {
    return normalizeAdminSlug(new URLSearchParams(window.location.search).get("admin"));
  } catch {
    return null;
  }
}

export function LandingPage() {
  const [preview, setPreview] = useState<TelegramPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewError, setPreviewError] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [autoRedirectPending, setAutoRedirectPending] = useState(false);
  const [retry, setRetry] = useState(0);
  const adminSlugRef = useRef<string | null>(readAdminSlug());
  const clickTracked = useRef(false);
  const redirectStarted = useRef(false);
  const redirectTimer = useRef<number | null>(null);

  useEffect(() => {
    let active = true;

    if (redirectTimer.current !== null) {
      window.clearTimeout(redirectTimer.current);
      redirectTimer.current = null;
    }
    setLoading(true);
    setPreviewError(false);
    setImageFailed(false);
    setAutoRedirectPending(false);

    void (async () => {
      const result = await requestTelegramPreview(adminSlugRef.current);
      if (!active) return;

      if (result) {
        setPreview(result);
        setAutoRedirectPending(true);
        // Preserve the existing automatic handoff, but give visitors time to
        // see the invite page and let them continue immediately with the CTA.
        redirectTimer.current = window.setTimeout(() => {
          if (!active || redirectStarted.current) return;
          redirectStarted.current = true;
          if (!clickTracked.current) {
            clickTracked.current = true;
            recordTelegramClick(adminSlugRef.current);
          }
          setAutoRedirectPending(false);
          window.location.replace(result.url);
        }, AUTO_REDIRECT_DELAY_MS);
      } else if (!adminSlugRef.current) {
        // Keep the primary landing page usable when Supabase is unavailable.
        setPreview({
          url: fallbackTelegramUrl,
          title: null,
          description: null,
          photoUrl: null,
          tracked: false,
          clicks: null,
        });
      } else {
        // Never send an admin's visitors to a different workspace on an API failure.
        setPreview(null);
        setPreviewError(true);
      }

      setLoading(false);
    })();

    return () => {
      active = false;
      if (redirectTimer.current !== null) {
        window.clearTimeout(redirectTimer.current);
        redirectTimer.current = null;
      }
    };
  }, [retry]);

  const username = preview ? publicTelegramUsername(preview.url) : null;
  const channelTitle =
    preview?.title?.trim() || (username ? `@${username}` : "Telegram community");
  const channelDescription =
    preview?.description?.trim() ||
    "Open the invite in Telegram to explore the channel or group and decide whether to join.";

  function handleTelegramClick() {
    if (redirectStarted.current || !preview?.url) return;
    redirectStarted.current = true;
    if (redirectTimer.current !== null) {
      window.clearTimeout(redirectTimer.current);
      redirectTimer.current = null;
    }
    setAutoRedirectPending(false);
    if (!clickTracked.current) {
      clickTracked.current = true;
      recordTelegramClick(adminSlugRef.current);
    }
  }

  return (
    <div className="landing">
      <div className="landing__ambient landing__ambient--blue" aria-hidden="true" />
      <div className="landing__ambient landing__ambient--violet" aria-hidden="true" />

      <header className="landing__header">
        <div className="landing__brand">
          <BrandMark size={36} className="landing__brand-mark" />
          <span className="landing__brand-name">Telegram <strong>Join</strong></span>
        </div>
        <div className="landing__header-tag">
          <span className="landing__header-dot" />
          COMMUNITY INVITE
        </div>
      </header>

      <main className="landing__main">
        <section className="landing__hero" aria-labelledby="landing-title">
          <div className="landing__content">
            <div className="landing__eyebrow">
              <span className="landing__eyebrow-line" />
              A SPACE TO CONNECT
            </div>

            <div className="landing__channel">
              <div className="landing__avatar">
                {preview?.photoUrl && !imageFailed ? (
                  <img
                    src={preview.photoUrl}
                    alt={`${channelTitle} profile`}
                    onError={() => setImageFailed(true)}
                  />
                ) : (
                  <div className="landing__avatar-fallback">
                    <PlaneIcon size={35} />
                  </div>
                )}
              </div>
              <div className="landing__channel-copy">
                <span className="landing__channel-label">YOU'RE INVITED TO</span>
                <span className="landing__channel-name">{channelTitle}</span>
              </div>
              <span className="landing__channel-status" aria-label="Telegram invite">
                <span />
              </span>
            </div>

            <h1 className="landing__title" id="landing-title">
              Find your people.
              <span>Start here.</span>
            </h1>

            <p className="landing__description">{channelDescription}</p>

            <div className="landing__points">
              <div className="landing__point">
                <span className="landing__point-icon" aria-hidden="true">↗</span>
                <span>Open the invite directly in Telegram</span>
              </div>
              <div className="landing__point">
                <span className="landing__point-icon" aria-hidden="true">✓</span>
                <span>Review the space before you join</span>
              </div>
            </div>

            <div className="landing__action">
              {loading ? (
                <button className="landing__button" type="button" disabled>
                  <span className="spinner landing__spinner" />
                  Preparing your invite
                </button>
              ) : preview?.url ? (
                <a
                  className="landing__button"
                  href={preview.url}
                  onClick={handleTelegramClick}
                >
                  <PlaneIcon size={21} />
                  <span>Continue to Telegram</span>
                  <span className="landing__button-arrow" aria-hidden="true">↗</span>
                </a>
              ) : previewError ? (
                <div className="landing__error">
                  <p>This invite could not be loaded. Check the link or ask the person who shared it for an updated invite.</p>
                  <button
                    className="landing__retry"
                    type="button"
                    onClick={() => setRetry((value) => value + 1)}
                  >
                    Try again
                  </button>
                </div>
              ) : null}

              <p className="landing__action-note">
                {autoRedirectPending
                  ? "Telegram will open automatically shortly. Continue now to go immediately."
                  : "Telegram opens in the app or your browser."}
              </p>
            </div>
          </div>

          <aside className="landing__visual" aria-hidden="true">
            <div className="landing__visual-grid" />
            <div className="landing__orbit landing__orbit--outer" />
            <div className="landing__orbit landing__orbit--inner" />
            <div className="landing__visual-glow" />
            <div className="landing__visual-core">
              <BrandMark size={94} className="landing__visual-mark" />
            </div>
            <div className="landing__floating-card landing__floating-card--top">
              <span className="landing__floating-icon">✦</span>
              <span>Discover</span>
            </div>
            <div className="landing__floating-card landing__floating-card--bottom">
              <span className="landing__floating-icon">◎</span>
              <span>Connect</span>
            </div>
            <div className="landing__visual-caption">
              <span className="landing__caption-line" />
              GOOD THINGS HAPPEN IN GOOD COMMUNITIES
            </div>
          </aside>
        </section>

        <section className="landing__steps" aria-label="How it works">
          <div className="landing__steps-heading">
            <span>THREE SIMPLE STEPS</span>
            <span className="landing__steps-line" />
          </div>
          <div className="landing__steps-grid">
            <div className="landing__step">
              <span className="landing__step-number">01</span>
              <div>
                <strong>Open Telegram</strong>
                <p>Continue to the shared invite.</p>
              </div>
            </div>
            <div className="landing__step">
              <span className="landing__step-number">02</span>
              <div>
                <strong>Explore the space</strong>
                <p>See what the channel or group is about.</p>
              </div>
            </div>
            <div className="landing__step">
              <span className="landing__step-number">03</span>
              <div>
                <strong>Join when ready</strong>
                <p>Choose to join inside Telegram.</p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="landing__footer">
        <span className="landing__footer-brand">
          <BrandMark size={22} className="landing__footer-mark" />
          Telegram Join
        </span>
        <span>One link closer to your community.</span>
      </footer>
    </div>
  );
}
