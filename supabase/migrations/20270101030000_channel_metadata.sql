-- ===========================================================================
-- Telegram Join — cached public channel identity for the landing page
--
--   * The admin panel saves a Telegram destination; the Edge Function reads
--     the public t.me page once, then stores the channel title and avatar
--     URL here so the landing page can show them without scraping on every
--     visit.
--   * `channel_meta_url` and `channel_meta_at` record which link the cached
--     identity belongs to and when it was last refreshed.
--   * Private invite links have no public profile page; their title and photo
--     stay null and the landing page uses its generic fallback.
-- ===========================================================================

alter table public.app_settings
  add column if not exists channel_title text,
  add column if not exists channel_photo_url text,
  add column if not exists channel_meta_url text,
  add column if not exists channel_meta_at timestamptz;

alter table public.admin_workspaces
  add column if not exists channel_title text,
  add column if not exists channel_photo_url text,
  add column if not exists channel_meta_url text,
  add column if not exists channel_meta_at timestamptz;
