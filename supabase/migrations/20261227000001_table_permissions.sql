-- Makes the permissions on the live database the ones the migrations before this one describe.
--
-- The live project's default privileges gave anon and authenticated everything (select, insert,
-- update, delete, truncate, …) on each table, view and sequence as it was created. Those migrations
-- only add grants, so their limits ("members edit the brief, not the connection state") had no effect
-- there. Row level security still kept every brand's rows apart; what a member could do was change
-- worker-only fields of their own brand by calling the API directly.
--
-- From here on nothing is open by default: a new table needs its own grants, as they already had.
-- service_role (the worker and the server) keeps what it has.

-- ---------------------------------------------------------------------------
-- New tables, views, sequences and functions start with nothing for these two roles.
-- (Postgres itself still lets everyone call a new function: keep revoking from public where it matters.)
-- ---------------------------------------------------------------------------
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Existing ones: take everything away (column grants included), then give back what is meant.
-- Function permissions were already set one by one and stay as they are.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- anon gets no table at all. Signed-out visitors read published articles through
-- blog_public_articles(), which runs with its owner's rights.

-- Members edit these freely, within their brands (row level security) and the guard triggers.
grant select, insert, update, delete on
  public.brands, public.brand_assets, public.glossary_terms, public.briefs, public.playbooks,
  public.audiences, public.pain_points, public.music_tracks,
  public.ugc_creators, public.blog_articles,
  public.ads_competitors, public.ads_competitor_identities
  to authenticated;

-- Accounts and posts are created by the server. Accounts are disconnected, never deleted
-- (20261202000001 dropped the policy; the grant goes too).
grant select, update on public.accounts to authenticated;
grant select, update, delete on public.variants to authenticated;

-- Added to, never changed.
grant select, insert on public.jobs, public.audit_log to authenticated;
grant usage, select on sequence public.jobs_id_seq, public.audit_log_id_seq to authenticated;

-- Team. Memberships are created by the brand trigger and accept_brand_invites() only.
grant select, delete on public.brand_members to authenticated;
grant select, insert, delete on public.brand_invites to authenticated;

-- Written by the worker, read by members.
grant select on
  public.post_stats, public.post_stats_latest, public.account_stats, public.account_stats_latest,
  public.ugc_messages,
  public.ads_library_syncs, public.ads_library_sync_latest, public.ads_competitor_summaries,
  public.ads_competitor_counts, public.ads_competitor_countries
  to authenticated;

-- Settings: members read the row and edit their own part of it. brand_id is listed because an upsert
-- writes every column it sends.
grant select on public.ugc_settings, public.blog_settings, public.ads_settings to authenticated;
grant insert (brand_id, brief, from_name, from_email, username, smtp_host, smtp_port, imap_host, imap_port, daily_limit, paused),
      update (brand_id, brief, from_name, from_email, username, smtp_host, smtp_port, imap_host, imap_port, daily_limit, paused)
  on public.ugc_settings to authenticated;
grant insert (brand_id, site_host, author, tagline, directions, active, run_days, run_time, timezone, finding_topics),
      update (brand_id, site_host, author, tagline, directions, active, run_days, run_time, timezone, finding_topics)
  on public.blog_settings to authenticated;
grant insert (brand_id, website, finding_competitors),
      update (brand_id, website, finding_competitors)
  on public.ads_settings to authenticated;

-- The state of a connection, not where its token is.
grant select (id, brand_id, kind, status, expires_at, last_error, rate_limited_until, created_at, updated_at), delete
  on public.ads_connections to authenticated;

-- Ads: added and deleted by hand; on an existing ad only what the source doesn't give.
grant select, insert, delete, update (cta, landing_url) on public.ads_library_ads to authenticated;

-- A revoke only undoes grants made by the same role, and says nothing when it leaves one behind.
do $$
declare
  v_left text;
begin
  select string_agg(distinct c.relname, ', ') into v_left
    from pg_class c cross join lateral aclexplode(c.relacl) a
   where c.relnamespace = 'public'::regnamespace
     and (a.grantee in (0, 'anon'::regrole)
       or a.grantee = 'authenticated'::regrole and a.privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'USAGE'));
  if v_left is not null then
    raise exception 'permissions left behind on: %', v_left;
  end if;
end $$;
