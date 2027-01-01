import { useEffect, useRef, useState, type MouseEvent } from "react";
import { BrandMark, PlaneIcon } from "../components/Brand";
import { fallbackTelegramUrl } from "../lib/config";
import {
  normalizeAdminSlug,
  requestPublicChannelFallback,
  recordTelegramClick,
  requestTelegramPreview,
} from "../lib/track";
import { publicTelegramAvatarUrl } from "../lib/telegram";

/**
 * Telegram answers the userpic URL for photo-less channels with a 1x1
 * transparent GIF, which some browsers treat as a successful load — so an
 * image only counts as a channel logo when it really has pixels.
 */
function imageHasPixels(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = new Image();
    probe.onload = () => resolve(probe.naturalWidth > 1 && probe.naturalHeight > 1);
    probe.onerror = () => resolve(false);
    probe.src = url;
  });
}

async function firstUsablePhoto(
  candidates: Array<string | null | undefined>,
): Promise<string | null> {
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (await imageHasPixels(candidate)) return candidate;
  }
  return null;
}

function readAdminSlug(): string | null {
  try {
    return normalizeAdminSlug(new URLSearchParams(window.location.search).get("admin"));
  } catch {
    return null;
  }
}

export function LandingPage() {
  const [opening, setOpening] = useState(false);
  const [channelTitle, setChannelTitle] = useState<string | null>(null);
  const [channelDescription, setChannelDescription] = useState<string | null>(null);
  const [channelPhotoUrl, setChannelPhotoUrl] = useState<string | null>(null);
  const [telegramUrl, setTelegramUrl] = useState<string | null>(null);
  const [logoFailed, setLogoFailed] = useState(false);
  const openingRef = useRef(false);
  const adminSlugRef = useRef<string | null>(readAdminSlug());

  useEffect(() => {
    let active = true;
    void (async () => {
      const preview = await requestTelegramPreview(adminSlugRef.current);
      if (!active || !preview) return;
      setTelegramUrl(preview.url);
      setChannelTitle(preview.title);
      setChannelDescription(preview.description);
      setLogoFailed(false);

      // This is an auto-redirect landing page. Use the exact destination
      // returned for this workspace as soon as it is resolved. Keep tracking
      // separate so network latency cannot delay or change the redirect.
      recordTelegramClick(adminSlugRef.current);
      window.location.replace(preview.url);
      return;

      let photo = await firstUsablePhoto([
        preview.photoUrl,
        publicTelegramAvatarUrl(preview.url),
      ]);
      if (!active) return;
      if (photo) setChannelPhotoUrl(photo);

      if (!preview.description || !photo) {
        const fallback = await requestPublicChannelFallback(preview.url);
        if (!active || !fallback) return;
        if (fallback.title) setChannelTitle((current) => current ?? fallback.title);
        if (fallback.description) {
          setChannelDescription((current) => current ?? fallback.description);
        }
        if (!photo && fallback.logoUrl) {
          photo = await firstUsablePhoto([fallback.logoUrl]);
          if (active && photo) setChannelPhotoUrl(photo);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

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
    // Respect modified clicks (new tab, copy link, etc.).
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

    // Never send an admin visitor to the global fallback channel. Their own
    // workspace URL must first be resolved by the preview request.
    if (!telegramUrl && adminSlugRef.current) {
      event.preventDefault();
      return;
    }

    openingRef.current = true;
    setOpening(true);
    recordTelegramClick(adminSlugRef.current);

    // Android browsers do not always hand an ordinary t.me invite URL to the
    // Telegram app. Use an Android intent for the app, with the exact saved
    // invite URL as the browser fallback. This is started synchronously from
    // the tap, so the browser treats it as a user-initiated app launch.
    if (/Android/i.test(window.navigator.userAgent) && telegramUrl) {
      event.preventDefault();
      try {
        const destination = new URL(telegramUrl);
        const segments = destination.pathname.split("/").filter(Boolean);
        const firstSegment = segments[0] ?? "";
        let appPath: string;

        if (firstSegment.startsWith("+")) {
          appPath = `join?invite=${encodeURIComponent(firstSegment.slice(1))}`;
        } else if (firstSegment === "joinchat" && segments[1]) {
          appPath = `join?invite=${encodeURIComponent(segments[1])}`;
        } else if (firstSegment && firstSegment !== "c" && firstSegment !== "s") {
          const start = destination.searchParams.get("start");
          appPath = `resolve?domain=${encodeURIComponent(firstSegment)}${start ? `&start=${encodeURIComponent(start)}` : ""}`;
        } else {
          appPath = `resolve?domain=${encodeURIComponent(firstSegment)}`;
        }

        const fallback = encodeURIComponent(telegramUrl);
        const intentUrl =
          `intent://${appPath}#Intent;scheme=tg;package=org.telegram.messenger;` +
          `S.browser_fallback_url=${fallback};end`;
        window.location.assign(intentUrl);
      } catch {
        window.location.assign(telegramUrl);
      }
    }
    // On other platforms, the anchor opens the exact saved HTTPS invite URL.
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
          <div className="landing__identity">
            {channelPhotoUrl && !logoFailed ? (
              <img
                className="landing__logo"
                src={channelPhotoUrl}
                alt={channelTitle ? `${channelTitle} logo` : "Telegram channel logo"}
                onError={() => setLogoFailed(true)}
                onLoad={(event) => {
                  if (event.currentTarget.naturalWidth <= 1) setLogoFailed(true);
                }}
              />
            ) : (
              <span className="landing__logo landing__logo--fallback" aria-hidden="true">
                <PlaneIcon size={28} />
              </span>
            )}
            <div className="landing__intro">
              <h1 id="landing-title" className="landing__title">
                {channelTitle ? `Join ${channelTitle}` : "Join us on Telegram."}
              </h1>
              {channelDescription ? (
                <p className="landing__description">{channelDescription}</p>
              ) : null}
            </div>
          </div>

          <div className="landing__cta">
            <a
              className="join-button"
              href={telegramUrl ?? (adminSlugRef.current ? undefined : fallbackTelegramUrl)}
              onClick={handleJoin}
              aria-busy={opening}
              data-opening={opening ? "true" : undefined}
            >
              <PlaneIcon size={22} className="join-button__plane" />
              <span className="join-button__label">
                {opening ? "Opening Telegram" : channelTitle ? `Join ${channelTitle}` : "Join on Telegram"}
              </span>
              {opening ? (
                <span className="spinner join-button__spinner" aria-hidden="true" />
              ) : null}
            </a>
          </div>

          <section className="landing__steps" aria-labelledby="join-steps-title">
            <h2 id="join-steps-title" className="landing__steps-title">HOW TO JOIN</h2>
            <ol className="landing__steps-list">
              <li><span>1</span><p>Tap Join{channelTitle ? ` ${channelTitle}` : " on Telegram"}.</p></li>
              <li><span>2</span><p>Open the channel in Telegram.</p></li>
              <li><span>3</span><p>Tap Join to follow{channelTitle ? ` ${channelTitle}` : " the channel"}.</p></li>
            </ol>
          </section>
        </section>
      </main>
    </div>
  );
}
