-- Who competitors' ads are for: what they chose, whom the ads reached, and audiences Claude suggests for us.
-- See packages/core/src/ads/audience.ts and packages/core/src/ad-plan/audiences.ts.

-- { "18-24": { "men": 1, "women": 2, "unknown": 0 }, … } over all countries. Empty until the next refresh.
alter table public.ads_library_ads add column reach_by_age jsonb not null default '{}'::jsonb check (jsonb_typeof(reach_by_age) = 'object');

-- Added up here, because a large advertiser has thousands of ads. Made-up sample ads count too: they are
-- only there until the first real refresh.
create view public.ads_competitor_reach with (security_invoker = true) as
  select a.brand_id, a.competitor_id, r.age,
         sum((r.people ->> 'men')::bigint)::bigint as men,
         sum((r.people ->> 'women')::bigint)::bigint as women,
         sum((r.people ->> 'unknown')::bigint)::bigint as unknown
    from public.ads_library_ads a cross join lateral jsonb_each(a.reach_by_age) as r(age, people)
   group by a.brand_id, a.competitor_id, r.age;
create view public.ads_competitor_targeting with (security_invoker = true) as
  select brand_id, competitor_id, targeting -> 'ages' as ages, targeting ->> 'gender' as gender, count(*)::int as ads
    from public.ads_library_ads
   where targeting ?| array['ages', 'gender']
   group by brand_id, competitor_id, targeting -> 'ages', targeting ->> 'gender';
grant select on public.ads_competitor_reach, public.ads_competitor_targeting to authenticated, service_role;

-- One list per workspace; a new one replaces it. Members start it, the worker writes it.
create table public.ads_audience_ideas (
  brand_id uuid primary key references public.brands (id) on delete cascade,
  -- Set by the app before the job is queued, cleared by the worker.
  running boolean not null default false,
  -- Shape: AudienceIdeas in packages/core/src/ad-plan/audiences.ts
  result jsonb check (jsonb_typeof(result) = 'object'),
  last_error text,
  written_at timestamptz,
  updated_at timestamptz not null default now()
);
create trigger ads_audience_ideas_updated_at before update on public.ads_audience_ideas
  for each row execute function public.set_updated_at();
alter table public.ads_audience_ideas enable row level security;
create policy ads_audience_ideas_member on public.ads_audience_ideas for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, insert (brand_id, running), update (brand_id, running) on public.ads_audience_ideas to authenticated;
grant select, insert, update, delete on public.ads_audience_ideas to service_role;

-- A run of this counts like the runs of a plan.
alter table public.ad_plan_runs drop constraint ad_plan_runs_kind_check;
alter table public.ad_plan_runs add constraint ad_plan_runs_kind_check check (kind in ('analysis', 'scripts', 'ideas', 'audiences'));

alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats',
  'ugc_draft_offers', 'ugc_mail_sync', 'refresh_tiktok_tokens',
  'blog_find_topics', 'blog_write_article', 'run_blog', 'make_reel', 'change_reel_music',
  'ads_find_competitors', 'ads_look_up_competitor', 'ads_sync_library', 'ads_sync_all', 'ads_summarize',
  'research_pain_points',
  'ads_plan_analysis', 'ads_plan_scripts', 'ads_plan_ideas', 'ads_draft_check', 'ads_draft_create',
  'ads_suggest_audiences'));

drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and case
      when type in ('ads_find_competitors', 'ads_look_up_competitor', 'ads_sync_library', 'ads_summarize', 'research_pain_points',
                    'ads_plan_analysis', 'ads_plan_scripts', 'ads_plan_ideas', 'ads_suggest_audiences')
        then public.is_brand_member((payload ->> 'brand_id')::uuid)
      else type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts', 'sync_post_stats',
                    'ugc_draft_offers', 'ugc_mail_sync', 'blog_find_topics', 'blog_write_article', 'make_reel', 'change_reel_music')
    end);
