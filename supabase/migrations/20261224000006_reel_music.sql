-- Music for Reels: tracks the brand has a license for. The worker mixes one into every Reel it makes
-- from a carousel, taking the one that was used longest ago. See packages/core/src/music.ts.

create table public.music_tracks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  brand_id uuid not null references public.brands (id) on delete cascade,
  title text not null check (length(title) between 1 and 120),
  mood text not null check (mood in ('calm', 'focus', 'upbeat')),
  -- In the brand-kit bucket, under "<brand id>/…".
  storage_path text not null check (storage_path like brand_id::text || '/%'),
  seconds numeric not null check (seconds > 0),
  -- Where in the track a Reel starts, to skip a slow intro.
  start_at numeric not null default 0 check (start_at >= 0 and start_at < seconds),
  -- Where the track and its license come from, for when Instagram asks.
  license text not null check (length(license) between 1 and 500),
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);
create index music_tracks_brand_idx on public.music_tracks (brand_id);
alter table public.music_tracks enable row level security;
create policy music_tracks_member on public.music_tracks for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, insert, update, delete on public.music_tracks to authenticated;
grant all on public.music_tracks to service_role;

update storage.buckets
  set allowed_mime_types = allowed_mime_types || array['audio/mpeg', 'audio/mp4', 'audio/wav']
  where id = 'brand-kit' and not allowed_mime_types @> array['audio/mpeg'];

-- What kind of music a playbook's Reels get. Without tracks, 'any' simply means no sound.
alter table public.playbooks add column reel_mood text not null default 'any'
  check (reel_mood in ('any', 'none', 'calm', 'focus', 'upbeat'));

alter table public.briefs
  -- Someone picked other music for the finished Reel and the worker is on it.
  add column reel_music_changing boolean not null default false,
  add column reel_music_error text;

alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats',
  'ugc_draft_offers', 'ugc_mail_sync', 'refresh_tiktok_tokens',
  'blog_find_topics', 'blog_write_article', 'run_blog', 'make_reel', 'change_reel_music'));

drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts', 'sync_post_stats',
                 'ugc_draft_offers', 'ugc_mail_sync', 'blog_find_topics', 'blog_write_article', 'make_reel', 'change_reel_music'));
