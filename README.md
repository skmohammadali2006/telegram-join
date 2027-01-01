# Telegram Join

A minimal landing page that does one thing: send visitors to your Telegram.
It ships with a password-protected admin dashboard that counts every click and
tracks your chat's member count, and it deploys to GitHub Pages out of the box.

```
  Landing (/)                      Admin (/admin)                  Supabase
 ┌────────────────────┐           ┌──────────────────────┐       ┌─────────────────────┐
 │  Join us on        │  click    │  Total clicks        │       │  track-click  (fn)  │
 │  Telegram.         │ ────────▶ │  Telegram joins      │ ◀──── │  admin        (fn)  │
 │  [ Join on Telegram ] ───────▶ │  Join rate           │ live  │  telegram-webhook   │
 └────────────────────┘  t.me/…   │  14-day chart        │       │  Postgres + RLS     │
                                   │  Recent activity     │       │  Realtime on stats  │
                                   │  Link editor         │       └─────────────────────┘
                                   └──────────────────────┘
```

## Highlights

- **One CTA, nothing else.** The landing page is a single cotton invitation
  card on a warm felt desk, with no navigation, no footer links, no forms and
  just the Telegram button in Telegram blue `#2AABEE`. General Sans is
  self-hosted and Geist Mono covers figures and code.
- **Click tracking that never blocks the redirect.** The button asks the
  `track-click` function for the live destination, waits at most ~0.9 s, then
  sends the visitor on their way. If the backend is down, it falls back to the
  URL baked into the build.
- **Real-time admin dashboard.** Live KPI cards (total clicks, Telegram joins,
  join rate), a 14-day bar chart, recent activity, and a link editor that takes
  effect immediately — no redeploy. Counts stream in over Supabase Realtime,
  with a 20-second poll as a fallback.
- **Password protection without user accounts.** A single `ADMIN_PASSWORD`
  lives only in Supabase secrets. Successful login returns an 8-hour
  HMAC-signed session token; failed attempts are throttled per hashed IP.
- **Optional Telegram joins.** Connect a bot and the dashboard shows your
  chat's current member count, refreshed by **Sync now** or automatically via
  Telegram's `chat_member` webhook.
- **Privacy-conscious by design.** Clicks are anonymous: no IP addresses, no
  cookies, no IDs. Only country, device label and referrer hostname are stored,
  and old rows are pruned automatically.

## Stack

React 19 · Vite 7 · TypeScript 5.9 · handcrafted CSS · Supabase Postgres, Edge
Functions (Deno) and Realtime · Telegram Bot API (optional) · GitHub Pages.
No UI framework, no router, no analytics SDK.

## Quick start

```bash
pnpm install
cp .env.example .env    # add VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY after setup
pnpm dev
```

- Landing page: <http://localhost:5173/>
- Admin dashboard: <http://localhost:5173/admin>

The landing page works even before Supabase is configured, using
`VITE_TELEGRAM_URL`. To make clicks count and `/admin` sign in, follow the
**[setup and deployment guide](docs/SETUP.md)**: it walks through creating the
Supabase project, applying the migration, deploying the three Edge Functions,
setting secrets, connecting a Telegram bot, and deploying to GitHub Pages
(Vercel and Netlify are also supported).

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | Start the Vite dev server on `0.0.0.0` |
| `pnpm build` | Type-check, build the production bundle to `dist/`, and copy `index.html` to `404.html` for GitHub Pages |
| `pnpm preview` | Serve the production build locally at `/telegram-join/` |
| `pnpm typecheck` | Run `tsc --noEmit` |
| `pnpm test` | Unit and function tests (Node's built-in test runner, no extra deps) |
| `pnpm test:db` | Apply the migrations to an in-process Postgres (PGlite) and verify RLS, RPCs, rate limiting and analytics |
| `pnpm test:all` | `test` + `test:db` |
| `pnpm set-webhook` | Register the Telegram webhook; add `--info` or `--delete` |

## Project structure

```
.
├── src/
│   ├── pages/
│   │   ├── LandingPage.tsx      # The one-CTA landing page
│   │   └── AdminPage.tsx        # /admin session handling + route switch
│   ├── admin/
│   │   ├── AdminLogin.tsx       # Password login
│   │   ├── AdminShell.tsx       # Sidebar + mobile bar
│   │   ├── AdminDashboard.tsx   # KPIs, activity, link editor, join sync
│   │   └── ClickChart.tsx       # Accessible 14-day bar chart
│   ├── lib/
│   │   ├── config.ts            # VITE_* config + fallback URL
│   │   ├── paths.ts             # Base-aware landing links
│   │   ├── track.ts             # Timed, non-blocking click request
│   │   ├── adminApi.ts          # Typed calls to the admin function
│   │   ├── realtime.ts          # Supabase Realtime subscription to stats
│   │   ├── telegram.ts          # Client-side URL guard + placeholder
│   │   └── format.ts            # Number/date/rate formatting
│   ├── assets/fonts/            # Self-hosted General Sans woff2 files
│   ├── components/              # Brand mark, plane icon, icon set
│   ├── styles/                  # base, landing, login, admin
│   ├── App.tsx                  # base URL → landing, .../admin → admin
│   └── main.tsx
├── supabase/
│   ├── migrations/
│   │   └── 20270101000000_init.sql   # Tables, RLS, record_click, get_daily_clicks
│   ├── functions/
│   │   ├── _shared/             # auth, http, db, telegram helpers
│   │   ├── track-click/         # Public click counting + destination lookup
│   │   ├── admin/               # login, overview, update-link, sync-telegram
│   │   └── telegram-webhook/    # Bot API chat_member → refresh member count
│   ├── config.toml              # verify_jwt = false for all three functions
│   └── .env.example             # Server secret template
├── scripts/
│   ├── postbuild.mjs            # Copies dist/index.html → dist/404.html for Pages
│   ├── set-webhook.mjs          # Register / inspect / remove the Telegram webhook
│   └── test-db.mjs              # PGlite migration + security tests
├── tests/
│   ├── edge-helpers.test.ts     # Auth tokens, URL rules, CORS, formatting
│   └── functions.test.ts        # All three functions against an in-memory backend
├── docs/SETUP.md                # Step-by-step setup and deployment guide
├── public/                      # favicon, robots.txt, _redirects, .nojekyll
├── .github/workflows/deploy.yml # Build and deploy to GitHub Pages
├── vercel.json / netlify.toml   # SPA rewrites, security headers, asset caching
└── .env.example                 # Public frontend env template
```

## How it works

### Click flow

1. The visitor opens `/`. The button's `href` is already the fallback Telegram
   URL, so middle-click, “Open in new tab”, and no-JS visitors work normally.
2. A plain left click is intercepted. The page calls `POST /functions/v1/track-click`
   with `keepalive: true` so the request survives navigation.
3. `track-click` reads the live link from `app_settings`, hashes the visitor's
   IP with a daily rotating salt, and calls the `record_click` RPC. The RPC
   atomically applies a per-IP rate limit (30 clicks per 60 seconds by default)
   and, when allowed, increments `stats.total_clicks` and inserts an anonymous
   `click_events` row in the same transaction.
4. The function returns `{ url, tracked, clicks }` in every case — even when the
   database is unreachable it still returns a usable destination.
5. The page redirects after at most ~0.9 s. If the request fails or times out,
   the fallback from `VITE_TELEGRAM_URL` is used. No click is ever lost to a
   slow network.

### Admin API

All admin actions are `POST` requests to `/functions/v1/admin`. Login takes
`{ action: "login", password }`; every other action requires the
`x-admin-token` header returned by login.

| Action | Body | Returns |
| --- | --- | --- |
| `login` | `{ action, password }` | `{ token, expires_at, expires_in }` |
| `overview` | `{ action }` | `{ overview: { stats, telegram, bot, daily, recent, server_time, poll_after_seconds } }` |
| `update-link` | `{ action, telegram_url }` | `{ overview }` |
| `sync-telegram` | `{ action }` | `{ ok, stats }` |

Tokens are `base64url(payload).base64url(hmac_sha256)` signed with
`ADMIN_SESSION_SECRET`, carry a `jti`, and expire after 8 hours. The dashboard
keeps the token in `sessionStorage` and signs out automatically on expiry or on
any `401`.

### Join tracking

`total_joins` is the chat's current member count from Telegram's
`getChatMemberCount`. It is refreshed when you press **Sync now** or when
Telegram delivers a `chat_member` / `my_chat_member` update to
`telegram-webhook`. The webhook is authenticated by comparing the
`X-Telegram-Bot-Api-Secret-Token` header with `TELEGRAM_WEBHOOK_SECRET` in
constant time, and ignores updates for any chat other than the configured one.

If `TELEGRAM_CHAT_ID` is not set, a public channel username is derived from the
live Telegram link (`https://t.me/My_Channel` → `@My_Channel`). Private invite
links need an explicit numeric chat id.

### Data model & security

| Table | RLS | Public (`anon`) access |
| --- | --- | --- |
| `stats` | Enabled | `SELECT` only — aggregate counts for the Realtime subscription |
| `app_settings` | Enabled | None |
| `click_events` | Enabled | None |
| `click_rate_limits` | Enabled | None |
| `admin_login_attempts` | Enabled | None |

`record_click` and `get_daily_clicks` are `SECURITY DEFINER` with a pinned
`search_path` and are executable by `service_role` only. The Edge Functions use
the service-role key server-side; the browser only ever holds the anon /
publishable key.

More detail on secrets, CORS, rate limits, and operational notes is in
[docs/SETUP.md](docs/SETUP.md#security-notes).

## Environment variables

**Frontend** (`.env`, baked in at build time — safe to expose):

| Variable | Required | Description |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | For full functionality | `https://<project-ref>.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | For full functionality | Supabase anon or publishable key |
| `VITE_TELEGRAM_URL` | Recommended | Fallback destination, e.g. `https://t.me/your_channel` |
| `VITE_BASE` | Optional | Build base path. Local dev uses `/`; builds default to `/telegram-join/`. Set `/` for a custom domain at the root, or `/<repo>/` for another repo name. |

**Edge Functions** (`supabase secrets set --env-file supabase/.env.production`):

| Variable | Required | Description |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Yes | Password for `/admin` |
| `ADMIN_SESSION_SECRET` | Yes | HMAC key for session tokens, at least 32 characters |
| `IP_HASH_SALT` | Recommended | Salt for hashing IPs in rate limits and login throttling |
| `TELEGRAM_WEBHOOK_SECRET` | For webhook | Secret shared with Telegram for webhook authentication |
| `TELEGRAM_INVITE_URL` | Recommended | Default destination, e.g. `https://t.me/your_channel` |
| `TELEGRAM_BOT_TOKEN` | Optional | Bot token for join counts |
| `TELEGRAM_CHAT_ID` | Optional | `@username` or numeric chat id |
| `ALLOWED_ORIGINS` | Optional | Comma-separated browser origins; default `*` |

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_ANON_KEY` are
provided automatically by the Supabase Edge Function runtime.

## Deployment

### GitHub Pages

1. Push the repo to GitHub and open **Settings → Pages**; set **Build and
   deployment → Source** to **GitHub Actions**.
2. Add repository **variables** under **Settings → Secrets and variables →
   Actions → Variables**: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and
   `VITE_TELEGRAM_URL`. They are baked into the browser bundle at build time,
   so never add server secrets here.
3. Push to `main` (or run the **Deploy to GitHub Pages** workflow manually).
   `.github/workflows/deploy.yml` builds with pnpm, copies `dist/index.html` to
   `dist/404.html` for deep-link fallback, and publishes `dist/`.

The site lands at `https://<user>.github.io/telegram-join/` and the dashboard
at `https://<user>.github.io/telegram-join/admin`. The workflow derives the
base path from the repository name; set a repository variable `VITE_BASE` to
`/` if you attach a custom domain at the root. For local checks, `pnpm build &&
pnpm preview` serves the production bundle at
<http://localhost:4173/telegram-join/>.

### Vercel and Netlify

The repo also ships ready for Vercel (`vercel.json`) and Netlify
(`netlify.toml`): both rewrite unknown paths such as `/admin` to `/index.html`,
add basic security headers, and cache hashed assets immutably. Build with
`VITE_BASE=/` (the workflow does this for GitHub Pages only). See
[Deploy the frontend](docs/SETUP.md#5-run-the-frontend-locally-and-deploy-it)
for the exact settings.

## Placeholder link

Out of the box every destination points at `https://t.me/your_channel` so the
project runs before you have a channel. Replace it in
`/admin → Telegram link` (or via `TELEGRAM_INVITE_URL` / `VITE_TELEGRAM_URL`).
The dashboard shows a warning while the placeholder is live.
