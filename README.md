# Telegram Join

A minimal landing page that does one thing: send visitors to your Telegram.
It ships with a role-aware admin dashboard for multiple admins, a super admin
console that manages them and compares their performance, and a Supabase
backend. It deploys to GitHub Pages out of the box.

```
  Landing (/?admin=slug)              Admin (/admin)                    Supabase
 ┌──────────────────────┐           ┌───────────────────────────┐      ┌──────────────────────┐
 │  Join us on          │  click    │  Overview · Analytics     │      │  track-click  (fn)   │
 │  Telegram.           │ ────────▶ │  Activity · Admins        │ ◀─── │  admin        (fn)   │
 │  [ Join on Telegram ] ───────▶   │  Settings                 │ live │  telegram-webhook    │
 └──────────────────────┘  t.me/…   │  (role-aware per account) │      │  Postgres + RLS      │
                                    └───────────────────────────┘      │  Realtime on stats   │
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
- **Multi-admin workspaces.** Every admin account gets its own landing link
  (`/?admin=<username>`), Telegram destination, click totals and join count.
  The super admin sees the primary page and every admin workspace side by side.
- **Super admin console.** Sign in with the super admin username and password
  to create admins, edit their landing links and chat IDs, reset passwords,
  pause or resume access, and delete an account together with its history.
  Record each admin's monthly fee, currency and paid-until date; when the date
  passes, their public link pauses automatically and falls back to the generic
  destination until the date is renewed. Drill into any workspace for daily and
  hourly charts, device, country and referrer breakdowns, and recent clicks.
- **Detailed analytics per workspace.** Every signed-in user gets a range
  picker (7, 14, 30 or 90 days), a daily bar chart, an hourly chart,
  breakdowns, and a recent activity ledger, all with loading, empty, error and
  full states.
- **Real-time counts.** The primary page updates over Supabase Realtime, and
  every workspace refreshes on a 20-second safety poll and when the tab wakes.
- **Payment-aware public links.** A paid-until date pauses an overdue admin's
  link in `track-click` and in `record_admin_click`, while manual pause and
  resume still work independently.
- **Optional Telegram joins.** Join counts come from the Telegram Bot API.
  One bot and webhook serve every workspace. The primary page uses
  `TELEGRAM_CHAT_ID`; admin workspaces use their public `t.me/username` link
  or the private chat ID entered by that admin. Matching webhook updates
  refresh the correct workspace automatically, and **Sync now** remains
  available for an immediate/manual refresh.
- **Privacy-conscious by design.** Clicks are anonymous: no IP addresses, no
  cookies, no IDs. Only country, device label and referrer hostname are stored,
  and old rows are pruned automatically.

## Stack

React 19 · Vite 7 · TypeScript 5.9 · handcrafted CSS · Supabase Postgres, Edge
Functions (Deno) and Realtime · Telegram Bot API (optional) · GitHub Pages.
No UI framework, no router, no chart library, no analytics SDK.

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
Supabase project, applying all three migrations, deploying the three Edge
Functions, setting secrets (including the super admin login), connecting a
Telegram bot, and deploying to GitHub Pages (Vercel and Netlify are also
supported).

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | Start the Vite dev server on `0.0.0.0` |
| `pnpm build` | Type-check, build the production bundle to `dist/`, and copy `index.html` to `404.html` for GitHub Pages |
| `pnpm preview` | Serve the production build locally at `/telegram-join/` |
| `pnpm typecheck` | Run `tsc --noEmit` |
| `pnpm test` | Unit and function tests (Node's built-in test runner, no extra deps) |
| `pnpm test:db` | Apply all migrations to an in-process Postgres (PGlite) and verify RLS, RPCs, rate limiting, payment pauses, attribution and cascade deletes |
| `pnpm test:all` | `test` + `test:db` |
| `pnpm set-webhook` | Register the Telegram webhook; add `--info` or `--delete` |

## Project structure

```
.
├── src/
│   ├── pages/
│   │   ├── LandingPage.tsx      # The one-CTA landing page (+ ?admin= attribution)
│   │   └── AdminPage.tsx        # /admin session handling + route switch
│   ├── admin/
│   │   ├── AdminLogin.tsx       # Username + password login
│   │   ├── AdminShell.tsx       # Top bar + section tabs (top menu under 60rem)
│   │   ├── AdminDashboard.tsx   # Role-aware data loading, range and hash routing
│   │   ├── sections.tsx         # Overview, Analytics, Activity, Settings
│   │   ├── AdminsSection.tsx    # Super admin: create, edit, pause, reset, delete
│   │   ├── ui.tsx               # Shared figures, range picker, hourly chart
│   │   └── ClickChart.tsx       # Accessible daily bar chart
│   ├── lib/
│   │   ├── config.ts            # VITE_* config + fallback URL
│   │   ├── paths.ts             # Base-aware landing links
│   │   ├── track.ts             # Timed click request with optional admin slug
│   │   ├── adminApi.ts          # Typed calls to the admin function
│   │   ├── realtime.ts          # Supabase Realtime subscription to stats
│   │   ├── clipboard.ts         # Copy helper with legacy fallback
│   │   ├── telegram.ts          # Client-side URL guard + placeholder
│   │   └── format.ts            # Number/date/rate formatting
│   ├── assets/fonts/            # Self-hosted General Sans woff2 files
│   ├── components/              # Brand mark, plane icon, icon set
│   ├── styles/                  # base, landing, login, admin
│   ├── App.tsx                  # base URL → landing, .../admin → admin
│   └── main.tsx
├── supabase/
│   ├── migrations/
│   │   ├── 20270101000000_init.sql            # Core tables, RLS, record_click, get_daily_clicks
│   │   ├── 20270101010000_super_admin.sql     # Admins, workspaces, attribution, analytics RPCs
│   │   └── 20270101020000_admin_payments.sql  # Paid-until dates, fees, automatic public pause
│   ├── functions/
│   │   ├── _shared/             # auth, http, db, payments, telegram helpers
│   │   ├── track-click/         # Public click counting + destination lookup
│   │   ├── admin/               # Login, overviews, link sync, super admin actions
│   │   └── telegram-webhook/    # Bot API chat_member → refresh primary member count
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

1. The visitor opens `/` or an admin link such as `/?admin=priya`. The button's
   `href` is already the fallback Telegram URL, so middle-click, "Open in new
   tab", and no-JS visitors work normally.
2. A plain left click is intercepted. The page calls `POST /functions/v1/track-click`
   with `keepalive: true` so the request survives navigation. When the URL has
   `?admin=<username>`, the request body includes `{ "admin": "<username>" }`.
3. Without an admin slug, `track-click` reads the live primary link from
   `app_settings`, hashes the visitor's IP with a daily rotating salt, and calls
   the `record_click` RPC. With an admin slug it looks up an active admin and
   their workspace link, then calls `record_admin_click`. Both RPCs atomically
   apply a per-IP rate limit (30 clicks per 60 seconds by default) and increment
   the matching counters and insert an anonymous `click_events` row (tagged with
   `admin_id` for admin workspaces) in one transaction.
4. An unknown or paused admin slug never counts or redirects into another
   workspace: the response uses the generic primary link with `tracked: false`.
5. The function returns `{ url, tracked, clicks }` in every case, even when the
   database is unreachable it still returns a usable destination.
6. The page redirects after at most ~0.9 s. If the request fails or times out,
   the fallback from `VITE_TELEGRAM_URL` is used.

### Roles and workspaces

| Role | Where it lives | What it can do |
| --- | --- | --- |
| Super admin | Server secrets (`ADMIN_USERNAME`, `ADMIN_PASSWORD`) | Everything below plus every workspace: create, edit, reset password, pause or resume, set payment dates and fees, delete admins; inspect every workspace's analytics and activity |
| Admin | `admins` + `admin_workspaces` tables | Sign in with username and password; see and manage only their own workspace's overview, analytics, activity, Telegram link and join sync |

- The super admin always owns the **primary page** (`/` without `?admin=`).
  Its aggregate counts stay in `stats` and its link in `app_settings`; primary
  click events have `click_events.admin_id is null`.
- Each admin account is a row in `admins` with a PBKDF2-SHA256 password hash and
  a matching `admin_workspaces` row with its own link and counters.
- Public links carry the admin's username: `https://your-site/?admin=priya`.
  The admin's Settings page shows this exact link with a copy button.
- Disabling an admin is a soft **pause** (`is_active = false` plus a session
  version bump): their session is revoked immediately, they cannot sign in, and
  their public link stops counting and falls back to the generic link. Their
  data stays until the super admin deletes the account, which cascades through
  `admin_workspaces` and `click_events` without touching the primary workspace.
- Resetting an admin's password or editing their state bumps `session_version`,
  so older sessions for that admin are rejected on the next request.
- Each admin also has `paid_until` (a UTC date, or null for no schedule),
  `monthly_fee_cents` and a three-letter `currency`. The fee fields are a
  private ledger for the super admin and do not charge anyone. Once the
  `paid_until` date is before today's UTC date, the admin's public link is
  overdue: it falls back to the generic destination with `tracked: false`,
  counts no clicks, and shows **Payment due** in the super admin's Admins
  ledger. Renewing the date reactivates the link immediately. The admin can
  still sign in to view analytics unless the account is also manually paused.

### Admin API

All admin actions are `POST` requests to `/functions/v1/admin`. Login takes
`{ action: "login", username, password }`; every other action requires the
`x-admin-token` header returned by login. Sessions last 8 hours and are stored
in `sessionStorage`.

| Action | Who | Body | Returns |
| --- | --- | --- | --- |
| `login` | Public | `{ action, username, password }` | `{ token, expires_at, expires_in, user }` |
| `overview` | Any signed-in user | `{ action, days }` | `{ overview }` scoped to the caller's workspace |
| `update-link` | Any signed-in user | `{ action, telegram_url, days }` | `{ overview }` with the updated link |
| `sync-telegram` | Any signed-in user | `{ action }` | `{ ok, stats }` |
| `super-overview` | Super admin | `{ action, days }` | `{ overview }` with combined totals, daily/hourly/breakdowns, every workspace summary and recent activity |
| `super-workspace-detail` | Super admin | `{ action, workspace_id, days }` | `{ detail }` for `"primary"` or an admin UUID |
| `create-admin` | Super admin | `{ action, username, display_name, password, telegram_url, telegram_chat_id?, paid_until?, monthly_fee_cents?, currency? }` | `{ admin }` |
| `update-admin` | Super admin | `{ action, admin_id, display_name?, telegram_chat_id?, telegram_url?, is_active?, paid_until?, monthly_fee_cents?, currency? }` | `{ ok, admin }` |
| `reset-admin-password` | Super admin | `{ action, admin_id, password }` | `{ ok }` |
| `delete-admin` | Super admin | `{ action, admin_id, confirm_username }` | `{ ok }` |

`days` accepts 7, 14, 30 or 90 (clamped server-side). Tokens are
`base64url(payload).base64url(hmac_sha256)` signed with `ADMIN_SESSION_SECRET`;
they carry the role, admin id (or null for the super admin), username and
session version, and expire after 8 hours. The dashboard signs out on expiry or
on any `401`.

### Join tracking

`total_joins` is the chat's current member count from Telegram's
`getChatMemberCount`. The same webhook receives updates for every workspace;
it matches the primary chat or an admin's public link/private chat ID and
refreshes that workspace. **Sync now** can also refresh any workspace manually.

The dashboard automatically resolves the configured bot's public username from
the server token and shows each workspace the bot to add as an administrator.
Normal admins do not receive the bot token. Public links need no chat ID.
Private invite links need the numeric chat ID entered by that admin in their
own Settings.

The webhook is authenticated by comparing the
`X-Telegram-Bot-Api-Secret-Token` header with `TELEGRAM_WEBHOOK_SECRET` in
constant time, and ignores updates that do not match a configured workspace.

### Data model and security

| Table | RLS | Public (`anon`) access |
| --- | --- | --- |
| `stats` | Enabled | `SELECT` only on the aggregate row (Realtime) |
| `app_settings` | Enabled | None |
| `click_events` | Enabled | None |
| `click_rate_limits` | Enabled | None |
| `admin_login_attempts` | Enabled | None |
| `admins` | Enabled | None |
| `admin_workspaces` | Enabled | None |

The analytics and counting functions (`record_click`, `record_admin_click`,
`get_daily_clicks`, `get_workspace_daily_clicks`, `get_workspace_hourly`,
`get_workspace_breakdowns`, `get_workspace_summaries`, `get_super_daily_clicks`,
`get_super_hourly`, `get_super_breakdowns`) are `SECURITY DEFINER` with a pinned
`search_path` and are executable by `service_role` only. `record_admin_click`
also rejects admins whose `paid_until` date has passed, so an overdue link
cannot count clicks even if it is called directly. The Edge Functions use the
service-role key server-side; the browser only ever holds the anon /
publishable key. Admin passwords are stored as PBKDF2-SHA256 hashes, never in
plain text.

More detail on secrets, CORS, rate limits, and operational notes is in
[docs/SETUP.md](docs/SETUP.md#security-notes).

## Environment variables

**Frontend** (`.env`, baked in at build time, safe to expose):

| Variable | Required | Description |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | For full functionality | `https://<project-ref>.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | For full functionality | Supabase anon or publishable key |
| `VITE_TELEGRAM_URL` | Recommended | Fallback destination, e.g. `https://t.me/your_channel` |
| `VITE_BASE` | Optional | Build base path. Local dev uses `/`; builds default to `/telegram-join/`. Set `/` for a custom domain at the root, or `/<repo>/` for another repo name. |

**Edge Functions** (`supabase secrets set --env-file supabase/.env.production`):

| Variable | Required | Description |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Yes | Password for the super admin account on `/admin` |
| `ADMIN_SESSION_SECRET` | Yes | HMAC key for session tokens, at least 32 characters |
| `ADMIN_USERNAME` | Optional | Super admin username, 3 to 24 lowercase letters, numbers, hyphens or underscores. Default `admin` |
| `ADMIN_DISPLAY_NAME` | Optional | Super admin display name. Default `Super admin` |
| `IP_HASH_SALT` | Recommended | Salt for hashing IPs in rate limits and login throttling |
| `TELEGRAM_WEBHOOK_SECRET` | For webhook | Secret shared with Telegram for webhook authentication |
| `TELEGRAM_INVITE_URL` | Recommended | Default destination for the primary page, e.g. `https://t.me/your_channel` |
| `TELEGRAM_BOT_TOKEN` | Optional | Bot token for join counts |
| `TELEGRAM_CHAT_ID` | Optional | `@username` or numeric chat id for the primary page |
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
at `https://<user>.github.io/telegram-join/admin`. An admin's public link is
`https://<user>.github.io/telegram-join/?admin=<username>`; if that admin is
paused or past their payment date, the link falls back to the primary
destination without counting a click. The workflow derives
the base path from the repository name; set a repository variable `VITE_BASE`
to `/` if you attach a custom domain at the root. For local checks,
`pnpm build && pnpm preview` serves the production bundle at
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
project runs before you have a channel. Replace the primary destination in
`/admin → Settings → Telegram link` (or via `TELEGRAM_INVITE_URL` /
`VITE_TELEGRAM_URL`). Admin workspaces get their own link when the super admin
creates the account, and each admin can change their own in Settings. The
dashboard shows a warning while a placeholder link is live.
