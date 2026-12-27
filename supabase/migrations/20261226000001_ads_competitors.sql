-- Ads module, part 1: competitors and the ads they show.
-- Meta ads come from the Ad Library API (EU, UK and Brazil, past year). TikTok has no source we may
-- use for this, so its ads are links to the public library plus ads added by hand.
-- See packages/core/src/ads/.

-- ---------------------------------------------------------------------------
-- Settings: one row per brand
-- ---------------------------------------------------------------------------
create table public.ads_settings (
  brand_id uuid primary key references public.brands (id) on delete cascade,
  -- The product's website, e.g. flashblock.app (no scheme, no path). Where the competitor search starts.
  website text check (website ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' and website like '%.%'),
  -- Kept by the worker:
  finding_competitors boolean not null default false,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger ads_settings_updated_at before update on public.ads_settings
  for each row execute function public.set_updated_at();
alter table public.ads_settings enable row level security;
create policy ads_settings_member on public.ads_settings for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select on public.ads_settings to authenticated;
grant insert (brand_id, website, finding_competitors) on public.ads_settings to authenticated;
grant update (brand_id, website, finding_competitors) on public.ads_settings to authenticated;
grant select, insert, update, delete on public.ads_settings to service_role;

-- ---------------------------------------------------------------------------
-- Connections to ad services. Separate from `accounts`, which is about posting.
-- The token is in Vault; members see the state of a connection, never its token.
-- ---------------------------------------------------------------------------
create table public.ads_connections (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands (id) on delete cascade,
  kind text not null check (kind in ('meta_ad_library')),
  status text not null default 'connected' check (status in ('connected', 'needs_reauth')),
  token_secret_id uuid,
  expires_at timestamptz,
  last_error text,
  -- The service asked us to wait until then.
  rate_limited_until timestamptz,
  connected_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brand_id, kind)
);
create trigger ads_connections_updated_at before update on public.ads_connections
  for each row execute function public.set_updated_at();
alter table public.ads_connections enable row level security;
create policy ads_connections_select on public.ads_connections for select to authenticated
  using ((select public.is_brand_member(brand_id)));
create policy ads_connections_delete on public.ads_connections for delete to authenticated
  using ((select public.is_brand_owner(brand_id)));
grant select (id, brand_id, kind, status, expires_at, last_error, rate_limited_until, created_at, updated_at), delete on public.ads_connections to authenticated;
grant select, insert, update, delete on public.ads_connections to service_role;

create or replace function public.store_ads_token(
  p_brand_id uuid, p_kind text, p_token text, p_expires_at timestamptz, p_user_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  c public.ads_connections;
begin
  insert into public.ads_connections (brand_id, kind) values (p_brand_id, p_kind) on conflict (brand_id, kind) do nothing;
  select * into c from public.ads_connections where brand_id = p_brand_id and kind = p_kind for update;
  if c.token_secret_id is null then
    c.token_secret_id := vault.create_secret(p_token, 'ads_token_' || c.id::text, 'Ads service access token');
  else
    perform vault.update_secret(c.token_secret_id, p_token);
  end if;
  update public.ads_connections
     set token_secret_id = c.token_secret_id, expires_at = p_expires_at, status = 'connected',
         last_error = null, rate_limited_until = null, connected_by = p_user_id
   where id = c.id;
  return c.id;
end $$;

create or replace function public.get_ads_token(p_connection_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select s.decrypted_secret
    from public.ads_connections c
    join vault.decrypted_secrets s on s.id = c.token_secret_id
   where c.id = p_connection_id
$$;
revoke all on function public.store_ads_token(uuid, text, text, timestamptz, uuid) from public, anon, authenticated;
revoke all on function public.get_ads_token(uuid) from public, anon, authenticated;
grant execute on function public.store_ads_token(uuid, text, text, timestamptz, uuid) to service_role;
grant execute on function public.get_ads_token(uuid) to service_role;

create or replace function public.ads_connections_delete_token() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.token_secret_id is not null then
    delete from vault.secrets where id = old.token_secret_id;
  end if;
  return old;
end $$;
create trigger ads_connections_delete_token after delete on public.ads_connections
  for each row execute function public.ads_connections_delete_token();

-- ---------------------------------------------------------------------------
-- Competitors
-- ---------------------------------------------------------------------------
create table public.ads_competitors (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 200),
  -- What the person pasted, or the suggested website: where the lookup starts.
  input text not null default '' check (length(input) <= 500),
  reason text not null default '',
  source text not null default 'added' check (source in ('suggested', 'added')),
  -- removed ones stay, so they aren't suggested again.
  status text not null default 'confirmed' check (status in ('suggested', 'confirmed', 'removed')),
  -- Finding the website, Facebook Page and TikTok advertiser:
  lookup text not null default 'none' check (lookup in ('none', 'running', 'done', 'failed')),
  lookup_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Lets the tables below prove that a competitor belongs to the same brand.
  unique (id, brand_id)
);
create unique index ads_competitors_name_idx on public.ads_competitors (brand_id, lower(trim(name)));
create trigger ads_competitors_updated_at before update on public.ads_competitors
  for each row execute function public.set_updated_at();
alter table public.ads_competitors enable row level security;
create policy ads_competitors_member on public.ads_competitors for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, insert, update, delete on public.ads_competitors to authenticated, service_role;

-- A competitor's website, Facebook Page(s) and TikTok advertiser. When it isn't clear which one is
-- right, all of them are candidates until a person picks.
create table public.ads_competitor_identities (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null,
  competitor_id uuid not null,
  kind text not null check (kind in ('website', 'facebook_page', 'tiktok_advertiser')),
  -- Website: host. Facebook: Page ID. TikTok: the advertiser name to search for.
  external_id text not null check (length(external_id) between 1 and 300),
  name text not null default '',
  -- Why we think it's them.
  evidence text not null default '',
  status text not null default 'candidate' check (status in ('candidate', 'confirmed', 'rejected')),
  -- null on a confirmed row: matched automatically.
  confirmed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (competitor_id, brand_id) references public.ads_competitors (id, brand_id) on delete cascade,
  unique (competitor_id, kind, external_id),
  check (kind <> 'facebook_page' or external_id ~ '^[0-9]{5,25}$')
);
create index ads_competitor_identities_brand_idx on public.ads_competitor_identities (brand_id);
alter table public.ads_competitor_identities enable row level security;
create policy ads_competitor_identities_member on public.ads_competitor_identities for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, insert, update, delete on public.ads_competitor_identities to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Ads. Rows from a library are written by the worker only. People add ads by hand, and fill in what
-- Meta doesn't return (button, landing page).
-- ---------------------------------------------------------------------------
create table public.ads_library_ads (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null,
  competitor_id uuid not null,
  provider text not null check (provider in ('meta_ad_library', 'manual', 'sample')),
  platform text not null check (platform in ('meta', 'tiktok')),
  external_id text not null default gen_random_uuid()::text,
  page_id text,
  page_name text not null default '',
  bodies text[] not null default '{}',
  link_titles text[] not null default '{}',
  link_descriptions text[] not null default '{}',
  -- Text in the link area. Often a domain, but not the landing page.
  link_captions text[] not null default '{}',
  format text check (format in ('image', 'video', 'text', 'carousel')),
  placements text[] not null default '{}',
  languages text[] not null default '{}',
  started_on date,
  -- When the advertiser wants it to stop; null = no end date.
  stops_on date,
  active boolean not null default true,
  -- null = the source didn't say.
  reach_eu bigint check (reach_eu >= 0),
  reach_uk bigint check (reach_uk >= 0),
  reach_br bigint check (reach_br >= 0),
  -- { "DE": 1200, … }, or countries without a number for ads added by hand ({ "DE": null }).
  reach_by_country jsonb not null default '{}'::jsonb check (jsonb_typeof(reach_by_country) = 'object'),
  -- { ages, gender, locations, payers }
  targeting jsonb not null default '{}'::jsonb check (jsonb_typeof(targeting) = 'object'),
  -- Filled in by hand:
  cta text not null default '' check (length(cta) <= 100),
  landing_url text not null default '' check (landing_url = '' or landing_url ~* '^https?://'),
  link_url text not null default '' check (link_url = '' or link_url ~* '^https?://'),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  foreign key (competitor_id, brand_id) references public.ads_competitors (id, brand_id) on delete cascade,
  unique (competitor_id, provider, external_id)
);
create index ads_library_ads_brand_idx on public.ads_library_ads (brand_id, competitor_id, active, started_on);
alter table public.ads_library_ads enable row level security;
create policy ads_library_ads_select on public.ads_library_ads for select to authenticated
  using ((select public.is_brand_member(brand_id)));
create policy ads_library_ads_insert on public.ads_library_ads for insert to authenticated
  with check ((select public.is_brand_member(brand_id)) and provider = 'manual');
create policy ads_library_ads_update on public.ads_library_ads for update to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
create policy ads_library_ads_delete on public.ads_library_ads for delete to authenticated
  using ((select public.is_brand_member(brand_id)) and provider = 'manual');
grant select, insert, delete on public.ads_library_ads to authenticated;
-- On an existing ad, people change only what the source doesn't give.
grant update (cta, landing_url) on public.ads_library_ads to authenticated;
grant select, insert, update, delete on public.ads_library_ads to service_role;

-- Counts per competitor. A large advertiser has thousands of ads, so the dashboard never loads them all.
create view public.ads_competitor_counts with (security_invoker = true) as
  select competitor_id,
         count(*)::int as ads,
         (count(*) filter (where active))::int as running,
         min(started_on) filter (where active) as oldest_running_start,
         (count(*) filter (where format = 'image'))::int as image,
         (count(*) filter (where format = 'video'))::int as video,
         (count(*) filter (where format = 'carousel'))::int as carousel,
         (count(*) filter (where format = 'text'))::int as text,
         (count(*) filter (where format is null))::int as unknown,
         bool_or(provider = 'sample') as has_sample
    from public.ads_library_ads
   group by competitor_id;
create view public.ads_competitor_countries with (security_invoker = true) as
  select a.competitor_id, c.country, count(*)::int as ads
    from public.ads_library_ads a cross join lateral jsonb_object_keys(a.reach_by_country) as c(country)
   group by a.competitor_id, c.country;
grant select on public.ads_competitor_counts, public.ads_competitor_countries to authenticated, service_role;

-- Every refresh, for "last updated" and for what went wrong.
create table public.ads_library_syncs (
  id bigint generated always as identity primary key,
  brand_id uuid not null,
  competitor_id uuid not null,
  -- partial: some ads were left out (see note).
  result text not null check (result in ('ok', 'partial', 'rate_limited', 'needs_reauth', 'error')),
  ads_found integer not null default 0,
  note text,
  retry_at timestamptz,
  finished_at timestamptz not null default now(),
  foreign key (competitor_id, brand_id) references public.ads_competitors (id, brand_id) on delete cascade
);
create index ads_library_syncs_idx on public.ads_library_syncs (competitor_id, finished_at desc);
alter table public.ads_library_syncs enable row level security;
create policy ads_library_syncs_select on public.ads_library_syncs for select to authenticated
  using ((select public.is_brand_member(brand_id)));
grant select on public.ads_library_syncs to authenticated;
grant select, insert, update, delete on public.ads_library_syncs to service_role;

-- Each competitor's latest refresh, and when one last succeeded.
create view public.ads_library_sync_latest with (security_invoker = true) as
  select distinct on (s.competitor_id) s.*,
         (select max(o.finished_at) from public.ads_library_syncs o
           where o.competitor_id = s.competitor_id and o.result in ('ok', 'partial')) as last_ok_at
    from public.ads_library_syncs s
   order by s.competitor_id, s.finished_at desc, s.id desc;
grant select on public.ads_library_sync_latest to authenticated, service_role;

-- What the ads have in common. Formats and the longest-running ads are counted from the rows above;
-- this holds what needs reading: angles and offers, each with the ads that show it.
create table public.ads_competitor_summaries (
  competitor_id uuid primary key,
  brand_id uuid not null,
  -- [{ "point": "...", "ad_ids": ["<ads_library_ads.id>", …] }]
  angles jsonb not null default '[]'::jsonb check (jsonb_typeof(angles) = 'array'),
  offers jsonb not null default '[]'::jsonb check (jsonb_typeof(offers) = 'array'),
  ads_read integer not null default 0,
  -- Fingerprint of the ads it was written from, so unchanged ads aren't read twice.
  input_hash text not null default '',
  last_error text,
  written_at timestamptz,
  foreign key (competitor_id, brand_id) references public.ads_competitors (id, brand_id) on delete cascade
);
alter table public.ads_competitor_summaries enable row level security;
create policy ads_competitor_summaries_select on public.ads_competitor_summaries for select to authenticated
  using ((select public.is_brand_member(brand_id)));
grant select on public.ads_competitor_summaries to authenticated;
grant select, insert, update, delete on public.ads_competitor_summaries to service_role;

-- ---------------------------------------------------------------------------
-- Jobs
-- ---------------------------------------------------------------------------
alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats',
  'ugc_draft_offers', 'ugc_mail_sync', 'refresh_tiktok_tokens',
  'blog_find_topics', 'blog_write_article', 'run_blog', 'make_reel', 'change_reel_music',
  'ads_find_competitors', 'ads_look_up_competitor', 'ads_sync_library', 'ads_sync_all', 'ads_summarize'));

-- Ads jobs name their brand, and only its members can start them. The worker looks everything up
-- within that brand.
drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and case
      when type in ('ads_find_competitors', 'ads_look_up_competitor', 'ads_sync_library', 'ads_summarize')
        then public.is_brand_member((payload ->> 'brand_id')::uuid)
      else type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts', 'sync_post_stats',
                    'ugc_draft_offers', 'ugc_mail_sync', 'blog_find_topics', 'blog_write_article', 'make_reel', 'change_reel_music')
    end);

-- Every day: read every confirmed competitor's ads again.
select cron.schedule(
  'sync-ads-library-daily',
  '37 4 * * *',
  $$ insert into public.jobs (owner_id, type, payload, dedupe_key, max_attempts)
     values (null, 'ads_sync_all', '{}'::jsonb, 'ads_sync_all', 3)
     on conflict do nothing $$
);
