-- What the pictures of a rival's video ad show: made with AI or not, and what happens in it. Kept so that no
-- video is looked at twice; see packages/core/src/ad-plan/ai-ads.ts. The pictures themselves are not stored.
create table public.ads_video_looks (
  -- Number of the ad in Meta's library. Public ads, the same for every workspace.
  external_id text primary key check (external_id ~ '^[0-9]{1,30}$'),
  -- Shape: VideoLook in packages/core/src/ad-plan/types.ts
  look jsonb not null check (jsonb_typeof(look) = 'object'),
  looked_at timestamptz not null default now()
);
-- Only the worker: people see what they need in ads_top_ads.
alter table public.ads_video_looks enable row level security;
revoke all on public.ads_video_looks from anon, authenticated;
grant select, insert, update, delete on public.ads_video_looks to service_role;

-- Lists of the old search, which took any ad that said it was made with AI, whoever it was for.
delete from public.ads_top_ads where kind = 'ai';
