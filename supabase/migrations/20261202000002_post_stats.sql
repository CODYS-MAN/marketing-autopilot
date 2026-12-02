-- Post stats from Instagram (views, reach, likes, comments, shares, saves) for posts published
-- through the tool. The worker's sync_post_stats job adds one row per post on every sync (every
-- 6 hours, and on "Refresh now"), so the numbers can be compared over time; the Stats page reads
-- the latest row of each post.

create table public.post_stats (
  id bigint generated always as identity primary key,
  brand_id uuid not null references public.brands (id) on delete cascade,
  variant_id uuid not null references public.variants (id) on delete cascade,
  fetched_at timestamptz not null default now(),
  -- null = Instagram didn't return it (e.g. views need the instagram_manage_insights permission)
  views integer,
  reach integer,
  likes integer,
  comments integer,
  shares integer,
  saves integer,
  total_interactions integer
);
create index post_stats_variant_idx on public.post_stats (variant_id, fetched_at desc);
create index post_stats_brand_idx on public.post_stats (brand_id, fetched_at desc);

alter table public.post_stats enable row level security;
-- Members read their workspace's stats; only the worker (service role) writes them.
create policy post_stats_select on public.post_stats for select to authenticated
  using ((select public.is_brand_member(brand_id)));
grant select on public.post_stats to authenticated;
grant select, insert, update, delete on public.post_stats to service_role;

-- The latest reading of every post. security_invoker: the reader's RLS applies.
create view public.post_stats_latest with (security_invoker = true) as
  select distinct on (variant_id) *
    from public.post_stats
   order by variant_id, fetched_at desc;
grant select on public.post_stats_latest to authenticated, service_role;

-- The sync job: started by the timer below, or by "Refresh now" on the Stats page.
alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats'));

drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts', 'sync_post_stats'));

select cron.schedule(
  'sync-post-stats',
  '7 */6 * * *',
  $$ insert into public.jobs (owner_id, type, payload, dedupe_key, max_attempts)
     values (null, 'sync_post_stats', '{}'::jsonb, 'sync_post_stats', 2)
     on conflict do nothing $$
);
