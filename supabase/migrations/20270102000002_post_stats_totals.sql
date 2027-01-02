-- Numbers of promoted posts. Instagram's views, reach, likes and comments leave out what an ad brought;
-- these are its totals with ads (and with views on Facebook). The same as the others for a post without an ad.
-- null = not read yet, TikTok, or Instagram refused them. It gives no totals for shares and saves.
alter table public.post_stats
  add column total_views integer,
  add column total_viewers integer,
  add column total_likes integer,
  add column total_comments integer;

-- The view's column list is fixed when it is created, so it has to be replaced to get the new ones.
create or replace view public.post_stats_latest with (security_invoker = true) as
  select distinct on (variant_id) *
    from public.post_stats
   order by variant_id, fetched_at desc;
