-- Carousel → Reel: the worker can turn a carousel's slides into a vertical video that pages through
-- them. The Reel is a second variant of the same brief, with its own caption, slot and stats, so the
-- two formats can be compared post by post.

-- Playbooks: make a Reel from every carousel (Instagram accounts only).
alter table public.playbooks add column make_reels boolean not null default false;

alter table public.briefs
  -- null = no Reel asked for.
  add column reel_status text check (reel_status in ('making', 'ready', 'failed')),
  add column reel_error text,
  -- The finished videos: { "en-US": { "video": "<path>.mp4", "cover": "<path>.jpg", "seconds": 24.5 } }
  add column reel_media jsonb not null default '{}'::jsonb check (jsonb_typeof(reel_media) = 'object');

-- An account may now post a brief twice: once as a carousel, once as a Reel.
alter table public.variants drop constraint variants_brief_id_account_id_key;
alter table public.variants add constraint variants_brief_account_kind_key unique (brief_id, account_id, kind);

alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats',
  'ugc_draft_offers', 'ugc_mail_sync', 'refresh_tiktok_tokens',
  'blog_find_topics', 'blog_write_article', 'run_blog', 'make_reel'));

drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts', 'sync_post_stats',
                 'ugc_draft_offers', 'ugc_mail_sync', 'blog_find_topics', 'blog_write_article', 'make_reel'));
