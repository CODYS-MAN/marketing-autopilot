-- "Find top rated ad": video ads of anybody that are worth learning from, for one suggested audience, and lists
-- of ads that make versions of one of them. See packages/core/src/ad-plan/top-ads.ts.

-- One list per suggested audience and kind; a new one replaces it. The worker deletes them all when it
-- writes new audiences, because their numbers start again.
create table public.ads_top_ads (
  brand_id uuid not null references public.brands (id) on delete cascade,
  -- Number of the audience in ads_audience_ideas.result.
  audience integer not null check (audience between 1 and 100),
  -- any = every video ad. ai = only those that say they were made with AI.
  kind text not null check (kind in ('any', 'ai')),
  -- Set by the app before the job is queued, cleared by the worker.
  running boolean not null default false,
  -- Shape: TopAds in packages/core/src/ad-plan/types.ts
  result jsonb check (jsonb_typeof(result) = 'object'),
  last_error text,
  written_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (brand_id, audience, kind)
);
create trigger ads_top_ads_updated_at before update on public.ads_top_ads
  for each row execute function public.set_updated_at();
alter table public.ads_top_ads enable row level security;
create policy ads_top_ads_member on public.ads_top_ads for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, insert (brand_id, audience, kind, running), update (brand_id, audience, kind, running) on public.ads_top_ads to authenticated;
grant select, insert, update, delete on public.ads_top_ads to service_role;

-- The ad of somebody else that a list of ads makes versions of: { audience, kind, watch, advertiser, seen }.
-- Only for a new list: what it was made from never changes.
alter table public.ad_plans add column top_ad jsonb
  check (jsonb_typeof(top_ad) = 'object' and length(top_ad::text) <= 4000);
grant insert (top_ad) on public.ad_plans to authenticated;

-- Counted on its own: a search costs far less than a run of a plan.
alter table public.ad_plan_runs drop constraint ad_plan_runs_kind_check;
alter table public.ad_plan_runs add constraint ad_plan_runs_kind_check check (kind in ('analysis', 'scripts', 'ideas', 'audiences', 'top_ads'));

alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats',
  'ugc_draft_offers', 'ugc_mail_sync', 'refresh_tiktok_tokens',
  'blog_find_topics', 'blog_write_article', 'run_blog', 'make_reel', 'change_reel_music',
  'ads_find_competitors', 'ads_look_up_competitor', 'ads_sync_library', 'ads_sync_all', 'ads_summarize',
  'research_pain_points',
  'ads_plan_analysis', 'ads_plan_scripts', 'ads_plan_ideas', 'ads_draft_check', 'ads_draft_create',
  'ads_suggest_audiences', 'ads_find_top_ads'));

drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and case
      when type in ('ads_find_competitors', 'ads_look_up_competitor', 'ads_sync_library', 'ads_summarize', 'research_pain_points',
                    'ads_plan_analysis', 'ads_plan_scripts', 'ads_plan_ideas', 'ads_suggest_audiences', 'ads_find_top_ads')
        then public.is_brand_member((payload ->> 'brand_id')::uuid)
      else type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts', 'sync_post_stats',
                    'ugc_draft_offers', 'ugc_mail_sync', 'blog_find_topics', 'blog_write_article', 'make_reel', 'change_reel_music')
    end);
