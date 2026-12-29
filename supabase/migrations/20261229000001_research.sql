-- Customer research: pain points suggested from App Store reviews of similar apps and from what
-- competitors' ads talk about. A person accepts or turns down each one; accepted ones become ordinary
-- pain points, which playbooks already write about. See packages/core/src/research/.
--
-- Reviews themselves are not stored, only the short quotes a suggestion is based on, without names.

-- ---------------------------------------------------------------------------
-- State of the research: one row per brand
-- ---------------------------------------------------------------------------
create table public.research_settings (
  brand_id uuid primary key references public.brands (id) on delete cascade,
  running boolean not null default false,
  -- Kept by the worker:
  last_error text,
  last_run_at timestamptz,
  apps_read integer not null default 0,
  reviews_read integer not null default 0,
  found integer not null default 0
);
alter table public.research_settings enable row level security;
create policy research_settings_member on public.research_settings for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, insert (brand_id, running), update (brand_id, running) on public.research_settings to authenticated;
grant select, insert, update, delete on public.research_settings to service_role;

-- ---------------------------------------------------------------------------
-- Apps whose reviews are read: competitors found in the App Store, and apps added by link.
-- ---------------------------------------------------------------------------
create table public.research_apps (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands (id) on delete cascade,
  -- Apple's number for the app.
  app_id text not null check (app_id ~ '^[0-9]{5,15}$'),
  competitor_id uuid,
  name text not null check (length(trim(name)) between 1 and 200),
  developer text not null default '' check (length(developer) <= 200),
  url text not null check (url ~ '^https://apps\.apple\.com/[a-z]{2}/app/id[0-9]{5,15}$'),
  matched_by text not null default 'link' check (matched_by in ('name', 'website', 'link')),
  -- removed ones stay, so the next run doesn't find them again.
  status text not null default 'active' check (status in ('active', 'removed')),
  -- null = not read yet.
  reviews_read integer,
  last_read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (brand_id, app_id),
  foreign key (competitor_id, brand_id) references public.ads_competitors (id, brand_id) on delete set null (competitor_id)
);
create index research_apps_competitor_idx on public.research_apps (competitor_id) where competitor_id is not null;
alter table public.research_apps enable row level security;
create policy research_apps_member on public.research_apps for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, insert (brand_id, app_id, name, developer, url), update (status) on public.research_apps to authenticated;
grant select, insert, update, delete on public.research_apps to service_role;

-- ---------------------------------------------------------------------------
-- Suggestions. Turned-down ones stay, so they aren't suggested again.
-- ---------------------------------------------------------------------------
create table public.research_suggestions (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands (id) on delete cascade,
  -- The audience it seems to fit; the person decides.
  audience_id uuid,
  pain text not null check (length(trim(pain)) between 1 and 500),
  -- What our product does about it.
  fit text not null default '',
  -- How many of the reviews say so.
  mentions integer not null default 0,
  -- [{ kind: "review", app, country, rating, date, quote } | { kind: "ad", competitor_id, competitor, point, ads }]
  evidence jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence) = 'array'),
  status text not null default 'new' check (status in ('new', 'accepted', 'rejected')),
  created_at timestamptz not null default now(),
  foreign key (audience_id, brand_id) references public.audiences (id, brand_id) on delete set null (audience_id)
);
create index research_suggestions_brand_idx on public.research_suggestions (brand_id, status, created_at desc);
create index research_suggestions_audience_idx on public.research_suggestions (audience_id) where audience_id is not null;
alter table public.research_suggestions enable row level security;
create policy research_suggestions_select on public.research_suggestions for select to authenticated
  using ((select public.is_brand_member(brand_id)));
create policy research_suggestions_update on public.research_suggestions for update to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, update (status) on public.research_suggestions to authenticated;
grant select, insert, update, delete on public.research_suggestions to service_role;

-- Accepting writes the pain point and closes the suggestion together. Runs with the member's own
-- rights. False if someone already decided, so a double click adds nothing twice.
create function public.accept_research_suggestion(p_id uuid, p_audience_id uuid, p_text text) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
  v_brand uuid;
begin
  update public.research_suggestions set status = 'accepted' where id = p_id and status = 'new' returning brand_id into v_brand;
  if v_brand is null then
    return false;
  end if;
  insert into public.pain_points (brand_id, audience_id, description) values (v_brand, p_audience_id, trim(p_text));
  return true;
end $$;
revoke all on function public.accept_research_suggestion(uuid, uuid, text) from public, anon;
grant execute on function public.accept_research_suggestion(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Job
-- ---------------------------------------------------------------------------
alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats',
  'ugc_draft_offers', 'ugc_mail_sync', 'refresh_tiktok_tokens',
  'blog_find_topics', 'blog_write_article', 'run_blog', 'make_reel', 'change_reel_music',
  'ads_find_competitors', 'ads_look_up_competitor', 'ads_sync_library', 'ads_sync_all', 'ads_summarize',
  'research_pain_points'));

drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and case
      when type in ('ads_find_competitors', 'ads_look_up_competitor', 'ads_sync_library', 'ads_summarize', 'research_pain_points')
        then public.is_brand_member((payload ->> 'brand_id')::uuid)
      else type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts', 'sync_post_stats',
                    'ugc_draft_offers', 'ugc_mail_sync', 'blog_find_topics', 'blog_write_article', 'make_reel', 'change_reel_music')
    end);
