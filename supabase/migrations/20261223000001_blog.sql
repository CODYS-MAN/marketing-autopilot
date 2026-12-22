-- Blog autopilot: the worker researches topics people search for, writes one article per scheduled
-- run, and a person approves it. Approved articles are served at https://<site_host>/blog, which the
-- website rewrites to the dashboard's public /sites/<site_host>/blog routes.
-- See packages/core/src/blog.ts.

-- ---------------------------------------------------------------------------
-- Settings: one row per brand
-- ---------------------------------------------------------------------------
create table public.blog_settings (
  brand_id uuid primary key references public.brands (id) on delete cascade,
  -- The website the blog belongs to, e.g. flashblock.app (no scheme, no path).
  site_host text not null check (site_host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' and site_host like '%.%'),
  author text not null default '',
  -- One line about the product, shown in the box under each article.
  tagline text not null default '',
  -- What to write about or avoid, in the user's words.
  directions text not null default '',
  -- Writes one article at run_time (HH:MM, in `timezone`) on run_days (0=Sun..6=Sat).
  active boolean not null default false,
  run_days int[] not null default '{2}',
  run_time text not null default '09:00' check (run_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone text not null default 'UTC',
  -- Kept by the worker:
  last_run_on date,
  last_error text,
  finding_topics boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One brand per website, so a public page always belongs to exactly one brand.
create unique index blog_settings_host_idx on public.blog_settings (site_host);
create trigger blog_settings_updated_at before update on public.blog_settings
  for each row execute function public.set_updated_at();

alter table public.blog_settings enable row level security;
create policy blog_settings_member on public.blog_settings for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select on public.blog_settings to authenticated;
grant insert (brand_id, site_host, author, tagline, directions, active, run_days, run_time, timezone, finding_topics) on public.blog_settings to authenticated;
grant update (brand_id, site_host, author, tagline, directions, active, run_days, run_time, timezone, finding_topics) on public.blog_settings to authenticated;
grant select, insert, update, delete on public.blog_settings to service_role;

-- ---------------------------------------------------------------------------
-- Articles, from topic idea to published page
-- ---------------------------------------------------------------------------
create table public.blog_articles (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands (id) on delete cascade,
  status text not null default 'idea' check (status in ('idea', 'writing', 'review', 'published', 'dismissed')),
  -- The topic
  title text not null check (length(trim(title)) between 1 and 200),
  -- What someone types into Google or asks an AI assistant.
  query text not null default '',
  intent text not null default 'how_to' check (intent in ('find_app', 'comparison', 'how_to', 'use_case', 'guide')),
  reason text not null default '',
  priority smallint not null default 3 check (priority between 1 and 5),
  -- Your own experience, numbers or examples; the writer builds the article around them.
  owner_notes text not null default '',
  -- What to change, for a rewrite.
  rewrite_note text,
  -- The article
  slug text check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 80),
  description text not null default '',
  body_md text not null default '',
  -- [{ "title": "...", "url": "https://..." }]
  sources jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
  -- Things for the reviewer to look at: [{ "level": "block" | "warn", "message": "..." }]
  checks jsonb not null default '[]'::jsonb check (jsonb_typeof(checks) = 'array'),
  -- Research kept between the worker's steps: { "notes": "...", "sources": [...] }
  research jsonb,
  last_error text,
  approved_by uuid references auth.users (id) on delete set null,
  published_at timestamptz,
  -- When the text of a published article last changed.
  revised_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index blog_articles_slug_idx on public.blog_articles (brand_id, slug) where slug is not null;
create index blog_articles_status_idx on public.blog_articles (brand_id, status, priority desc, created_at);
create trigger blog_articles_updated_at before update on public.blog_articles
  for each row execute function public.set_updated_at();

-- Only a signed-in person can publish. The worker can hand an article over for review, nothing more.
create or replace function public.blog_articles_guard() returns trigger
language plpgsql as $$
declare
  is_user boolean := coalesce(auth.role(), '') = 'authenticated' and auth.uid() is not null;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'idea' then
      raise exception 'articles start as an idea (got %)', new.status;
    end if;
    new.approved_by := null;
    new.published_at := null;
    new.revised_at := null;
    return new;
  end if;

  if new.status is distinct from old.status then
    if is_user then
      if not (case old.status
          when 'idea'      then new.status in ('writing', 'dismissed')
          when 'review'    then new.status in ('published', 'writing', 'dismissed')
          when 'published' then new.status in ('review')
          when 'dismissed' then new.status in ('idea', 'review')
          else false end) then
        raise exception 'an article can''t go from % to %', old.status, new.status;
      end if;
    elsif not (case old.status
          when 'idea'      then new.status in ('writing')
          when 'writing'   then new.status in ('review', 'idea')
          else false end) then
      raise exception 'only a person can move an article from % to %', old.status, new.status;
    end if;
  end if;

  if new.status in ('review', 'published')
     and (new.slug is null or trim(new.body_md) = '' or trim(new.description) = '') then
    raise exception 'an article needs a web address, a description and text';
  end if;

  if new.status = 'published' then
    if old.status <> 'published' then
      new.approved_by := auth.uid();
      new.published_at := coalesce(old.published_at, now());
      new.revised_at := now();
    elsif (new.title, new.description, new.body_md, new.sources) is distinct from (old.title, old.description, old.body_md, old.sources) then
      if not is_user then
        raise exception 'only a person can change a published article';
      end if;
      new.approved_by := auth.uid();
      new.revised_at := now();
    end if;
  end if;
  -- An address that has been public keeps working.
  if old.published_at is not null and new.slug is distinct from old.slug then
    raise exception 'the web address can''t change once the article has been published';
  end if;
  if old.published_at is not null and new.published_at is null then
    new.published_at := old.published_at;
  end if;
  return new;
end $$;
create trigger blog_articles_guard before insert or update on public.blog_articles
  for each row execute function public.blog_articles_guard();

alter table public.blog_articles enable row level security;
create policy blog_articles_member on public.blog_articles for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, insert, update, delete on public.blog_articles to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- What the public can read: published articles of a site, and nothing else
-- ---------------------------------------------------------------------------
create or replace function public.blog_public_articles(p_host text, p_slug text default null)
returns table (
  slug text, title text, description text, body_md text, sources jsonb,
  published_at timestamptz, revised_at timestamptz,
  author text, tagline text, brand_name text, app_store_url text
)
language sql stable security definer set search_path = '' as $$
  select a.slug, a.title, a.description,
         case when p_slug is null then '' else a.body_md end,
         case when p_slug is null then '[]'::jsonb else a.sources end,
         a.published_at, a.revised_at,
         coalesce(nullif(trim(s.author), ''), b.name), s.tagline, b.name, b.app_store_url
    from public.blog_settings s
    join public.brands b on b.id = s.brand_id
    join public.blog_articles a on a.brand_id = s.brand_id
   where s.site_host = lower(p_host)
     and a.status = 'published'
     and (p_slug is null or a.slug = p_slug)
   order by a.published_at desc
   limit 500
$$;
revoke all on function public.blog_public_articles(text, text) from public;
grant execute on function public.blog_public_articles(text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Jobs
-- ---------------------------------------------------------------------------
alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats',
  'ugc_draft_offers', 'ugc_mail_sync', 'refresh_tiktok_tokens',
  'blog_find_topics', 'blog_write_article', 'run_blog'));

drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts', 'sync_post_stats',
                 'ugc_draft_offers', 'ugc_mail_sync', 'blog_find_topics', 'blog_write_article'));

-- Every 15 minutes: start the week's article for blogs that are due.
select cron.schedule(
  'run-blog',
  '*/15 * * * *',
  $$ insert into public.jobs (owner_id, type, payload, dedupe_key, max_attempts)
     values (null, 'run_blog', '{}'::jsonb, 'run_blog', 2)
     on conflict do nothing $$
);
