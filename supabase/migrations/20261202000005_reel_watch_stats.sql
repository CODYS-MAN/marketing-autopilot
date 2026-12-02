-- Reels: how long people watch and how many swipe away. null for other posts.
alter table public.post_stats
  add column avg_watch_ms integer,
  add column skip_rate numeric(5, 2);

-- The view's column list is fixed when it is created, so it has to be replaced to get the new ones.
create or replace view public.post_stats_latest with (security_invoker = true) as
  select distinct on (variant_id) *
    from public.post_stats
   order by variant_id, fetched_at desc;
