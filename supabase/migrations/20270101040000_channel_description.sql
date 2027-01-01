-- ===========================================================================
-- Telegram Join — cached public channel description
--
--   * Public t.me pages expose the channel description alongside the title
--     and avatar. Store it with the rest of the cached identity so the
--     landing page can show it automatically.
--   * Clear older cache timestamps once so existing workspaces refetch their
--     metadata on the next preview or save.
-- ===========================================================================

alter table public.app_settings
  add column if not exists channel_description text;

alter table public.admin_workspaces
  add column if not exists channel_description text;

update public.app_settings
  set channel_meta_at = null
  where channel_meta_at is not null;

update public.admin_workspaces
  set channel_meta_at = null
  where channel_meta_at is not null;
