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

        // Keep the established automatic handoff, while leaving enough time
        // for visitors to identify the channel and use the visible CTA.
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
        setPreview({
          url: fallbackTelegramUrl,
          title: null,
          description: null,
          photoUrl: null,
          tracked: false,
          clicks: null,
        });
      } else {
        // Do not route an invalid admin invite into another workspace.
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
    "Open this invite in Telegram to see the channel or group and join.";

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
      <header className="landing__header">
        <a className="landing__brand" href="/" aria-label="Telegram Join home">
          <BrandMark size={36} className="landing__brand-mark" />
          <span>Telegram <strong>Join</strong></span>
        </a>
        <span className="landing__header-label">
          <span className="landing__header-indicator" />
          TELEGRAM INVITE
        </span>
      </header>

      <main className="landing__main">
        <section className="landing__hero" aria-labelledby="landing-title">
          <div className="landing__copy">
            <div className="landing__eyebrow">
              <span />
              YOU'VE BEEN INVITED
            </div>

            <h1 className="landing__title" id="landing-title">
              Good conversations
              <span>start here.</span>
            </h1>

            <p className="landing__description">
              You have a place waiting for you on Telegram. Take a look at the invite, then join in one tap.
            </p>

            <div className="landing__action">
              {loading ? (
                <button className="landing__button" type="button" disabled>
                  <span className="spinner landing__spinner" />
                  Loading invite
                </button>
              ) : preview?.url ? (
                <a
                  className="landing__button"
                  href={preview.url}
                  onClick={handleTelegramClick}
                >
                  <PlaneIcon size={21} />
                  <span>Join on Telegram</span>
                  <span className="landing__button-arrow" aria-hidden="true">↗</span>
                </a>
              ) : previewError ? (
                <div className="landing__error" role="alert">
                  <p>This invite is unavailable right now.</p>
                  <button
                    type="button"
                    className="landing__retry"
                    onClick={() => setRetry((value) => value + 1)}
                  >
                    Try again
                  </button>
                </div>
              ) : null}

              <p className="landing__action-note">
                {autoRedirectPending
                  ? "Telegram will open automatically in a few seconds."
                  : "Opens in the Telegram app or in your browser."}
              </p>
              {autoRedirectPending ? (
                <div className="landing__progress" aria-hidden="true">
                  <span />
                </div>
              ) : null}
            </div>

            <div className="landing__assurance">
              <span className="landing__assurance-icon">↗</span>
              <span>No extra sign-up on this page. Continue securely in Telegram.</span>
            </div>
          </div>

          <div className="landing__preview-wrap">
            <div className="landing__preview-heading">
              <span>YOUR INVITE</span>
              <span className="landing__preview-heading-line" />
            </div>

            <article className="landing__channel-card" aria-live="polite">
              <div className="landing__channel-top">
                <div className="landing__channel-avatar">
                  {preview?.photoUrl && !imageFailed ? (
                    <img
                      src={preview.photoUrl}
                      alt=""
                      onError={() => setImageFailed(true)}
                    />
                  ) : (
                    <span className="landing__channel-avatar-fallback">
                      <PlaneIcon size={31} />
                    </span>
                  )}
                </div>
                <span className="landing__telegram-mark">
                  <PlaneIcon size={17} />
                  Telegram
                </span>
              </div>

              <div className="landing__channel-info">
                <span className="landing__channel-overline">CHANNEL OR GROUP</span>
                <h2 className="landing__channel-title">
                  {loading ? "Preparing your invite…" : channelTitle}
                </h2>
                {username ? (
                  <p className="landing__channel-username">{username}</p>
                ) : null}
                <p className="landing__channel-description">{channelDescription}</p>
              </div>

              <div className="landing__channel-footer">
                <span className="landing__channel-dot" />
                <span>{loading ? "Connecting to Telegram" : "Invite link ready"}</span>
              </div>
            </article>

            <div className="landing__preview-note">
              <span className="landing__preview-note-icon">i</span>
              <span>Preview details are supplied by the shared Telegram invite.</span>
            </div>
          </div>
        </section>
      </main>

      <footer className="landing__footer">
        <span className="landing__footer-brand">
          <BrandMark size={22} className="landing__footer-mark" />
          Telegram Join
        </span>
        <span>One simple link. Straight to Telegram.</span>
      </footer>
    </div>
  );
}
