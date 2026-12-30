-- Ad plans: from competitors' ads to campaign ideas, scripts and a paused draft in Meta Ads. The short way,
-- "Suggest ads", is the same thing with a list of single ads instead of campaigns.
-- See packages/core/src/ad-plan/ and README.md → Ad plans.
--
-- Two stops need a person: choosing a campaign or ads (any member), and approving the exact setup that is
-- sent to Meta (an owner). The second one is enforced here, not only in the app.

-- What happens in the first seconds of a video ad. Meta's library API has no videos, so people fill it in.
alter table public.ads_library_ads add column hook text not null default '' check (length(hook) <= 300);
grant update (hook) on public.ads_library_ads to authenticated;

-- A second Meta login, for creating drafts. Reading competitors' ads keeps its own, weaker one.
alter table public.ads_connections drop constraint ads_connections_kind_check;
alter table public.ads_connections add constraint ads_connections_kind_check check (kind in ('meta_ad_library', 'meta_ads'));

-- ---------------------------------------------------------------------------
-- Plans
-- ---------------------------------------------------------------------------
create table public.ad_plans (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands (id) on delete cascade,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  -- campaigns = three campaigns, one of them with scripts. ads = a list of single ads, each with its script.
  kind text not null default 'campaigns' check (kind in ('campaigns', 'ads')),
  -- What the person entered:
  market text not null check (market ~ '^[A-Z]{2}$'),
  audience text not null check (length(trim(audience)) between 1 and 500),
  -- Paid ads are for adults only.
  age_min integer not null default 18 check (age_min between 18 and 65),
  age_max integer not null default 65 check (age_max between 18 and 65),
  -- For a list of ads the money comes last, when some are picked.
  daily_budget numeric(12, 2) check (daily_budget > 0 and daily_budget <= 1000000),
  currency text check (currency ~ '^[A-Z]{3}$'),
  -- Meta wants more than 24 hours for a budget with an end date.
  days integer check (days between 2 and 90),
  app_store_url text check (app_store_url ~ '^https://apps\.apple\.com/' and length(app_store_url) <= 500),
  ad_account_id text check (ad_account_id ~ '^[0-9]{5,20}$'),
  earlier_results text not null default '' check (length(earlier_results) <= 2000),
  notes text not null default '' check (length(notes) <= 2000),
  -- What the worker is doing now; the app sets it before the job is queued.
  running text check (running in ('analysis', 'scripts', 'ideas')),
  last_error text,
  -- Written by the worker. Shapes: packages/core/src/ad-plan/types.ts
  analysis jsonb,
  analysed_at timestamptz,
  -- Number of the chosen campaign in analysis.campaigns.
  chosen integer check (chosen between 1 and 3),
  scripts jsonb,
  -- Only for a list of ads: the ads, and the numbers of those that go into the campaign.
  ideas jsonb check (jsonb_typeof(ideas) = 'array'),
  picked integer[] check (cardinality(picked) between 1 and 6),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, brand_id),
  check (age_min <= age_max),
  check (kind = 'ads' or (daily_budget is not null and currency is not null and days is not null))
);
create index ad_plans_brand_idx on public.ad_plans (brand_id, created_at desc);
create index ad_plans_created_by_idx on public.ad_plans (created_by) where created_by is not null;
create trigger ad_plans_updated_at before update on public.ad_plans
  for each row execute function public.set_updated_at();
alter table public.ad_plans enable row level security;

-- ---------------------------------------------------------------------------
-- The draft in Meta Ads: one per plan, so a plan never makes a second campaign.
-- ---------------------------------------------------------------------------
create table public.ad_drafts (
  plan_id uuid primary key,
  brand_id uuid not null references public.brands (id) on delete cascade,
  -- checking → blocked | ready → approved → created | failed
  status text not null default 'checking' check (status in ('checking', 'blocked', 'ready', 'approved', 'created', 'failed')),
  start_on date not null,
  -- [{ key, state: ok | missing | unknown, title, detail, fix }]
  checks jsonb not null default '[]'::jsonb check (jsonb_typeof(checks) = 'array'),
  checked_at timestamptz,
  -- Everything that would be sent to Meta, as the person sees it.
  setup jsonb,
  setup_hash text generated always as (md5(setup::text)) stored,
  -- The setup an owner said yes to.
  approved_hash text,
  approved_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (plan_id, brand_id) references public.ad_plans (id, brand_id) on delete cascade
);
create index ad_drafts_brand_idx on public.ad_drafts (brand_id);
create index ad_drafts_approved_by_idx on public.ad_drafts (approved_by) where approved_by is not null;
create trigger ad_drafts_updated_at before update on public.ad_drafts
  for each row execute function public.set_updated_at();
alter table public.ad_drafts enable row level security;
create policy ad_drafts_select on public.ad_drafts for select to authenticated
  using ((select public.is_brand_member(brand_id)));
grant select on public.ad_drafts to authenticated;
grant select, insert, update, delete on public.ad_drafts to service_role;

-- What was sent to Meta. Written before each call; the id is the key that keeps a retry from creating
-- a second one (Meta remembers it for 7 days).
create table public.ad_draft_objects (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.ad_drafts (plan_id) on delete cascade,
  brand_id uuid not null references public.brands (id) on delete cascade,
  kind text not null check (kind in ('campaign', 'adset')),
  position integer not null check (position between 1 and 5),
  name text not null,
  -- sent = Meta may have it already, because no answer came back yet.
  state text not null default 'planned' check (state in ('planned', 'sent', 'created', 'refused')),
  external_id text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (plan_id, kind, position),
  check ((state = 'created') = (external_id is not null))
);
create index ad_draft_objects_brand_idx on public.ad_draft_objects (brand_id);
alter table public.ad_draft_objects enable row level security;
create policy ad_draft_objects_select on public.ad_draft_objects for select to authenticated
  using ((select public.is_brand_member(brand_id)));
grant select on public.ad_draft_objects to authenticated;
grant select, insert, update, delete on public.ad_draft_objects to service_role;

-- Holds for the worker too: nothing counts as approved unless the approval is for this very setup, and
-- a setup can't change any more once something of it may be in Meta.
create function public.ad_drafts_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status in ('approved', 'created') and (new.setup is null or new.approved_hash is distinct from md5(new.setup::text)) then
    raise exception 'This setup was not approved.';
  end if;
  if tg_op = 'UPDATE' and new.setup is distinct from old.setup
     and exists (select 1 from public.ad_draft_objects o where o.plan_id = old.plan_id and o.state in ('sent', 'created')) then
    raise exception 'This setup was already sent to Meta.';
  end if;
  return new;
end $$;
create trigger ad_drafts_guard before insert or update on public.ad_drafts
  for each row execute function public.ad_drafts_guard();
revoke all on function public.ad_drafts_guard() from public, anon, authenticated;

-- Plans: members read, write their input and choose. A plan whose draft may be in Meta can't be deleted.
create policy ad_plans_select on public.ad_plans for select to authenticated
  using ((select public.is_brand_member(brand_id)));
create policy ad_plans_insert on public.ad_plans for insert to authenticated
  with check ((select public.is_brand_member(brand_id)));
create policy ad_plans_update on public.ad_plans for update to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
create policy ad_plans_delete on public.ad_plans for delete to authenticated
  using ((select public.is_brand_member(brand_id))
    and not exists (select 1 from public.ad_drafts d where d.plan_id = id and d.status in ('approved', 'created', 'failed')));
grant select, delete,
  insert (brand_id, kind, market, audience, age_min, age_max, daily_budget, currency, days, app_store_url, ad_account_id, earlier_results, notes, running),
  update (market, audience, age_min, age_max, daily_budget, currency, days, app_store_url, ad_account_id, earlier_results, notes, running, last_error, chosen, picked)
  on public.ad_plans to authenticated;
grant select, insert, update, delete on public.ad_plans to service_role;

-- Starts the check that builds the setup, first or again. False once something may already be in Meta:
-- then only the same setup can be tried again.
create function public.check_ad_draft(p_plan_id uuid, p_start_on date) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_brand uuid;
begin
  select brand_id into v_brand from public.ad_plans
   where id = p_plan_id
     and case kind when 'ads' then ideas is not null and picked is not null and daily_budget is not null and currency is not null and days is not null
                   else scripts is not null end;
  if v_brand is null or not public.is_brand_member(v_brand) then
    return false;
  end if;
  insert into public.ad_drafts as d (plan_id, brand_id, start_on) values (p_plan_id, v_brand, p_start_on)
    on conflict (plan_id) do update
      set status = 'checking', start_on = excluded.start_on, last_error = null, approved_hash = null, approved_by = null, approved_at = null
      where d.status in ('checking', 'blocked', 'ready', 'failed')
        and not exists (select 1 from public.ad_draft_objects o where o.plan_id = d.plan_id and o.state in ('sent', 'created'));
  if not found then
    return false;
  end if;
  delete from public.ad_draft_objects where plan_id = p_plan_id;
  insert into public.jobs (owner_id, type, payload, dedupe_key, max_attempts)
    values (auth.uid(), 'ads_draft_check', jsonb_build_object('brand_id', v_brand, 'plan_id', p_plan_id), 'ads-draft-check:' || p_plan_id::text, 3)
    on conflict do nothing;
  return true;
end $$;
revoke all on function public.check_ad_draft(uuid, date) from public, anon;
grant execute on function public.check_ad_draft(uuid, date) to authenticated;

-- The only way to create something in Meta. An owner approves the setup they saw: if it changed in the
-- meantime, the hash no longer fits and nothing happens. After a failure the same setup can be tried again.
create function public.approve_ad_draft(p_plan_id uuid, p_hash text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  d public.ad_drafts;
begin
  select * into d from public.ad_drafts where plan_id = p_plan_id for update;
  if d.plan_id is null or not public.is_brand_member(d.brand_id) then
    return false;
  end if;
  if not public.is_brand_owner(d.brand_id) then
    raise exception 'Only an owner of the workspace can approve this.';
  end if;
  if p_hash is null or d.setup_hash is distinct from p_hash or not (d.status = 'ready' or (d.status = 'failed' and d.approved_hash = p_hash)) then
    return false;
  end if;
  update public.ad_drafts
     set status = 'approved', approved_hash = p_hash, approved_by = auth.uid(), approved_at = now(), last_error = null
   where plan_id = p_plan_id;
  insert into public.jobs (owner_id, type, payload, dedupe_key, max_attempts)
    values (auth.uid(), 'ads_draft_create', jsonb_build_object('brand_id', d.brand_id, 'plan_id', p_plan_id), 'ads-draft-create:' || p_plan_id::text, 5)
    on conflict do nothing;
  insert into public.audit_log (owner_id, action, entity, entity_id, data)
    values (auth.uid(), 'ad_draft_approved', 'ad_plan', p_plan_id::text, jsonb_build_object('setup', d.setup, 'hash', p_hash));
  return true;
end $$;
revoke all on function public.approve_ad_draft(uuid, text) from public, anon;
grant execute on function public.approve_ad_draft(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Every Claude run of a plan, to keep one workspace from using up the credit of all of them.
-- ---------------------------------------------------------------------------
create table public.ad_plan_runs (
  id bigint generated always as identity primary key,
  brand_id uuid not null references public.brands (id) on delete cascade,
  kind text not null check (kind in ('analysis', 'scripts', 'ideas')),
  created_at timestamptz not null default now()
);
create index ad_plan_runs_brand_idx on public.ad_plan_runs (brand_id, created_at desc);
alter table public.ad_plan_runs enable row level security;
grant select, insert, delete on public.ad_plan_runs to service_role;
grant usage, select on sequence public.ad_plan_runs_id_seq to service_role;

-- ---------------------------------------------------------------------------
-- Jobs. The two draft jobs aren't in the policy: only the functions above start them.
-- ---------------------------------------------------------------------------
alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats',
  'ugc_draft_offers', 'ugc_mail_sync', 'refresh_tiktok_tokens',
  'blog_find_topics', 'blog_write_article', 'run_blog', 'make_reel', 'change_reel_music',
  'ads_find_competitors', 'ads_look_up_competitor', 'ads_sync_library', 'ads_sync_all', 'ads_summarize',
  'research_pain_points',
  'ads_plan_analysis', 'ads_plan_scripts', 'ads_plan_ideas', 'ads_draft_check', 'ads_draft_create'));

drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and case
      when type in ('ads_find_competitors', 'ads_look_up_competitor', 'ads_sync_library', 'ads_summarize', 'research_pain_points',
                    'ads_plan_analysis', 'ads_plan_scripts', 'ads_plan_ideas')
        then public.is_brand_member((payload ->> 'brand_id')::uuid)
      else type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts', 'sync_post_stats',
                    'ugc_draft_offers', 'ugc_mail_sync', 'blog_find_topics', 'blog_write_article', 'make_reel', 'change_reel_music')
    end);
