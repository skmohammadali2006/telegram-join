# Setup & deployment guide

This guide takes you from a fresh clone to a live landing page, a working
`/admin` dashboard, and a Supabase backend in about 15 minutes. Steps 1–5 are
required; step 6 (Telegram joins) is optional and can be added later.

**What you need**

- A free [Supabase](https://supabase.com) account and one project
- A GitHub account with Pages enabled (the included workflow deploys there), or a [Vercel](https://vercel.com) / [Netlify](https://netlify.com) account
- Node.js 20+ and pnpm 9+ (only for local dev and the optional helper scripts)
- The [Supabase CLI](https://supabase.com/docs/guides/cli) — or use `npx supabase ...` / the SQL Editor
- Optional: a Telegram bot from [@BotFather](https://t.me/BotFather), for join counts

> **Never** put the Supabase `service_role` key, `ADMIN_PASSWORD`, or any other
> server secret in `.env`, `VITE_*` variables, or git. Server secrets live only
> in Supabase Edge Function secrets.

---

## 1. Create the Supabase project

1. Go to [database.new](https://database.new) and create a project. Note the
   **project ref** (the random string in `https://<project-ref>.supabase.co`).
2. Open **Project Settings → API** and copy:
   - **Project URL** → `VITE_SUPABASE_URL`
   - **anon / publishable key** → `VITE_SUPABASE_ANON_KEY`
3. Keep this page open; you will also need the **service_role** key later for
   the one-off webhook helper script (never for the frontend).

---

## 2. Create the database schema

The migration creates five tables, row-level security, and two functions:

| Object | Purpose |
| --- | --- |
| `app_settings` | Singleton row holding the live Telegram link |
| `stats` | Singleton aggregate row (`total_clicks`, `total_joins`, …) — the only table the public can read |
| `click_events` | One anonymous row per counted click (country, device, referrer only) |
| `click_rate_limits` | Short-lived per-IP rate-limit windows (salted hash, never a raw IP) |
| `admin_login_attempts` | Password-login throttling and audit trail (salted hash) |
| `record_click(...)` | Atomically rate-limits and counts a click; prunes old rows |
| `get_daily_clicks(...)` | UTC click totals for the 14-day chart |

### Option A — Supabase CLI (recommended)

```bash
supabase login
supabase link --project-ref <your-project-ref>
supabase db push
```

`supabase db push` applies every file in `supabase/migrations/` in order.

### Option B — SQL Editor

Open **SQL Editor → New query**, paste the full contents of
[`supabase/migrations/20270101000000_init.sql`](../supabase/migrations/20270101000000_init.sql)
and click **Run**. It is safe to run more than once.

### Verify

In the SQL Editor, this should return one row with `total_clicks = 0`:

```sql
select * from public.stats;
```

It should return exactly one row (`https://t.me/your_channel`):

```sql
select * from public.app_settings;
```

The migration also adds `public.stats` to the `supabase_realtime` publication
when that publication exists (it does on every hosted Supabase project). If
Realtime updates do not arrive later, check **Database → Publications** and
confirm `stats` is enabled under `supabase_realtime`.

---

## 3. Deploy the Edge Functions

There are three functions in `supabase/functions/`:

| Function | Auth | What it does |
| --- | --- | --- |
| `track-click` | Public | Counts a click, returns the live Telegram URL |
| `admin` | Admin password → signed session token | Login, overview, link updates, join sync |
| `telegram-webhook` | Telegram secret header | Refreshes member count when someone joins/leaves |

`supabase/config.toml` already sets `verify_jwt = false` for all three, because
each function enforces its own access rules. Deploy with:

```bash
supabase functions deploy
```

That deploys every function under `supabase/functions/`. To deploy just one:
`supabase functions deploy admin`. If your CLI version does not read
`verify_jwt` from `config.toml`, add `--no-verify-jwt` to the deploy command.

> `_shared/` is imported by the functions and is not deployed as a function.

### Confirm they are live

Replace `<ref>` and `<anon-key>`:

```bash
curl -s -X POST "https://<ref>.supabase.co/functions/v1/track-click" \
  -H "apikey: <anon-key>" -H "Content-Type: application/json" -d '{}'
```

A healthy deployment counts that click and returns the seeded placeholder URL:

```json
{ "url": "https://t.me/your_channel", "tracked": true, "clicks": 1 }
```

If you get `"tracked": false`, the function could not reach the database — check
that the migration ran and that the functions were deployed in the same
project.

---

## 4. Set the server secrets

Copy the template and fill it in:

```bash
cp supabase/.env.example supabase/.env.production
```

`supabase/.env.production` is git-ignored. Generate strong random values with
`openssl rand -hex 32` (or any password manager).

| Variable | Required | Notes |
| --- | --- | --- |
| `ADMIN_PASSWORD` | **Yes** | The password for `/admin`. Use a long, unique passphrase. |
| `ADMIN_SESSION_SECRET` | **Yes** | Signs admin sessions (HMAC-SHA256). **At least 32 characters**; sessions last 8 hours. Rotating it signs everyone out. |
| `IP_HASH_SALT` | Recommended | Salt for hashing IPs used in click rate limits and login throttling. Falls back to the service-role key if omitted. |
| `TELEGRAM_WEBHOOK_SECRET` | For webhook | Shared secret sent by Telegram in `X-Telegram-Bot-Api-Secret-Token`. Required by `telegram-webhook`. |
| `TELEGRAM_INVITE_URL` | Recommended | Initial destination, e.g. `https://t.me/your_channel`. A link saved in the admin dashboard takes precedence. |
| `TELEGRAM_BOT_TOKEN` | Optional | Bot token from @BotFather. Enables join counts. |
| `TELEGRAM_CHAT_ID` | Optional | `@channel_username` or numeric id like `-1001234567890`. Required for private invite links. |
| `ALLOWED_ORIGINS` | Optional | Comma-separated origins allowed to call the functions. Default `*`. Lock it to your deployed site once live. |

Example generated secrets:

```bash
openssl rand -hex 32   # ADMIN_SESSION_SECRET
openssl rand -hex 32   # IP_HASH_SALT
openssl rand -hex 32   # TELEGRAM_WEBHOOK_SECRET
```

Upload them to Supabase:

```bash
supabase secrets set --env-file supabase/.env.production
```

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_ANON_KEY` are
injected automatically by Supabase — do not add them yourself. The Supabase CLI
rejects secret names that start with `SUPABASE_`, so keep them out of
`supabase/.env.production`.

> Secrets are read on each function start. If a new secret does not seem to
> take effect, run `supabase functions deploy` again.

---

## 5. Run the frontend locally and deploy it

### Local development

```bash
cp .env.example .env
# edit .env:
#   VITE_SUPABASE_URL=https://<ref>.supabase.co
#   VITE_SUPABASE_ANON_KEY=<anon or publishable key>
#   VITE_TELEGRAM_URL=https://t.me/your_channel
pnpm install
pnpm dev
```

- Landing page: <http://localhost:5173/>
- Admin dashboard: <http://localhost:5173/admin>

Without Supabase env vars the landing page still renders and sends visitors to
`VITE_TELEGRAM_URL`; `/admin` explains that Supabase is not configured.

Build and preview the production bundle:

```bash
pnpm build
pnpm preview
```

Production builds default to the GitHub Pages base path `/telegram-join/`, so
the local preview runs at <http://localhost:4173/telegram-join/> and the admin
at <http://localhost:4173/telegram-join/admin>. To build for a domain root
(Vercel, Netlify, or a custom domain), set `VITE_BASE=/` first. The build also
writes `dist/404.html` as a copy of `index.html` for static-host deep links.

### Deploy to GitHub Pages (included)

`.github/workflows/deploy.yml` builds and publishes the site on every push to
`main` (and on manual dispatch).

1. In the GitHub repo, open **Settings → Pages** and set **Build and deployment
   → Source** to **GitHub Actions**.
2. Open **Settings → Secrets and variables → Actions → Variables** and add:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `VITE_TELEGRAM_URL` (recommended, e.g. `https://t.me/your_channel`)
3. Push to `main` and watch the **Deploy to GitHub Pages** workflow finish.

The workflow sets `VITE_BASE` from the repository name, producing
`https://<user>.github.io/<repo>/` with the admin at
`https://<user>.github.io/<repo>/admin`. To use a custom domain at the root,
set a repository variable `VITE_BASE` to `/` and configure the domain in
**Settings → Pages**. When locking down `ALLOWED_ORIGINS`, use the browser
origin only, for example `https://<user>.github.io`.

### Deploy to Vercel

**Dashboard:** import the GitHub repo, then use:

- Framework preset: **Vite**
- Build command: `pnpm build`
- Output directory: `dist`
- Environment variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_TELEGRAM_URL`, and `VITE_BASE=/`

`vercel.json` supplies the SPA rewrite so `/admin` works on refresh, plus basic
security headers and long-lived asset caching.

**CLI:**

```bash
pnpm dlx vercel --prod
```

### Deploy to Netlify

**Dashboard:** import the repo; `netlify.toml` already sets the build command
(`pnpm build`), publish directory (`dist`), SPA redirect, and headers. Add the
`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_TELEGRAM_URL`, and
`VITE_BASE=/` environment variables under **Site configuration → Environment
variables**.

**CLI:**

```bash
pnpm dlx netlify deploy --prod
```

Any other static host works too: build with `VITE_BASE=/ pnpm build`, serve
`dist/`, and rewrite unknown paths to `/index.html` (a `public/_redirects` file
is included for Netlify-style hosts, and `404.html` covers GitHub Pages).

### Lock down CORS (recommended after the first deploy)

Once you know your production URL, update `ALLOWED_ORIGINS` so only your site
can call the functions from a browser:

```bash
# in supabase/.env.production
# GitHub Pages uses the origin only, without the /telegram-join/ path.
ALLOWED_ORIGINS=https://<user>.github.io,http://localhost:5173,http://localhost:4173
```

```bash
supabase secrets set --env-file supabase/.env.production
supabase functions deploy
```

CORS is a browser protection, not the access-control mechanism: `/admin` is
protected by the password and signed session token regardless.

---

## 6. Optional — count Telegram joins

Click tracking works immediately. **Telegram joins** are the chat's current
member count, read from the Telegram Bot API and stored in `stats.total_joins`.
Until a bot is connected the dashboard shows “—” for joins.

### 6.1 Create the bot and add it to your chat

1. Open [@BotFather](https://t.me/BotFather), send `/newbot`, and copy the token.
2. Add the bot to your **channel** or **group** and promote it to **admin**.
   - Admin rights let the bot read the member count reliably.
   - For `chat_member` webhook updates (auto-refresh when someone joins or
     leaves) the bot **must be an admin** in the chat.
3. Find the chat id. For a public channel, open this URL in a browser (replace
   both placeholders):

   ```
   https://api.telegram.org/bot<TOKEN>/getChat?chat_id=@your_channel
   ```

   The response contains `"id": -100…` and `"username"`. You can use either
   `@your_channel` or the numeric id as `TELEGRAM_CHAT_ID`. For a **private**
   invite link (`https://t.me/+…`) the username is not public, so use the
   numeric id.

### 6.2 Set the bot secrets

In `supabase/.env.production`:

```env
TELEGRAM_BOT_TOKEN=123456789:AA...
TELEGRAM_CHAT_ID=@your_channel
```

If you have not set them yet, also generate and set:

```env
TELEGRAM_WEBHOOK_SECRET=<output of: openssl rand -hex 32>
TELEGRAM_INVITE_URL=https://t.me/your_channel
```

Then push secrets and redeploy:

```bash
supabase secrets set --env-file supabase/.env.production
supabase functions deploy
```

Refresh `/admin`: the Join sync panel should now say **Connected**. Press
**Sync now** — the joins card fills with the current member count.

### 6.3 Register the webhook (automatic refresh)

The webhook keeps joins fresh whenever someone enters or leaves the chat.
It needs your project URL and the webhook secret. Pass the function URL
directly, or let the helper reuse `VITE_SUPABASE_URL` from your `.env`:

```bash
# Option A — explicit
pnpm set-webhook --url "https://<ref>.supabase.co/functions/v1/telegram-webhook"

# Option B — uses VITE_SUPABASE_URL from .env (or SUPABASE_URL from the environment)
pnpm set-webhook
```

The helper calls Telegram's `setWebhook` with
`allowed_updates: ["chat_member", "my_chat_member"]` and the secret token. It
prints the registered URL and never echoes the bot token.

Useful follow-ups:

```bash
pnpm set-webhook --info     # check URL, pending updates and last delivery error
pnpm set-webhook --delete   # remove the webhook (manual Sync now still works)
```

> Telegram only sends `chat_member` updates about chats where the bot is an
> admin. `my_chat_member` covers the bot's own membership changes. If you ever
> change `TELEGRAM_CHAT_ID` to a different chat, make sure the bot is an admin
> there too.

### 6.4 What counts as a “join”?

`total_joins` is the chat's **current member count** (including the bot and
other admins), refreshed by the webhook and by **Sync now**. It is not a
cumulative count of people who ever joined; members who leave reduce it. The
Join rate card is therefore “current members ÷ tracked clicks” and is only
meaningful when the link has been shared consistently.

---

## 7. Set the live Telegram link

Three sources are used, in this order:

1. **Dashboard value** — whatever you saved in `/admin → Telegram link`.
2. **`TELEGRAM_INVITE_URL` secret** — used when the dashboard value is empty or still the placeholder `https://t.me/your_channel`.
3. **Built-in placeholder** — `https://t.me/your_channel`.

> While the placeholder is showing, the landing page still works but sends
> people to `https://t.me/your_channel`. The dashboard shows an amber warning
> until a real link is live.

Open `/admin`, sign in with `ADMIN_PASSWORD`, paste your link under
**Telegram link** and press **Save link**. Changes take effect on the next
click — no redeploy. Accepted formats:

- `https://t.me/your_channel`
- `t.me/your_channel` (normalized automatically)
- `https://t.me/+inviteHash` or `https://t.me/joinchat/…`
- `https://t.me/your_bot?start=payload` (bot start links)

Any other host is rejected. To change the link without the dashboard, update
`TELEGRAM_INVITE_URL` and redeploy the functions.

---

## 8. Verify everything

- [ ] `https://your-site/` shows only the Telegram CTA, in Telegram blue `#2AABEE`.
- [ ] Clicking it opens your real Telegram link.
- [ ] `/admin` asks for the password; a wrong password is rejected after a short delay.
- [ ] After signing in, **Total clicks** increases by one for each click you tracked.
- [ ] **Clicks over time** shows a bar for today and **Recent activity** lists the click.
- [ ] Saving a new Telegram link changes where the button sends visitors.
- [ ] With a bot connected, **Sync now** updates **Telegram joins**; joining/leaving the chat updates it automatically when the webhook is registered.
- [ ] After 8 hours, `/admin` asks you to sign in again.
- [ ] `pnpm test:all` and `pnpm build` pass on your machine.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Landing button opens `t.me/your_channel` | Still using the placeholder | Save a real link in `/admin → Telegram link` (or set `TELEGRAM_INVITE_URL`) |
| Clicks are not counted | Functions or migration not deployed, or frontend env vars missing/wrong | Apply the migration, run `supabase functions deploy`, check the curl from step 3 returns `"tracked": true`, and make sure the site was rebuilt with the right `VITE_*` vars |
| `/admin` says “isn't connected to Supabase yet” | `VITE_*` vars missing at build time | Set them in your host's env settings (repository variables on GitHub) and redeploy; Vite bakes them in at build time |
| Page is blank or unstyled on GitHub Pages | Site was built with the wrong `VITE_BASE` for its URL | Leave the workflow default (`/<repo>/`) for project pages, or set `VITE_BASE` to `/` for a custom domain root, then rebuild |
| `/admin` says “Admin access is not configured yet” | `ADMIN_PASSWORD` or `ADMIN_SESSION_SECRET` missing, or secret shorter than 32 characters | Set both in Supabase secrets, redeploy, sign in again |
| “Couldn't reach the server” on login | Functions not deployed, or `ALLOWED_ORIGINS` does not include this site | Deploy functions; add the site's origin to `ALLOWED_ORIGINS` |
| “The admin function isn't deployed yet” (404) | `admin` function missing | `supabase functions deploy` |
| Login says “Too many attempts” | 8 wrong passwords from one IP within 15 minutes | Wait 15 minutes |
| “Telegram didn't return the member count” on Sync now | Bot not in chat / not admin, wrong chat id, or wrong token | Check `TELEGRAM_CHAT_ID` and that the bot is an admin; try `getChat` URL from step 6.1 |
| Joins update on **Sync now** but not automatically | Webhook not registered, bot not admin, or secret mismatch | Run `pnpm set-webhook` and `pnpm set-webhook --info`; confirm `TELEGRAM_WEBHOOK_SECRET` matches on both sides; bot must be admin |
| Dashboard says “Auto-refresh” instead of “Live” | Realtime not receiving `stats` updates | Check **Database → Publications** includes `stats`; counts still refresh every 20 seconds |
| `/admin` returns 404 on refresh | Host has no SPA rewrite | Deploy with the included `vercel.json` / `netlify.toml`, or rewrite all paths to `/index.html` |
| Saving the link fails with “Only t.me links are accepted” | URL is not a Telegram domain | Use `https://t.me/…`; fragments (`#…`) are dropped |

---

## Security notes

- **Public surface is tiny.** The browser only ever holds the anon/publishable
  key. The only table it can read is the aggregate `stats` row (needed for
  Realtime); every other table has RLS enabled with no public policies and no
  table privileges.
- **Click data is anonymous.** No IP addresses, cookies, or identifiers are
  stored. Rate limiting uses `sha256(salt + UTC day + IP)` in memory only for
  the current window; referrers are reduced to a hostname and clipped. Click
  events are pruned after 180 days, rate-limit rows after 1 day.
- **Admin auth is server-side.** The password never reaches the client logic
  beyond the login request; it is compared in constant time inside the `admin`
  function. Sessions are HMAC-SHA256-signed tokens (8-hour expiry) sent in the
  `x-admin-token` header and stored in `sessionStorage`, so closing the tab
  signs you out. Repeated failures are throttled per hashed IP.
- **Secrets stay server-side.** `service_role`, `ADMIN_PASSWORD`,
  `ADMIN_SESSION_SECRET`, `IP_HASH_SALT`, bot token and webhook secret exist
  only in Supabase secrets. `.gitignore` excludes `.env*` (except templates) and
  `supabase/.env.production`.
- **Telegram webhook is authenticated** with a constant-time comparison of the
  secret token header, and it only updates the join counter for the configured
  chat.
- **Rotating `ADMIN_SESSION_SECRET`** immediately invalidates all admin sessions.
