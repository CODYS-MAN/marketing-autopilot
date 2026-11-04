-- Marketing Autopilot — P1 core schema
-- Tables: brands, brand_assets, glossary_terms, accounts, briefs, variants, jobs, audit_log
-- Every table has RLS: owner-only by auth.uid(). The worker uses the service role (bypasses RLS).

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Brand kit
-- ---------------------------------------------------------------------------
create table public.brands (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  product_facts text not null default '',
  voice text not null default '',
  banned_claims text[] not null default '{}',
  cta text not null default '',
  app_store_url text,
  default_hashtags text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index brands_owner_idx on public.brands (owner_id);
create trigger brands_updated_at before update on public.brands
  for each row execute function public.set_updated_at();

create table public.brand_assets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  brand_id uuid not null references public.brands (id) on delete cascade,
  kind text not null check (kind in ('screenshot', 'screen_recording', 'logo', 'other')),
  storage_path text not null,
  label text not null default '',
  approved boolean not null default true,
  created_at timestamptz not null default now()
);
create index brand_assets_brand_idx on public.brand_assets (brand_id);

create table public.glossary_terms (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  brand_id uuid not null references public.brands (id) on delete cascade,
  -- null = applies to every locale; 'es' = language; 'es-MX' = exact locale
  locale text,
  term text not null check (length(trim(term)) > 0),
  -- null = never translate, keep `term` verbatim
  translation text,
  note text,
  created_at timestamptz not null default now()
);
create unique index glossary_terms_unique on public.glossary_terms (brand_id, coalesce(locale, ''), lower(term));

-- ---------------------------------------------------------------------------
-- Accounts (one IG/TikTok profile each)
-- ---------------------------------------------------------------------------
create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  brand_id uuid not null references public.brands (id) on delete cascade,
  platform text not null check (platform in ('instagram', 'tiktok')),
  handle text not null,
  remote_user_id text not null,
  account_type text,
  locale text not null default 'en-US',
  timezone text not null default 'UTC',
  -- [{ "time": "09:00", "days": [1,2,3,4,5] }]  days: 0=Sun..6=Sat, omitted = daily
  slots jsonb not null default '[{"time":"09:00"},{"time":"18:00"}]'::jsonb
    check (jsonb_typeof(slots) = 'array'),
  -- Supabase Vault secret holding the long-lived access token. Never exposed to the browser.
  token_secret_id uuid,
  token_expires_at timestamptz,
  token_refreshed_at timestamptz,
  status text not null default 'connected'
    check (status in ('connected', 'needs_reauth', 'error', 'disconnected')),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, platform, remote_user_id)
);
create index accounts_owner_idx on public.accounts (owner_id);
create trigger accounts_updated_at before update on public.accounts
  for each row execute function public.set_updated_at();

-- The dashboard may edit locale/timezone/slots/brand but not token fields.
create or replace function public.accounts_protect_token_fields() returns trigger
language plpgsql as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon') then
    if new.token_secret_id is distinct from old.token_secret_id
       or new.token_expires_at is distinct from old.token_expires_at
       or new.token_refreshed_at is distinct from old.token_refreshed_at
       or new.remote_user_id is distinct from old.remote_user_id then
      raise exception 'token fields are managed by the server';
    end if;
  end if;
  return new;
end $$;
create trigger accounts_protect_token_fields before update on public.accounts
  for each row execute function public.accounts_protect_token_fields();

-- ---------------------------------------------------------------------------
-- Briefs and variants
-- ---------------------------------------------------------------------------
create table public.briefs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  brand_id uuid not null references public.brands (id) on delete cascade,
  mode text not null default 'upload' check (mode in ('upload')),
  title text not null default '',
  notes text not null default '',
  -- [{ "path": "<uid>/<brief>/a.jpg", "mime": "image/jpeg", "kind": "image" }]
  media jsonb not null default '[]'::jsonb check (jsonb_typeof(media) = 'array'),
  media_kind text not null check (media_kind in ('image', 'carousel', 'video')),
  target_account_ids uuid[] not null default '{}',
  -- English master copy { caption, hashtags[], notes }
  master jsonb,
  status text not null default 'generating' check (status in ('generating', 'ready', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index briefs_owner_idx on public.briefs (owner_id, created_at desc);
create trigger briefs_updated_at before update on public.briefs
  for each row execute function public.set_updated_at();

create type public.variant_status as enum (
  'draft', 'pending_review', 'approved', 'scheduled', 'publishing', 'published', 'failed', 'rejected'
);

create table public.variants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  brief_id uuid not null references public.briefs (id) on delete cascade,
  account_id uuid not null references public.accounts (id) on delete cascade,
  locale text not null,
  platform text not null check (platform in ('instagram', 'tiktok')),
  kind text not null check (kind in ('image', 'carousel', 'reel')),
  caption text not null default '',
  hashtags text[] not null default '{}',
  media jsonb not null default '[]'::jsonb check (jsonb_typeof(media) = 'array'),
  cover_path text,
  status public.variant_status not null default 'draft',
  scheduled_at timestamptz,
  -- Publisher progress: container id is kept so a retry resumes polling instead of re-uploading.
  remote_container_id text,
  remote_id text,
  permalink text,
  error text,
  warnings text[] not null default '{}',
  regen_note text,
  publish_attempts int not null default 0,
  published_at timestamptz,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brief_id, account_id)
);
create index variants_owner_status_idx on public.variants (owner_id, status);
create index variants_account_sched_idx on public.variants (account_id, scheduled_at);
create index variants_brief_idx on public.variants (brief_id);
create trigger variants_updated_at before update on public.variants
  for each row execute function public.set_updated_at();

-- Status machine. Keep in sync with packages/core/src/status.ts.
create or replace function public.variant_transition_allowed(p_from public.variant_status, p_to public.variant_status)
returns boolean language sql immutable as $$
  select case p_from
    when 'draft'          then p_to in ('pending_review', 'failed')
    when 'pending_review' then p_to in ('approved', 'rejected', 'draft', 'pending_review')
    when 'approved'       then p_to in ('scheduled', 'pending_review')
    when 'scheduled'      then p_to in ('publishing', 'pending_review', 'approved')
    when 'publishing'     then p_to in ('published', 'failed', 'scheduled')
    when 'published'      then false
    when 'failed'         then p_to in ('scheduled', 'pending_review', 'draft')
    when 'rejected'       then p_to in ('draft', 'pending_review')
  end
$$;

create or replace function public.variants_status_guard() returns trigger
language plpgsql as $$
declare
  is_user boolean := coalesce(auth.role(), '') in ('authenticated', 'anon');
begin
  if tg_op = 'INSERT' then
    if new.status not in ('draft', 'pending_review') then
      raise exception 'variants must be created as draft or pending_review (got %)', new.status;
    end if;
    return new;
  end if;

  if new.status is distinct from old.status then
    if not public.variant_transition_allowed(old.status, new.status) then
      raise exception 'illegal variant status transition % -> %', old.status, new.status;
    end if;
    if new.status = 'approved' then
      new.approved_at = now();
    end if;
    if new.status = 'scheduled' and new.scheduled_at is null then
      raise exception 'a scheduled variant needs scheduled_at';
    end if;
  end if;

  if is_user then
    -- Only the worker moves variants into/out of publishing and records results.
    if new.status is distinct from old.status
       and (new.status in ('publishing', 'published') or old.status = 'publishing') then
      raise exception 'status % is managed by the publisher', new.status;
    end if;
    if new.remote_id is distinct from old.remote_id
       or new.remote_container_id is distinct from old.remote_container_id
       or new.permalink is distinct from old.permalink
       or new.published_at is distinct from old.published_at
       or new.publish_attempts is distinct from old.publish_attempts then
      raise exception 'publish result fields are managed by the publisher';
    end if;
    if old.status in ('publishing', 'published')
       and (new.caption is distinct from old.caption
            or new.hashtags is distinct from old.hashtags
            or new.media is distinct from old.media
            or new.scheduled_at is distinct from old.scheduled_at) then
      raise exception 'variant is % and can no longer be edited', old.status;
    end if;
  end if;
  return new;
end $$;
create trigger variants_status_guard before insert or update on public.variants
  for each row execute function public.variants_status_guard();

-- ---------------------------------------------------------------------------
-- Jobs (simple queue table, claimed with FOR UPDATE SKIP LOCKED)
-- ---------------------------------------------------------------------------
create table public.jobs (
  id bigint generated always as identity primary key,
  owner_id uuid references auth.users (id) on delete cascade default auth.uid(),
  type text not null check (type in ('generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens')),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  run_at timestamptz not null default now(),
  attempts int not null default 0,
  max_attempts int not null default 5,
  locked_at timestamptz,
  locked_by text,
  last_error text,
  dedupe_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index jobs_ready_idx on public.jobs (run_at) where status = 'queued';
create index jobs_running_idx on public.jobs (locked_at) where status = 'running';
-- At most one live job per dedupe key (e.g. one publish job per variant).
create unique index jobs_dedupe_live_idx on public.jobs (dedupe_key)
  where dedupe_key is not null and status in ('queued', 'running');
create trigger jobs_updated_at before update on public.jobs
  for each row execute function public.set_updated_at();

-- Claim the next runnable job. Running jobs whose lock is older than
-- p_stale_after are considered abandoned (worker crashed) and re-claimed.
create or replace function public.claim_job(
  p_worker text,
  p_types text[] default null,
  p_stale_after interval default interval '15 minutes'
) returns setof public.jobs
language plpgsql security definer set search_path = '' as $$
begin
  return query
  update public.jobs j
     set status = 'running', locked_at = now(), locked_by = p_worker, attempts = j.attempts + 1
   where j.id = (
     select c.id from public.jobs c
      where ((c.status = 'queued' and c.run_at <= now())
          or (c.status = 'running' and c.locked_at < now() - p_stale_after))
        and (p_types is null or c.type = any (p_types))
      order by c.run_at, c.id
      for update skip locked
      limit 1
   )
  returning j.*;
end $$;
revoke all on function public.claim_job(text, text[], interval) from public, anon, authenticated;
grant execute on function public.claim_job(text, text[], interval) to service_role;

-- Publishing is driven by variant state: entering `scheduled` creates (or moves)
-- the publish job; leaving it before publishing cancels the job. Users never
-- enqueue publish jobs directly.
create or replace function public.variants_sync_publish_job() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'scheduled'
     and (old.status is distinct from 'scheduled' or new.scheduled_at is distinct from old.scheduled_at) then
    insert into public.jobs (owner_id, type, payload, run_at, dedupe_key, max_attempts)
    values (new.owner_id, 'publish_variant', jsonb_build_object('variant_id', new.id),
            greatest(new.scheduled_at, now()), 'publish:' || new.id, 8)
    on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'running')
    do update set run_at = excluded.run_at
      where public.jobs.status = 'queued' and old.status is distinct from 'publishing';
  elsif old.status = 'scheduled' and new.status in ('approved', 'pending_review') then
    delete from public.jobs where dedupe_key = 'publish:' || new.id and status = 'queued';
  end if;
  return new;
end $$;
create trigger variants_sync_publish_job after update on public.variants
  for each row execute function public.variants_sync_publish_job();

-- ---------------------------------------------------------------------------
-- Audit log
-- ---------------------------------------------------------------------------
create table public.audit_log (
  id bigint generated always as identity primary key,
  owner_id uuid references auth.users (id) on delete cascade default auth.uid(),
  actor text not null default 'user' check (actor in ('user', 'worker', 'system')),
  action text not null,
  entity text not null,
  entity_id text,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_owner_idx on public.audit_log (owner_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Row level security: owner-only everywhere
-- ---------------------------------------------------------------------------
alter table public.brands enable row level security;
alter table public.brand_assets enable row level security;
alter table public.glossary_terms enable row level security;
alter table public.accounts enable row level security;
alter table public.briefs enable row level security;
alter table public.variants enable row level security;
alter table public.jobs enable row level security;
alter table public.audit_log enable row level security;

create policy brands_owner on public.brands for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

create policy brand_assets_owner on public.brand_assets for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.brands b where b.id = brand_id and b.owner_id = (select auth.uid())));

create policy glossary_owner on public.glossary_terms for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.brands b where b.id = brand_id and b.owner_id = (select auth.uid())));

-- Accounts are created by the OAuth callback (service role); users can view, edit settings, delete.
create policy accounts_select on public.accounts for select to authenticated
  using (owner_id = (select auth.uid()));
create policy accounts_update on public.accounts for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.brands b where b.id = brand_id and b.owner_id = (select auth.uid())));
create policy accounts_delete on public.accounts for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy briefs_owner on public.briefs for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.brands b where b.id = brand_id and b.owner_id = (select auth.uid())));

-- Variants are created by the worker; users review/edit/approve them.
create policy variants_select on public.variants for select to authenticated
  using (owner_id = (select auth.uid()));
create policy variants_update on public.variants for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy variants_delete on public.variants for delete to authenticated
  using (owner_id = (select auth.uid()) and status not in ('publishing', 'published'));

-- Users may read their jobs and enqueue generation work only.
create policy jobs_select on public.jobs for select to authenticated
  using (owner_id = (select auth.uid()));
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid()) and type in ('generate_captions', 'regenerate_variant'));

create policy audit_select on public.audit_log for select to authenticated
  using (owner_id = (select auth.uid()));
create policy audit_insert on public.audit_log for insert to authenticated
  with check (owner_id = (select auth.uid()) and actor = 'user');
