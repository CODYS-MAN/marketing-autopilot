-- Smoke test for the schema. Run against a local DB after `supabase db reset`:
--   docker exec -i supabase_db_marketing-autopilot psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/smoke.sql
-- Runs in one transaction and rolls back. Prints PASS lines; any failure raises and stops.
begin;

-- The live project gave anon and authenticated everything on each new table, view, sequence and
-- function. A local database doesn't, which would hide a limit that only exists here. So: open
-- everything up the way live was, then run the permission statements again of the migration that
-- closes it and of every later one (the Supabase CLI keeps the statements it applied).
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
do $$
declare
  q text;
  n int := 0;
begin
  if not has_table_privilege('anon', 'public.accounts', 'TRUNCATE') or not has_column_privilege('authenticated', 'public.ugc_settings', 'mailbox_status', 'UPDATE') then
    raise exception 'FAIL the broad live permissions were not simulated';
  end if;
  for q in
    select regexp_replace(s, '^(\s*--[^\n]*\n|\s+)+', '')
      from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality as u(s, i)
     where m.version >= '20261227000001'
     order by m.version, u.i
  loop
    if q ~* '^(grant|revoke|alter\s+default\s+privileges)\s' then
      execute q;
      n := n + 1;
    end if;
  end loop;
  if n = 0 then
    raise exception 'FAIL 20261227000001_table_permissions.sql is not applied to this database';
  end if;
  raise notice 'PASS broad live permissions simulated, then % permission statements replayed', n;
end $$;

create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated, service_role;

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'a@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'b@test.local', 'authenticated', 'authenticated');

create or replace function pg_temp.as_user(uid text) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
end $$;
create or replace function pg_temp.as_service() returns void language plpgsql as $$
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end $$;
create or replace function pg_temp.expect_error(sql text, label text) returns void language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    raise notice 'PASS % (rejected: %)', label, sqlerrm;
    return;
  end;
  raise exception 'FAIL % — statement succeeded but should have been rejected', label;
end $$;
create or replace function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok then raise notice 'PASS %', label; else raise exception 'FAIL %', label; end if;
end $$;

-- User A creates a brand (RLS insert with owner default).
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into brands (name, banned_claims) values ('Flashblock', '{guaranteed}');
insert into ids select 'brand', id from brands where name = 'Flashblock';
select pg_temp.check((select owner_id from brands limit 1) = '00000000-0000-0000-0000-00000000000a', 'brand owner defaults to auth.uid()');
insert into glossary_terms (brand_id, term) select v, 'Flashblock' from ids where k = 'brand';
select pg_temp.expect_error($$insert into accounts (brand_id, platform, handle, remote_user_id) select v, 'instagram', 'x', '1' from ids where k='brand'$$,
  'users cannot create accounts directly');

-- Service role (OAuth callback / worker) creates account, token, brief, variant.
select pg_temp.as_service();
insert into accounts (owner_id, brand_id, platform, handle, remote_user_id, locale, timezone)
  select '00000000-0000-0000-0000-00000000000a', v, 'instagram', 'flashblock.es', '1784', 'es-ES', 'Europe/Madrid' from ids where k = 'brand';
insert into ids select 'account', id from accounts where handle = 'flashblock.es';
select store_account_token((select v from ids where k='account'), 'IGQ-secret-token', now() + interval '60 days');
select pg_temp.check(get_account_token((select v from ids where k='account')) = 'IGQ-secret-token', 'token round-trips through Vault');
select pg_temp.check((select token_secret_id is not null and status = 'connected' from accounts limit 1), 'account points at vault secret');
select store_account_token((select v from ids where k='account'), 'IGQ-rotated', now() + interval '60 days');
select pg_temp.check(get_account_token((select v from ids where k='account')) = 'IGQ-rotated', 'token update reuses the secret');
select pg_temp.check((select count(*) from vault.secrets where name = 'account_token_' || (select v from ids where k='account')) = 1, 'one vault secret per account');

insert into briefs (owner_id, brand_id, media_kind, target_account_ids, media)
  select '00000000-0000-0000-0000-00000000000a', b.v, 'image', array[a.v], '[{"path":"a/b/1.jpg","mime":"image/jpeg","kind":"image"}]'
  from ids b, ids a where b.k = 'brand' and a.k = 'account';
insert into ids select 'brief', id from briefs limit 1;
select pg_temp.expect_error($$insert into variants (owner_id, brief_id, account_id, locale, platform, kind, status)
  select '00000000-0000-0000-0000-00000000000a', b.v, a.v, 'es-ES', 'instagram', 'image', 'scheduled' from ids b, ids a where b.k='brief' and a.k='account'$$,
  'variants cannot be inserted already scheduled');
insert into variants (owner_id, brief_id, account_id, locale, platform, kind, caption, status, scheduled_at)
  select '00000000-0000-0000-0000-00000000000a', b.v, a.v, 'es-ES', 'instagram', 'image', 'Hola', 'pending_review', now() + interval '2 hours'
  from ids b, ids a where b.k = 'brief' and a.k = 'account';
insert into ids select 'variant', id from variants limit 1;
select pg_temp.expect_error($$update variants set status = 'published'$$, 'illegal transition pending_review → published (even for service role)');

-- Token access is service-role only.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect_error($$select get_account_token((select v from ids where k='account'))$$, 'authenticated cannot read tokens');
select pg_temp.expect_error($$select store_account_token((select v from ids where k='account'), 'x', now())$$, 'authenticated cannot write tokens');
select pg_temp.expect_error($$select * from claim_job('evil')$$, 'authenticated cannot claim jobs');
select pg_temp.expect_error($$update accounts set token_secret_id = gen_random_uuid()$$, 'users cannot change token fields');
select pg_temp.expect_error($$select count(*) from vault.decrypted_secrets$$, 'authenticated cannot read the vault');
update accounts set locale = 'es-MX', slots = '[{"time":"10:00"}]';
select pg_temp.check((select locale from accounts limit 1) = 'es-MX', 'users can edit account settings');

-- User B sees nothing of A.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.check((select count(*) from brands) + (select count(*) from accounts) + (select count(*) from briefs) + (select count(*) from variants) = 0,
  'RLS hides other owners'' rows');
update variants set status = 'approved';
select pg_temp.as_service();
select pg_temp.check((select status from variants limit 1) = 'pending_review', 'other owner cannot approve');

-- A approves → scheduled → publish job appears.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect_error($$update variants set status = 'scheduled'$$, 'cannot skip approved');
select pg_temp.expect_error($$insert into jobs (type, payload) values ('publish_variant', '{}')$$, 'users cannot enqueue publish jobs');
insert into jobs (type, payload) select 'regenerate_variant', jsonb_build_object('variant_id', v) from ids where k = 'variant';
update variants set status = 'approved';
select pg_temp.check((select approved_at is not null from variants limit 1), 'approved_at stamped');
update variants set status = 'scheduled';
select pg_temp.check((select count(*) from jobs where type = 'publish_variant' and status = 'queued') = 1, 'publish job created on schedule');
select pg_temp.check((select abs(extract(epoch from (j.run_at - v.scheduled_at))) < 1 from jobs j, variants v where j.type = 'publish_variant'),
  'publish job runs at scheduled_at');
update variants set scheduled_at = scheduled_at + interval '1 day';
select pg_temp.check((select count(*) from jobs where type = 'publish_variant') = 1
  and (select abs(extract(epoch from (j.run_at - v.scheduled_at))) < 1 from jobs j, variants v where j.type = 'publish_variant'),
  'rescheduling moves the same job');
select pg_temp.expect_error($$update variants set status = 'publishing'$$, 'users cannot start publishing');
select pg_temp.expect_error($$update variants set remote_id = '123'$$, 'users cannot write publish results');
update variants set status = 'pending_review';
select pg_temp.check((select count(*) from jobs where type = 'publish_variant') = 0, 'unscheduling deletes the queued publish job');
update variants set status = 'approved';
update variants set status = 'scheduled', scheduled_at = now() - interval '1 minute';

-- Worker claims and publishes.
select pg_temp.as_service();
select pg_temp.check((select type from claim_job('w1', array['publish_variant'])) = 'publish_variant', 'claim_job returns the due publish job');
select pg_temp.check((select status = 'running' and attempts = 1 and locked_by = 'w1' from jobs where type = 'publish_variant'), 'claimed job is locked');
select pg_temp.check((select count(*) from claim_job('w2', array['publish_variant'])) = 0, 'a locked job is not claimed twice');
update variants set status = 'publishing';
update variants set status = 'scheduled'; -- transient error → retry
select pg_temp.check((select count(*) from jobs where type = 'publish_variant') = 1, 'retry does not duplicate the running job');
update variants set status = 'publishing';
update variants set status = 'published', remote_id = '1789', permalink = 'https://instagram.com/p/x';

select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect_error($$update variants set caption = 'changed'$$, 'published variants are immutable');
select pg_temp.expect_error($$update variants set status = 'draft'$$, 'published is terminal');

-- Stale lock reclaim.
select pg_temp.as_service();
update jobs set locked_at = now() - interval '1 hour' where type = 'regenerate_variant';
update jobs set status = 'running' where type = 'regenerate_variant';
select pg_temp.check((select type from claim_job('w3', null, interval '15 minutes')) = 'regenerate_variant', 'stale running job is reclaimed');

-- Shared workspace: A invites B by email; B joins on sign-in, sees and edits A's brand.
create or replace function pg_temp.as_user_email(uid text, email text) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated', 'email', email)::text, true);
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select role from brand_members where user_id = '00000000-0000-0000-0000-00000000000a') = 'owner', 'brand creator is its owner');
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check(accept_brand_invites() = 0 and (select count(*) from brands) = 0, 'uninvited user joins nothing');
select pg_temp.expect_error($$insert into brand_invites (brand_id, email, invited_by) select v, 'c@test.local', '00000000-0000-0000-0000-00000000000b' from ids where k = 'brand'$$, 'non-members cannot invite');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into brand_invites (brand_id, email, invited_by) select v, 'b@test.local', '00000000-0000-0000-0000-00000000000a' from ids where k = 'brand';
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'B@Test.local');
select pg_temp.check(accept_brand_invites() = 1, 'invited user joins on sign-in (email case-insensitive)');
select pg_temp.check((select count(*) from brands) = 1 and (select count(*) from briefs) > 0 and (select count(*) from variants) > 0 and (select count(*) from accounts) > 0,
  'member sees the brand''s briefs, variants and accounts');
update brands set voice = 'edited by B';
select pg_temp.check((select voice from brands) = 'edited by B', 'member can edit the brand kit');
select pg_temp.check(shares_brand_with('00000000-0000-0000-0000-00000000000a') and not shares_brand_with('not-a-uuid'), 'member can use teammates'' storage folders');
select pg_temp.expect_error($$insert into brand_invites (brand_id, email, invited_by) select v, 'c@test.local', '00000000-0000-0000-0000-00000000000b' from ids where k = 'brand'$$, 'editors cannot invite');
delete from brand_members where user_id = '00000000-0000-0000-0000-00000000000a';
select pg_temp.check((select count(*) from brand_members where user_id = '00000000-0000-0000-0000-00000000000a') = 1, 'editors cannot remove the owner');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
delete from brand_members where user_id = '00000000-0000-0000-0000-00000000000b';
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check((select count(*) from brands) = 0 and not shares_brand_with('00000000-0000-0000-0000-00000000000a'), 'removed member loses access');
select pg_temp.check(accept_brand_invites() = 0, 'an accepted invite cannot be reused after removal');

-- Audiences and pain points belong to the workspace.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into audiences (brand_id, name, description) select v, 'Students', 'Preparing for exams' from ids where k = 'brand';
insert into ids select 'audience', id from audiences;
insert into pain_points (brand_id, audience_id, description)
  select (select v from ids where k = 'brand'), (select v from ids where k = 'audience'), 'Scrolls instead of studying';
select pg_temp.check((select count(*) from pain_points where active) = 1, 'member adds an audience and an active pain point');
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check((select count(*) from audiences) + (select count(*) from pain_points) = 0, 'non-members see no audiences or pain points');
select pg_temp.expect_error($$insert into audiences (brand_id, name) select v, 'x' from ids where k = 'brand'$$, 'non-members cannot add audiences');
insert into brands (name) values ('Other brand');
insert into ids select 'brand_b', id from brands where name = 'Other brand';
select pg_temp.expect_error($$insert into pain_points (brand_id, audience_id, description)
  select (select v from ids where k = 'brand_b'), (select v from ids where k = 'audience'), 'x'$$, 'a pain point cannot hang off another workspace''s audience');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect_error($$insert into playbooks (brand_id, name, topic_source) select v, 'x', 'nonsense' from ids where k = 'brand'$$, 'unknown topic source rejected');
-- A playbook can be narrowed to one audience or pain point of its own workspace.
insert into playbooks (brand_id, name, topic_source, topic_scope, audience_id, pain_point_id)
  select (select v from ids where k = 'brand'), 'Narrowed', 'audiences', 'pain_point', p.audience_id, p.id from pain_points p;
select pg_temp.check((select count(*) from playbooks where name = 'Narrowed' and pain_point_id is not null) = 1, 'a playbook can cover one pain point');
select pg_temp.expect_error($$update playbooks set topic_scope = 'nonsense' where name = 'Narrowed'$$, 'unknown topic scope rejected');
-- The look: members choose where it comes from, the worker records what a template was made from.
update playbooks set look_source = 'brand_kit', design_prompt = 'Huge headlines' where name = 'Narrowed';
select pg_temp.check((select look_source from playbooks where name = 'Narrowed') = 'brand_kit', 'a playbook can take its look from the brand kit');
select pg_temp.expect_error($$update playbooks set look_source = 'nonsense' where name = 'Narrowed'$$, 'unknown look source rejected');
select pg_temp.expect_error($$update playbooks set template_look = 'brand_kit' where name = 'Narrowed'$$, 'members cannot set what a template was made from');
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.expect_error($$insert into playbooks (brand_id, name, topic_scope, audience_id)
  select (select v from ids where k = 'brand_b'), 'x', 'audience', (select v from ids where k = 'audience')$$, 'a playbook cannot cover another workspace''s audience');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
delete from audiences;
select pg_temp.check((select count(*) from pain_points) = 0, 'deleting an audience deletes its pain points');
select pg_temp.check((select topic_scope = 'pain_point' and audience_id is null and pain_point_id is null and brand_id is not null
  from playbooks where name = 'Narrowed'), 'a playbook whose pain point was deleted keeps its scope, so it covers nothing');
delete from playbooks where name = 'Narrowed';

-- Disconnecting keeps the account and its posts; members cannot delete accounts.
select pg_temp.as_service();
insert into briefs (owner_id, brand_id, media_kind, target_account_ids, media)
  select '00000000-0000-0000-0000-00000000000a', b.v, 'image', array[a.v], '[{"path":"a/b/2.jpg","mime":"image/jpeg","kind":"image"}]'
  from ids b, ids a where b.k = 'brand' and a.k = 'account';
insert into ids select 'brief2', id from briefs where media->0->>'path' = 'a/b/2.jpg';
insert into variants (owner_id, brief_id, account_id, locale, platform, kind, caption, status, scheduled_at)
  select '00000000-0000-0000-0000-00000000000a', b.v, a.v, 'es-ES', 'instagram', 'image', 'Mañana', 'pending_review', now() + interval '1 day'
  from ids b, ids a where b.k = 'brief2' and a.k = 'account';
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
update variants set status = 'approved' where brief_id = (select v from ids where k = 'brief2');
update variants set status = 'scheduled' where brief_id = (select v from ids where k = 'brief2');
select pg_temp.expect_error($$delete from accounts$$, 'members cannot delete accounts');
select pg_temp.check((select count(*) from accounts) = 1, 'the account is still there');
select pg_temp.expect_error($$select disconnect_account((select v from ids where k = 'account'))$$, 'members cannot call disconnect_account');
select pg_temp.as_service();
select disconnect_account((select v from ids where k = 'account'));
select pg_temp.check((select status = 'disconnected' and token_secret_id is null from accounts where id = (select v from ids where k = 'account')),
  'disconnect marks the account and forgets its token');
select pg_temp.check((select count(*) from vault.secrets where name = 'account_token_' || (select v from ids where k = 'account')) = 0,
  'disconnect deletes the vault secret');
select pg_temp.check((select count(*) from variants where account_id = (select v from ids where k = 'account')) = 2
  and (select status from variants where brief_id = (select v from ids where k = 'brief') ) = 'published',
  'disconnect keeps the account''s posts');
select pg_temp.check((select status from variants where brief_id = (select v from ids where k = 'brief2')) = 'pending_review'
  and not exists (select 1 from jobs where dedupe_key = 'publish:' || (select id from variants where brief_id = (select v from ids where k = 'brief2')) and status = 'queued'),
  'disconnect sends scheduled posts back to review and cancels their publish job');
select store_account_token((select v from ids where k = 'account'), 'IGQ-again', null);
select pg_temp.check((select status from accounts where id = (select v from ids where k = 'account')) = 'connected', 'connecting again reuses the account');

-- Post stats: the worker writes them, members of the workspace read them.
select pg_temp.as_service();
insert into post_stats (brand_id, variant_id, views, likes, fetched_at)
  select b.v, v.v, 10, 1, now() - interval '6 hours' from ids b, ids v where b.k = 'brand' and v.k = 'variant';
insert into post_stats (brand_id, variant_id, views, likes, avg_watch_ms, skip_rate, total_views)
  select b.v, v.v, 25, 3, 6709, 58.3, 1118 from ids b, ids v where b.k = 'brand' and v.k = 'variant';
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select count(*) from post_stats) = 2 and (select views from post_stats_latest) = 25, 'member sees the stats and the latest reading');
select pg_temp.check((select avg_watch_ms = 6709 and skip_rate = 58.3 from post_stats_latest), 'the latest reading has reel watch time and skip rate');
select pg_temp.check((select total_views from post_stats_latest) = 1118, 'the latest reading has the totals with ads');
select pg_temp.expect_error($$insert into post_stats (brand_id, variant_id, views) select b.v, v.v, 1 from ids b, ids v where b.k = 'brand' and v.k = 'variant'$$,
  'members cannot write stats');
insert into jobs (owner_id, type, payload, dedupe_key) values ('00000000-0000-0000-0000-00000000000a', 'sync_post_stats', '{}', 'sync_post_stats');
select pg_temp.check((select count(*) from jobs where type = 'sync_post_stats') = 1, 'members can ask for a stats refresh');
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check((select count(*) from post_stats) + (select count(*) from post_stats_latest) = 0, 'non-members see no stats');

-- Audience stats: same rules as post stats.
select pg_temp.as_service();
insert into account_stats (brand_id, account_id, followers, fetched_at)
  select b.v, a.v, 1, now() - interval '6 hours' from ids b, ids a where b.k = 'brand' and a.k = 'account';
insert into account_stats (brand_id, account_id, followers, views)
  select b.v, a.v, 2, '[{"days":7,"total":3,"rows":[]}]' from ids b, ids a where b.k = 'brand' and a.k = 'account';
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select count(*) from account_stats) = 2 and (select followers from account_stats_latest) = 2, 'member sees the audience stats and the latest reading');
select pg_temp.expect_error($$insert into account_stats (brand_id, account_id) select b.v, a.v from ids b, ids a where b.k = 'brand' and a.k = 'account'$$,
  'members cannot write audience stats');
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check((select count(*) from account_stats) + (select count(*) from account_stats_latest) = 0, 'non-members see no audience stats');

-- Reels keep the frames Claude looks at and their cover.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select frames = '[]'::jsonb and cover_path is null from briefs where id = (select v from ids where k = 'brief')), 'briefs start without frames or cover');
select pg_temp.expect_error($$update briefs set frames = '{}'::jsonb where id = (select v from ids where k = 'brief')$$, 'frames must be a list');

-- Music for Reels: shared within the brand, invisible outside it, files only from the brand's own folder.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into music_tracks (brand_id, title, mood, storage_path, seconds, license)
  select v, 'Rain', 'calm', v || '/rain.mp3', 60, 'Test license' from ids where k = 'brand';
select pg_temp.check((select count(*) from music_tracks) = 1, 'a member can add music');
select pg_temp.expect_error($$insert into music_tracks (brand_id, title, mood, storage_path, seconds, license)
  select v, 'Rain', 'calm', '00000000-0000-0000-0000-000000000000/rain.mp3', 60, 'x' from ids where k = 'brand'$$, 'music from another brand''s folder is refused');
insert into jobs (type, payload) values ('change_reel_music', '{}');
update briefs set reel_score = '{"title": "Test"}' where id = (select v from ids where k = 'brief');
select pg_temp.expect_error($$update briefs set reel_score = '[]' where id = (select v from ids where k = 'brief')$$, 'a score must be an object');
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check((select count(*) from music_tracks) = 0, 'non-members see no music');
select pg_temp.expect_error($$insert into music_tracks (brand_id, title, mood, storage_path, seconds, license)
  select v, 'Rain', 'calm', v || '/rain.mp3', 60, 'x' from ids where k = 'brand'$$, 'non-members cannot add music');

-- Ads: competitors are shared within the brand, library data is the worker's, tokens stay in Vault.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into ads_settings (brand_id, website) select v, 'flashblock.app' from ids where k = 'brand';
select pg_temp.expect_error($$update ads_settings set website = 'https://flashblock.app/x'$$, 'a website is stored as a domain');
insert into ads_competitors (brand_id, name) select v, 'Opal' from ids where k = 'brand';
insert into ids select 'competitor', id from ads_competitors where name = 'Opal';
select pg_temp.expect_error($$insert into ads_competitors (brand_id, name) select v, ' opal' from ids where k = 'brand'$$, 'the same competitor twice is refused');
insert into ads_competitor_identities (brand_id, competitor_id, kind, external_id, status)
  select b.v, c.v, 'facebook_page', '11111', 'confirmed' from ids b, ids c where b.k = 'brand' and c.k = 'competitor';
select pg_temp.expect_error($$insert into ads_competitor_identities (brand_id, competitor_id, kind, external_id)
  select b.v, c.v, 'facebook_page', 'not-a-page-id' from ids b, ids c where b.k = 'brand' and c.k = 'competitor'$$, 'a Page ID is a number');
insert into ads_library_ads (brand_id, competitor_id, provider, platform, external_id)
  select b.v, c.v, 'manual', 'tiktok', 'mine' from ids b, ids c where b.k = 'brand' and c.k = 'competitor';
select pg_temp.expect_error($$insert into ads_library_ads (brand_id, competitor_id, provider, platform)
  select b.v, c.v, 'meta_ad_library', 'meta' from ids b, ids c where b.k = 'brand' and c.k = 'competitor'$$, 'members cannot write library ads');
select pg_temp.expect_error($$update ads_library_ads set reach_eu = 5$$, 'members cannot change what the library says');
select pg_temp.expect_error($$update ads_library_ads set landing_url = 'javascript:alert(1)'$$, 'a landing page must be a web address');
select pg_temp.expect_error($$insert into ads_library_syncs (brand_id, competitor_id, result)
  select b.v, c.v, 'ok' from ids b, ids c where b.k = 'brand' and c.k = 'competitor'$$, 'members cannot write refreshes');
select pg_temp.expect_error($$insert into ads_connections (brand_id, kind) select v, 'meta_ad_library' from ids where k = 'brand'$$, 'members cannot write connections');
select pg_temp.expect_error($$select store_ads_token((select v from ids where k = 'brand'), 'meta_ad_library', 'x', now(), null)$$, 'authenticated cannot write ads tokens');
insert into jobs (type, payload) select 'ads_find_competitors', jsonb_build_object('brand_id', v) from ids where k = 'brand';
select pg_temp.expect_error($$insert into jobs (type, payload) values ('ads_find_competitors', '{}')$$, 'an ads job must name a brand');
select pg_temp.expect_error($$insert into jobs (type, payload) select 'ads_sync_all', jsonb_build_object('brand_id', v) from ids where k = 'brand'$$, 'members cannot start the daily refresh');
insert into jobs (type, payload, dedupe_key) values ('make_reel', '{}', 'policy-check');

select pg_temp.as_service();
insert into ids select 'ads_connection', store_ads_token(v, 'meta_ad_library', 'EAA-one', now() + interval '60 days', '00000000-0000-0000-0000-00000000000a') from ids where k = 'brand';
select store_ads_token(v, 'meta_ad_library', 'EAA-two', now() + interval '60 days', '00000000-0000-0000-0000-00000000000a') from ids where k = 'brand';
select pg_temp.check(get_ads_token((select v from ids where k = 'ads_connection')) = 'EAA-two', 'connecting again replaces the ads token');
select pg_temp.check((select count(*) from ads_connections) = 1, 'one Ad Library connection per brand');
insert into ads_library_ads (brand_id, competitor_id, provider, platform, external_id)
  select b.v, c.v, 'meta_ad_library', 'meta', '1' from ids b, ids c where b.k = 'brand' and c.k = 'competitor';

select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check((select status from ads_connections) = 'connected', 'members see the state of the connection');
select pg_temp.expect_error($$select token_secret_id from ads_connections$$, 'members cannot see where the ads token is');
select pg_temp.expect_error($$select get_ads_token((select v from ids where k = 'ads_connection'))$$, 'authenticated cannot read ads tokens');
update ads_library_ads set cta = 'Install' where external_id = '1';
select pg_temp.check((select cta from ads_library_ads where external_id = '1') = 'Install', 'members can fill in the button');
delete from ads_library_ads;
select pg_temp.check((select array_agg(external_id) from ads_library_ads) = '{1}', 'members can delete only ads added by hand');

select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check((select count(*) from ads_competitors) + (select count(*) from ads_library_ads) + (select count(*) from ads_connections)
  + (select count(*) from ads_settings) + (select count(*) from ads_competitor_identities) + (select count(*) from ads_library_sync_latest) = 0, 'non-members see nothing of the ads module');
select pg_temp.expect_error($$insert into jobs (type, payload) select 'ads_find_competitors', jsonb_build_object('brand_id', v) from ids where k = 'brand'$$, 'non-members cannot start ads jobs');
delete from ads_connections;
select pg_temp.as_service();
select pg_temp.check((select count(*) from ads_connections) = 1, 'non-members cannot disconnect');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
delete from ads_connections;
reset role;
select pg_temp.check((select count(*) from ads_connections) = 0 and (select count(*) from vault.secrets where name like 'ads_token_%') = 0, 'an owner can disconnect, which deletes the token');

-- Research: suggestions are the worker's; members accept or turn them down.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into research_settings (brand_id, running) select v, true from ids where k = 'brand'
  on conflict (brand_id) do update set brand_id = excluded.brand_id, running = excluded.running;
insert into research_apps (brand_id, app_id, name, developer, url) select v, '546473125', 'Quizlet', 'Quizlet Inc', 'https://apps.apple.com/us/app/id546473125' from ids where k = 'brand';
select pg_temp.expect_error($$insert into research_apps (brand_id, app_id, name, url) select v, '546473126', 'x', 'javascript:alert(1)' from ids where k = 'brand'$$, 'an app link must be an App Store address');
insert into jobs (type, payload) select 'research_pain_points', jsonb_build_object('brand_id', v) from ids where k = 'brand';
select pg_temp.expect_error($$insert into jobs (type, payload) values ('research_pain_points', '{}')$$, 'a research job must name a brand');
insert into audiences (brand_id, name) select v, 'Researched' from ids where k = 'brand';
insert into ids select 'research_audience', id from audiences where name = 'Researched';
select pg_temp.as_service();
insert into research_suggestions (brand_id, audience_id, pain) select b.v, a.v, 'I lose an hour to TikTok' from ids b, ids a where b.k = 'brand' and a.k = 'research_audience';
insert into ids select 'suggestion', id from research_suggestions;
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check((select count(*) from research_suggestions) + (select count(*) from research_apps) + (select count(*) from research_settings) = 0, 'non-members see nothing of the research');
select pg_temp.expect_error($$insert into jobs (type, payload) select 'research_pain_points', jsonb_build_object('brand_id', v) from ids where k = 'brand'$$, 'non-members cannot start research');
select pg_temp.check(not accept_research_suggestion((select v from ids where k = 'suggestion'), (select v from ids where k = 'research_audience'), 'x'), 'non-members cannot accept a suggestion');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect_error($$select accept_research_suggestion((select v from ids where k = 'suggestion'), gen_random_uuid(), 'x')$$, 'a suggestion needs an audience of the same brand');
select pg_temp.check((select status from research_suggestions) = 'new', 'a refused accept leaves the suggestion open');
select pg_temp.check(accept_research_suggestion((select v from ids where k = 'suggestion'), (select v from ids where k = 'research_audience'), ' I lose an hour '), 'a member accepts a suggestion');
select pg_temp.check(not accept_research_suggestion((select v from ids where k = 'suggestion'), (select v from ids where k = 'research_audience'), 'again'), 'accepting twice does nothing');
select pg_temp.check((select array_agg(description) from pain_points where audience_id = (select v from ids where k = 'research_audience')) = '{I lose an hour}', 'the accepted suggestion is one pain point');
delete from audiences where name = 'Researched';
select pg_temp.check((select audience_id is null and brand_id is not null from research_suggestions), 'deleting an audience keeps the suggestion');

-- Ad plans: members plan and choose, an owner approves, and only then can anything go to Meta.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into ad_plans (brand_id, market, audience, daily_budget, currency, days, running) select v, 'US', 'Students', 20, 'USD', 5, 'analysis' from ids where k = 'brand';
insert into ids select 'ad_plan', id from ad_plans;
select pg_temp.check((select created_by from ad_plans) = '00000000-0000-0000-0000-00000000000a', 'a plan knows who made it');
select pg_temp.expect_error($$insert into ad_plans (brand_id, market, audience, age_min, daily_budget, currency, days) select v, 'US', 'x', 16, 20, 'USD', 5 from ids where k = 'brand'$$, 'paid ads are for adults only');
select pg_temp.expect_error($$insert into ad_plans (brand_id, market, audience, daily_budget, currency, days) select v, 'US', 'x', 0, 'USD', 5 from ids where k = 'brand'$$, 'a plan needs a budget');
select pg_temp.expect_error($$insert into ad_plans (brand_id, market, audience) select v, 'US', 'x' from ids where k = 'brand'$$, 'a plan with campaigns needs its budget from the start');
insert into jobs (type, payload) select 'ads_plan_analysis', jsonb_build_object('brand_id', b.v, 'plan_id', p.v) from ids b, ids p where b.k = 'brand' and p.k = 'ad_plan';
select pg_temp.expect_error($$insert into jobs (type, payload) select 'ads_draft_create', jsonb_build_object('brand_id', b.v, 'plan_id', p.v) from ids b, ids p where b.k = 'brand' and p.k = 'ad_plan'$$, 'members cannot start creating a draft themselves');
select pg_temp.expect_error($$insert into jobs (type, payload) select 'ads_draft_check', jsonb_build_object('brand_id', b.v, 'plan_id', p.v) from ids b, ids p where b.k = 'brand' and p.k = 'ad_plan'$$, 'members cannot start a check around its function');
select pg_temp.check(not check_ad_draft((select v from ids where k = 'ad_plan'), '2027-01-04'), 'no draft before there are scripts');
-- A list of ads needs no budget until some are picked.
insert into ad_plans (brand_id, kind, market, audience, running) select v, 'ads', 'US', 'Students', 'ideas' from ids where k = 'brand';
insert into ids select 'ad_list', id from ad_plans where kind = 'ads';
insert into jobs (type, payload) select 'ads_plan_ideas', jsonb_build_object('brand_id', b.v, 'plan_id', p.v) from ids b, ids p where b.k = 'brand' and p.k = 'ad_list';
update ad_plans set picked = '{1,2}', daily_budget = 20, currency = 'USD', days = 5, interests = '[{"id": "6003", "name": "Medical school"}]' where kind = 'ads';
select pg_temp.expect_error($$update ad_plans set interests = '{}' where kind = 'ads'$$, 'interests are a list');
select pg_temp.check(not check_ad_draft((select v from ids where k = 'ad_list'), '2027-01-04'), 'no draft of ads that nobody has written');
select pg_temp.expect_error($$update ad_plans set picked = '{}' where kind = 'ads'$$, 'a campaign needs at least one ad');
insert into ads_audience_ideas (brand_id, running) select v, true from ids where k = 'brand'
  on conflict (brand_id) do update set brand_id = excluded.brand_id, running = excluded.running;
insert into jobs (type, payload) select 'ads_suggest_audiences', jsonb_build_object('brand_id', v) from ids where k = 'brand';
select pg_temp.check((select count(*) from ads_audience_ideas) = 1, 'a member can ask for audiences');
insert into ads_top_ads (brand_id, audience, kind, running) select v, 1, 'ai', true from ids where k = 'brand'
  on conflict (brand_id, audience, kind) do update set brand_id = excluded.brand_id, audience = excluded.audience, kind = excluded.kind, running = excluded.running;
insert into jobs (type, payload) select 'ads_find_top_ads', jsonb_build_object('brand_id', v, 'audience', 1, 'kind', 'ai') from ids where k = 'brand';
select pg_temp.check((select count(*) from ads_top_ads) = 1, 'a member can search for top ads');
select pg_temp.expect_error($$insert into ads_top_ads (brand_id, audience, kind) select v, 1, 'best' from ids where k = 'brand'$$, 'there are two kinds of top ads');
insert into ad_plans (brand_id, kind, market, audience, running, top_ad) select v, 'ads', 'US', 'Versions', 'ideas', '{"audience": 1, "kind": "ai", "watch": "x", "advertiser": "y", "seen": ""}' from ids where k = 'brand';
select pg_temp.check((select count(*) from ad_plans where top_ad is not null) = 1, 'a member can start versions of an ad');
select pg_temp.expect_error($$insert into ad_plans (brand_id, kind, market, audience, top_ad) select v, 'ads', 'US', 'x', '[]' from ids where k = 'brand'$$, 'the ad to make versions of is an object');
select pg_temp.as_service();
update ad_plans set scripts = '{}', running = null;
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check((select count(*) from ad_plans) + (select count(*) from ad_drafts) + (select count(*) from ad_draft_objects) = 0, 'non-members see nothing of the ad plans');
select pg_temp.expect_error($$insert into jobs (type, payload) select 'ads_plan_analysis', jsonb_build_object('brand_id', v) from ids where k = 'brand'$$, 'non-members cannot start an analysis');
select pg_temp.check((select count(*) from ads_audience_ideas) + (select count(*) from ads_competitor_reach) + (select count(*) from ads_competitor_targeting) = 0, 'non-members see nothing of the audiences');
select pg_temp.expect_error($$insert into jobs (type, payload) select 'ads_suggest_audiences', jsonb_build_object('brand_id', v) from ids where k = 'brand'$$, 'non-members cannot ask for audiences');
select pg_temp.check((select count(*) from ads_top_ads) = 0, 'non-members see no top ads');
select pg_temp.expect_error($$insert into ads_top_ads (brand_id, audience, kind) select v, 2, 'any' from ids where k = 'brand'$$, 'non-members cannot mark a search');
select pg_temp.expect_error($$insert into jobs (type, payload) select 'ads_find_top_ads', jsonb_build_object('brand_id', v, 'audience', 1, 'kind', 'any') from ids where k = 'brand'$$, 'non-members cannot search for top ads');
select pg_temp.check(not check_ad_draft((select v from ids where k = 'ad_plan'), '2027-01-04'), 'non-members cannot check a draft');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check(check_ad_draft((select v from ids where k = 'ad_plan'), '2027-01-04'), 'a member starts the check');
select pg_temp.check((select status from ad_drafts) = 'checking' and (select count(*) from jobs where type = 'ads_draft_check') = 1, 'the check is one job');
select pg_temp.as_service();
select pg_temp.expect_error($$update ad_drafts set status = 'approved', setup = '{"budget": 100}'$$, 'not even the worker can approve a setup');
update ad_drafts set status = 'ready', setup = '{"budget": 100}';
insert into brand_members (brand_id, user_id, role) select v, '00000000-0000-0000-0000-00000000000b', 'editor' from ids where k = 'brand';
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check((select count(*) from ad_drafts) = 1, 'an editor sees the draft');
select pg_temp.expect_error($$select approve_ad_draft((select v from ids where k = 'ad_plan'), (select setup_hash from ad_drafts))$$, 'an editor cannot approve it');
select pg_temp.as_service();
delete from brand_members where user_id = '00000000-0000-0000-0000-00000000000b';
select pg_temp.as_user_email('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select pg_temp.check(not approve_ad_draft((select v from ids where k = 'ad_plan'), md5('{"budget": 100}')), 'non-members cannot approve');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check(not approve_ad_draft((select v from ids where k = 'ad_plan'), 'another'), 'a setup that changed in the meantime is not approved');
select pg_temp.check(not approve_ad_draft((select v from ids where k = 'ad_plan'), null), 'an approval must name the setup');
select pg_temp.check((select status from ad_drafts) = 'ready' and not exists (select 1 from jobs where type = 'ads_draft_create'), 'a refused approval starts nothing');
select pg_temp.check(approve_ad_draft((select v from ids where k = 'ad_plan'), (select setup_hash from ad_drafts)), 'an owner approves the setup');
select pg_temp.check((select count(*) from jobs where type = 'ads_draft_create') = 1 and (select count(*) from audit_log where action = 'ad_draft_approved') = 1, 'the approval starts one job and is logged');
select pg_temp.check(not approve_ad_draft((select v from ids where k = 'ad_plan'), (select setup_hash from ad_drafts)), 'approving twice does nothing');
delete from ad_plans;
select pg_temp.check((select count(*) from ad_plans) = 1, 'an approved plan cannot be deleted');
select pg_temp.as_service();
select pg_temp.expect_error($$update ad_drafts set setup = '{"budget": 9999}'$$, 'an approved setup cannot change');
insert into ad_draft_objects (plan_id, brand_id, kind, position, name, state, sent_at) select p.v, b.v, 'campaign', 1, 'C', 'sent', now() from ids b, ids p where b.k = 'brand' and p.k = 'ad_plan';
update ad_drafts set status = 'failed';
select pg_temp.expect_error($$update ad_drafts set setup = '{"budget": 9999}'$$, 'a setup Meta may have cannot change');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check(not check_ad_draft((select v from ids where k = 'ad_plan'), '2027-01-05'), 'no new check once Meta may have the campaign');
select pg_temp.check(approve_ad_draft((select v from ids where k = 'ad_plan'), (select setup_hash from ad_drafts)), 'the same setup can be tried again');
-- The short way: a draft needs written ads, a pick and a budget. (The first list went with "delete from ad_plans".)
insert into ad_plans (brand_id, kind, market, audience) select v, 'ads', 'US', 'Students' from ids where k = 'brand';
update ids set v = (select id from ad_plans where kind = 'ads') where k = 'ad_list';
select pg_temp.as_service();
update ad_plans set ideas = '[{"n": 1}, {"n": 2}]' where kind = 'ads';
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.check(not check_ad_draft((select v from ids where k = 'ad_list'), '2027-01-04'), 'no draft before ads are picked');
update ad_plans set picked = '{2}' where kind = 'ads';
select pg_temp.check(not check_ad_draft((select v from ids where k = 'ad_list'), '2027-01-04'), 'no draft before there is a budget');
update ad_plans set daily_budget = 20, currency = 'USD', days = 5 where kind = 'ads';
select pg_temp.check(check_ad_draft((select v from ids where k = 'ad_list'), '2027-01-04'), 'picked ads with a budget can be checked');
delete from ad_plans where kind = 'ads';

-- ---------------------------------------------------------------------------
-- Permissions, starting from the broad live ones (see the top of this file)
-- ---------------------------------------------------------------------------
reset role;

-- Refused by a missing permission, not by a policy, a trigger or a typo.
create or replace function pg_temp.expect_denied(sql text, label text) returns void language plpgsql as $$
begin
  begin
    execute sql;
  exception when insufficient_privilege then
    if sqlerrm not like 'permission denied for %' then
      raise exception 'FAIL % - refused for another reason: %', label, sqlerrm;
    end if;
    raise notice 'PASS % (%)', label, sqlerrm;
    return;
  end;
  raise exception 'FAIL % - statement succeeded but should have been denied', label;
end $$;
create or replace function pg_temp.as_anon() returns void language plpgsql as $$
begin
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
end $$;

-- The complete list: what signed-in members may do. Everything else is closed, and anon has nothing.
-- A new table, or a new grant, belongs in this list too.
create temp table expected_grants (rel text, privs text);
insert into expected_grants values
  ('account_stats', 'SELECT'), ('account_stats_latest', 'SELECT'),
  ('accounts', 'SELECT,UPDATE'),
  ('ad_draft_objects', 'SELECT'), ('ad_drafts', 'SELECT'),
  ('ad_plans', 'DELETE,SELECT'), ('ad_plans.ad_account_id', 'INSERT,UPDATE'), ('ad_plans.age_max', 'INSERT,UPDATE'),
  ('ad_plans.age_min', 'INSERT,UPDATE'), ('ad_plans.app_store_url', 'INSERT,UPDATE'), ('ad_plans.audience', 'INSERT,UPDATE'),
  ('ad_plans.brand_id', 'INSERT'), ('ad_plans.chosen', 'UPDATE'), ('ad_plans.currency', 'INSERT,UPDATE'),
  ('ad_plans.daily_budget', 'INSERT,UPDATE'), ('ad_plans.days', 'INSERT,UPDATE'), ('ad_plans.earlier_results', 'INSERT,UPDATE'),
  ('ad_plans.interests', 'INSERT,UPDATE'), ('ad_plans.kind', 'INSERT'), ('ad_plans.last_error', 'UPDATE'), ('ad_plans.market', 'INSERT,UPDATE'), ('ad_plans.notes', 'INSERT,UPDATE'),
  ('ad_plans.picked', 'UPDATE'), ('ad_plans.running', 'INSERT,UPDATE'), ('ad_plans.top_ad', 'INSERT'),
  ('ads_competitor_counts', 'SELECT'), ('ads_competitor_countries', 'SELECT'), ('ads_competitor_reach', 'SELECT'), ('ads_competitor_targeting', 'SELECT'),
  ('ads_audience_ideas', 'SELECT'), ('ads_audience_ideas.brand_id', 'INSERT,UPDATE'), ('ads_audience_ideas.running', 'INSERT,UPDATE'),
  ('ads_competitor_identities', 'DELETE,INSERT,SELECT,UPDATE'), ('ads_competitor_summaries', 'SELECT'),
  ('ads_competitors', 'DELETE,INSERT,SELECT,UPDATE'),
  ('ads_connections', 'DELETE'), ('ads_connections.brand_id', 'SELECT'), ('ads_connections.created_at', 'SELECT'),
  ('ads_connections.expires_at', 'SELECT'), ('ads_connections.id', 'SELECT'), ('ads_connections.kind', 'SELECT'),
  ('ads_connections.last_error', 'SELECT'), ('ads_connections.rate_limited_until', 'SELECT'),
  ('ads_connections.status', 'SELECT'), ('ads_connections.updated_at', 'SELECT'),
  ('ads_library_ads', 'DELETE,INSERT,SELECT'), ('ads_library_ads.cta', 'UPDATE'), ('ads_library_ads.hook', 'UPDATE'), ('ads_library_ads.landing_url', 'UPDATE'),
  ('ads_library_sync_latest', 'SELECT'), ('ads_library_syncs', 'SELECT'),
  ('ads_settings', 'SELECT'), ('ads_settings.brand_id', 'INSERT,UPDATE'),
  ('ads_settings.finding_competitors', 'INSERT,UPDATE'), ('ads_settings.website', 'INSERT,UPDATE'),
  ('ads_top_ads', 'SELECT'), ('ads_top_ads.audience', 'INSERT,UPDATE'), ('ads_top_ads.brand_id', 'INSERT,UPDATE'), ('ads_top_ads.kind', 'INSERT,UPDATE'), ('ads_top_ads.running', 'INSERT,UPDATE'),
  ('audiences', 'DELETE,INSERT,SELECT,UPDATE'),
  ('audit_log', 'INSERT,SELECT'), ('audit_log_id_seq', 'SELECT,USAGE'),
  ('blog_articles', 'DELETE,INSERT,SELECT,UPDATE'),
  ('blog_settings', 'SELECT'), ('blog_settings.active', 'INSERT,UPDATE'), ('blog_settings.author', 'INSERT,UPDATE'),
  ('blog_settings.brand_id', 'INSERT,UPDATE'), ('blog_settings.directions', 'INSERT,UPDATE'),
  ('blog_settings.finding_topics', 'INSERT,UPDATE'), ('blog_settings.run_days', 'INSERT,UPDATE'),
  ('blog_settings.run_time', 'INSERT,UPDATE'), ('blog_settings.site_host', 'INSERT,UPDATE'),
  ('blog_settings.tagline', 'INSERT,UPDATE'), ('blog_settings.timezone', 'INSERT,UPDATE'),
  ('brand_assets', 'DELETE,INSERT,SELECT,UPDATE'),
  ('brand_invites', 'DELETE,INSERT,SELECT'), ('brand_members', 'DELETE,SELECT'),
  ('brands', 'DELETE,INSERT,SELECT,UPDATE'), ('briefs', 'DELETE,INSERT,SELECT,UPDATE'),
  ('glossary_terms', 'DELETE,INSERT,SELECT,UPDATE'),
  ('jobs', 'INSERT,SELECT'), ('jobs_id_seq', 'SELECT,USAGE'),
  ('music_tracks', 'DELETE,INSERT,SELECT,UPDATE'), ('pain_points', 'DELETE,INSERT,SELECT,UPDATE'),
  ('playbooks', 'DELETE,INSERT,SELECT,UPDATE'),
  ('post_stats', 'SELECT'), ('post_stats_latest', 'SELECT'),
  ('research_apps', 'SELECT'), ('research_apps.app_id', 'INSERT'), ('research_apps.brand_id', 'INSERT'),
  ('research_apps.developer', 'INSERT'), ('research_apps.name', 'INSERT'), ('research_apps.status', 'UPDATE'),
  ('research_apps.url', 'INSERT'),
  ('research_settings', 'SELECT'), ('research_settings.brand_id', 'INSERT,UPDATE'), ('research_settings.running', 'INSERT,UPDATE'),
  ('research_suggestions', 'SELECT'), ('research_suggestions.status', 'UPDATE'),
  ('ugc_creators', 'DELETE,INSERT,SELECT,UPDATE'), ('ugc_messages', 'SELECT'),
  ('ugc_settings', 'SELECT'), ('ugc_settings.brand_id', 'INSERT,UPDATE'), ('ugc_settings.brief', 'INSERT,UPDATE'),
  ('ugc_settings.daily_limit', 'INSERT,UPDATE'), ('ugc_settings.from_email', 'INSERT,UPDATE'),
  ('ugc_settings.from_name', 'INSERT,UPDATE'), ('ugc_settings.imap_host', 'INSERT,UPDATE'),
  ('ugc_settings.imap_port', 'INSERT,UPDATE'), ('ugc_settings.paused', 'INSERT,UPDATE'),
  ('ugc_settings.smtp_host', 'INSERT,UPDATE'), ('ugc_settings.smtp_port', 'INSERT,UPDATE'),
  ('ugc_settings.username', 'INSERT,UPDATE'),
  ('variants', 'DELETE,SELECT,UPDATE');
create temp view actual_grants as
  select who, rel, string_agg(priv, ',' order by priv) as privs
    from (
      select a.grantee, c.relname::text, a.privilege_type
        from pg_class c cross join lateral aclexplode(c.relacl) a where c.relnamespace = 'public'::regnamespace
      union all
      select a.grantee, c.relname || '.' || t.attname, a.privilege_type
        from pg_class c join pg_attribute t on t.attrelid = c.oid cross join lateral aclexplode(t.attacl) a where c.relnamespace = 'public'::regnamespace
    ) g(grantee, rel, priv)
    cross join lateral (select case g.grantee when 0 then 'public' else pg_get_userbyid(g.grantee)::text end) w(who)
   where who in ('public', 'anon', 'authenticated')
   group by who, rel;
do $$
declare
  diff text;
begin
  select string_agg(line, E'\n' order by line) into diff from (
    (select 'not expected: ' || who || ' ' || rel || ' ' || privs as line from actual_grants
      where not exists (select 1 from expected_grants e where who = 'authenticated' and e.rel = actual_grants.rel and e.privs = actual_grants.privs))
    union all
    (select 'missing: authenticated ' || e.rel || ' ' || e.privs from expected_grants e
      where not exists (select 1 from actual_grants a where a.who = 'authenticated' and a.rel = e.rel and a.privs = e.privs))
  ) d;
  if diff is not null then
    raise exception E'FAIL permissions differ from the list\n%', diff;
  end if;
  raise notice 'PASS members have exactly the listed permissions; signed-out visitors have none';
end $$;

-- What the app does with the member's own session keeps working (the same upserts it sends).
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into ugc_settings (brand_id, brief) select v, '{"offer": "one"}' from ids where k = 'brand'
  on conflict (brand_id) do update set brand_id = excluded.brand_id, brief = excluded.brief;
insert into ugc_settings (brand_id, from_name, from_email, username, smtp_host, smtp_port, imap_host, imap_port, daily_limit, paused)
  select v, 'A', 'a@test.local', 'a@test.local', 'smtp.test.local', 465, 'imap.test.local', 993, 20, false from ids where k = 'brand'
  on conflict (brand_id) do update set brand_id = excluded.brand_id, from_name = excluded.from_name, from_email = excluded.from_email,
    username = excluded.username, smtp_host = excluded.smtp_host, smtp_port = excluded.smtp_port, imap_host = excluded.imap_host,
    imap_port = excluded.imap_port, daily_limit = excluded.daily_limit, paused = excluded.paused;
select pg_temp.check((select brief ->> 'offer' = 'one' and daily_limit = 20 from ugc_settings), 'a member can save the UGC brief and mailbox settings');
select set_ugc_mailbox_password((select v from ids where k = 'brand'), 'app-password');
select pg_temp.check((select password_secret_id is not null from ugc_settings), 'a member can set the mailbox password');
insert into blog_settings (brand_id, site_host, author, tagline, directions, run_days, run_time, timezone, active)
  select v, 'smoke.test', 'A', 't', 'd', '{1}', '10:00', 'UTC', true from ids where k = 'brand'
  on conflict (brand_id) do update set brand_id = excluded.brand_id, site_host = excluded.site_host, author = excluded.author,
    tagline = excluded.tagline, directions = excluded.directions, run_days = excluded.run_days, run_time = excluded.run_time,
    timezone = excluded.timezone, active = excluded.active;
update blog_settings set finding_topics = true;
insert into ads_settings (brand_id, website, finding_competitors) select v, 'smoke.test', true from ids where k = 'brand'
  on conflict (brand_id) do update set brand_id = excluded.brand_id, website = excluded.website, finding_competitors = excluded.finding_competitors;
select pg_temp.check((select b.finding_topics and s.website = 'smoke.test' from blog_settings b join ads_settings s using (brand_id)), 'a member can save the blog and ads settings');
insert into audit_log (action, entity) values ('smoke', 'brand');
insert into ugc_creators (brand_id, platform, handle, contact_email) select v, 'tiktok', 'creator', 'c@test.local' from ids where k = 'brand'
  on conflict (brand_id, platform, handle) do nothing;
update ugc_creators set status = 'skipped';
insert into blog_articles (brand_id, title) select v, 'Smoke article' from ids where k = 'brand';
insert into blog_articles (brand_id, title) select v, 'Smoke draft' from ids where k = 'brand';
update blog_articles set status = 'writing', research = null;

-- Fields that belong to the worker or the server.
select pg_temp.expect_denied($$update ugc_settings set mailbox_status = 'connected'$$, 'members cannot mark the mailbox as connected');
select pg_temp.expect_denied($$update ugc_settings set password_secret_id = null$$, 'members cannot change where the mailbox password is');
select pg_temp.expect_denied($$update ugc_settings set imap_last_uid = 1$$, 'members cannot change how far the inbox was read');
select pg_temp.expect_denied($$insert into ugc_settings (brand_id, mailbox_status) select v, 'connected' from ids where k = 'brand'$$, 'members cannot create settings with a connection state');
select pg_temp.expect_denied($$update blog_settings set last_run_on = current_date$$, 'members cannot change when the blog last ran');
select pg_temp.expect_denied($$update ads_settings set last_error = 'x'$$, 'members cannot change the ads worker''s error');
select pg_temp.expect_denied($$update ads_library_ads set reach_eu = 5$$, 'members cannot change an ad''s reach');
select pg_temp.expect_denied($$update ad_plans set analysis = '{}'$$, 'members cannot rewrite an analysis');
select pg_temp.expect_denied($$update ad_plans set ideas = '[]'$$, 'members cannot rewrite the suggested ads');
select pg_temp.expect_denied($$update ads_audience_ideas set result = '{}'$$, 'members cannot rewrite suggested audiences');
select pg_temp.expect_denied($$update ads_top_ads set result = '{}'$$, 'members cannot rewrite top ads');
select pg_temp.expect_denied($$select count(*) from ads_video_looks$$, 'only the worker reads what videos look like');
select pg_temp.expect_denied($$insert into ads_video_looks (external_id, look) values ('1', '{}')$$, 'only the worker says what videos look like');
select pg_temp.expect_denied($$update ad_plans set top_ad = '{}'$$, 'members cannot change what versions were made from');
select pg_temp.expect_denied($$update ads_library_ads set reach_by_age = '{}'$$, 'members cannot change whom an ad reached');
select pg_temp.expect_denied($$update ad_drafts set status = 'ready'$$, 'members cannot unblock a draft');
select pg_temp.expect_denied($$delete from ad_draft_objects$$, 'members cannot delete what was sent to Meta');
select pg_temp.expect_denied($$select * from ad_plan_runs$$, 'members cannot see or reset the run limit');
select pg_temp.expect_denied($$update research_suggestions set pain = 'x'$$, 'members cannot rewrite what research found');
select pg_temp.expect_denied($$update research_settings set last_error = null$$, 'members cannot change the research worker''s error');
select pg_temp.expect_denied($$select token_secret_id from ads_connections$$, 'members cannot see where an ads token is');
select pg_temp.expect_denied($$insert into ads_connections (brand_id, kind) select v, 'meta_ad_library' from ids where k = 'brand'$$, 'members cannot create ads connections');
select pg_temp.expect_denied($$update ads_connections set status = 'connected'$$, 'members cannot change ads connections');
select pg_temp.expect_denied($$update jobs set status = 'done'$$, 'members cannot change jobs');
select pg_temp.expect_denied($$delete from jobs$$, 'members cannot delete jobs');
select pg_temp.expect_denied($$update audit_log set action = 'x'$$, 'members cannot rewrite the audit log');
select pg_temp.expect_denied($$delete from audit_log$$, 'members cannot delete the audit log');
select pg_temp.expect_denied($$update brand_members set role = 'owner'$$, 'members cannot change roles');
select pg_temp.expect_denied($$insert into variants (brief_id, account_id, locale, platform, kind) select b.v, a.v, 'es-ES', 'instagram', 'reel' from ids b, ids a where b.k = 'brief' and a.k = 'account'$$, 'members cannot create posts');
select pg_temp.expect_denied($$update post_stats set views = 1$$, 'members cannot change stats');
select pg_temp.expect_denied($$delete from ugc_messages$$, 'members cannot delete messages');
-- Truncate ignores row level security, so it would empty the table for every brand.
select pg_temp.expect_denied($$truncate brands cascade$$, 'members cannot truncate');
select pg_temp.expect_denied($$select setval('jobs_id_seq', 1)$$, 'members cannot reset a sequence');

-- The worker still does its part.
select pg_temp.as_service();
update ugc_settings set mailbox_status = 'connected', imap_last_uid = 5;
update blog_settings set last_run_on = current_date;
update ads_settings set finding_competitors = false, last_error = 'x';
insert into ugc_messages (brand_id, creator_id, direction, kind) select brand_id, id, 'in', 'reply' from ugc_creators;
insert into audit_log (owner_id, actor, action, entity) values (null, 'worker', 'smoke', 'brand');
insert into jobs (owner_id, type) values (null, 'sync_post_stats') on conflict do nothing;
update blog_articles set status = 'review', slug = 'smoke-' || left(id::text, 8), description = 'd', body_md = 'text';
select pg_temp.check((select mailbox_status = 'connected' from ugc_settings) and (select count(*) from ugc_messages) = 1, 'the worker writes its fields');

-- Signed-out visitors: published articles of a site through the function, and no table.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
update blog_articles set status = 'published' where title = 'Smoke article';
select pg_temp.as_anon();
select pg_temp.check((select count(*) = 1 and min(title) = 'Smoke article' and min(body_md) = '' from blog_public_articles('smoke.test')), 'visitors see the published article and not the draft');
select pg_temp.expect_denied($$select 1 from blog_articles$$, 'visitors cannot read the articles table');
select pg_temp.expect_denied($$select 1 from brands$$, 'visitors cannot read brands');
select pg_temp.expect_denied($$select 1 from post_stats_latest$$, 'visitors cannot read a view');
select pg_temp.expect_denied($$insert into jobs (type) values ('sync_post_stats')$$, 'visitors cannot start jobs');
select pg_temp.expect_denied($$truncate jobs$$, 'visitors cannot truncate');
select pg_temp.expect_denied($$select is_brand_member(gen_random_uuid())$$, 'visitors cannot call the access helpers');

-- A table made from now on is closed until its migration says otherwise.
reset role;
create table public.smoke_new_table (id bigint generated always as identity primary key, n int);
create view public.smoke_new_view with (security_invoker = true) as select * from public.smoke_new_table;
create function public.smoke_new_function() returns int language sql as 'select 1';
select pg_temp.check((select count(*) from actual_grants where rel like 'smoke_new_%') = 0, 'a new table, view and sequence start closed');
revoke all on function public.smoke_new_function() from public;
select pg_temp.check(not has_function_privilege('anon', 'public.smoke_new_function()', 'execute')
  and not has_function_privilege('authenticated', 'public.smoke_new_function()', 'execute'), 'revoking a new function from public is enough to close it');
select pg_temp.as_service();
insert into smoke_new_table (n) values (1);
select pg_temp.check((select count(*) from smoke_new_view) = 1, 'the worker''s own defaults are untouched');
reset role;
drop function public.smoke_new_function();
drop view public.smoke_new_view;
drop table public.smoke_new_table;

-- Platform plumbing.
reset role;
select pg_temp.check((select count(*) from cron.job where jobname in ('refresh-ig-tokens-daily', 'prune-finished-jobs', 'sync-post-stats', 'sync-ads-library-daily')) = 4, 'pg_cron jobs scheduled');
select pg_temp.check((select not public and 'image/jpeg' = any (allowed_mime_types) from storage.buckets where id = 'media'), 'private media bucket');
select pg_temp.check((select bool_and(relrowsecurity) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'), 'RLS enabled on every public table');
delete from accounts;
select pg_temp.check((select count(*) from vault.secrets where name like 'account_token_%') = 0, 'deleting an account deletes its vault secret');

rollback;
