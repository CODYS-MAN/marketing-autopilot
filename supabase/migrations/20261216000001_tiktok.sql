-- TikTok accounts and posting (Login Kit + Content Posting API, Direct Post).
-- TikTok access tokens last 2 hours and refresh tokens 180 days; refresh tokens rotate on every
-- refresh, so both live in Vault and are always replaced together.
-- A variant's TikTok post settings (privacy, interactions, commercial disclosure) are chosen by a
-- person in the review queue, as TikTok's Direct Post guidelines require. The TikTok publish_id
-- is kept in variants.remote_container_id, so a retry polls the same post instead of reposting.

-- ---------------------------------------------------------------------------
-- Accounts: refresh token + display name
-- ---------------------------------------------------------------------------
alter table public.accounts
  add column refresh_secret_id uuid,
  add column refresh_expires_at timestamptz,
  add column display_name text;

create or replace function public.accounts_protect_token_fields() returns trigger
language plpgsql as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon') then
    if new.token_secret_id is distinct from old.token_secret_id
       or new.token_expires_at is distinct from old.token_expires_at
       or new.token_refreshed_at is distinct from old.token_refreshed_at
       or new.refresh_secret_id is distinct from old.refresh_secret_id
       or new.refresh_expires_at is distinct from old.refresh_expires_at
       or new.remote_user_id is distinct from old.remote_user_id then
      raise exception 'token fields are managed by the server';
    end if;
  end if;
  return new;
end $$;

-- Access + refresh token together (TikTok). Sets the account back to connected.
create or replace function public.store_account_tokens(
  p_account_id uuid,
  p_token text,
  p_expires_at timestamptz,
  p_refresh_token text,
  p_refresh_expires_at timestamptz
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_secret uuid;
  v_refresh uuid;
begin
  perform public.store_account_token(p_account_id, p_token, p_expires_at);
  select refresh_secret_id into v_refresh from public.accounts where id = p_account_id for update;
  if v_refresh is null then
    v_refresh := vault.create_secret(p_refresh_token, 'account_refresh_' || p_account_id::text, 'Platform refresh token');
  else
    perform vault.update_secret(v_refresh, p_refresh_token);
  end if;
  update public.accounts set refresh_secret_id = v_refresh, refresh_expires_at = p_refresh_expires_at where id = p_account_id;
end $$;

create or replace function public.get_account_refresh_token(p_account_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select s.decrypted_secret
    from public.accounts a
    join vault.decrypted_secrets s on s.id = a.refresh_secret_id
   where a.id = p_account_id
$$;

revoke all on function public.store_account_tokens(uuid, text, timestamptz, text, timestamptz) from public, anon, authenticated;
revoke all on function public.get_account_refresh_token(uuid) from public, anon, authenticated;
grant execute on function public.store_account_tokens(uuid, text, timestamptz, text, timestamptz) to service_role;
grant execute on function public.get_account_refresh_token(uuid) to service_role;

-- Delete both secrets with the account.
create or replace function public.accounts_delete_token() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id in (old.token_secret_id, old.refresh_secret_id);
  return old;
end $$;

-- Disconnect forgets the refresh token too.
create or replace function public.disconnect_account(p_account_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_secret uuid;
  v_refresh uuid;
begin
  select token_secret_id, refresh_secret_id into v_secret, v_refresh from public.accounts where id = p_account_id for update;
  if not found then
    raise exception 'account % not found', p_account_id;
  end if;
  update public.variants set status = 'pending_review'
   where account_id = p_account_id and status in ('approved', 'scheduled');
  update public.accounts
     set status = 'disconnected',
         token_secret_id = null,
         token_expires_at = null,
         token_refreshed_at = null,
         refresh_secret_id = null,
         refresh_expires_at = null,
         last_error = null
   where id = p_account_id;
  delete from vault.secrets where id in (v_secret, v_refresh);
end $$;
revoke all on function public.disconnect_account(uuid) from public, anon, authenticated;
grant execute on function public.disconnect_account(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Variants: per-post platform settings (TikTok: privacy, interactions, disclosure)
-- ---------------------------------------------------------------------------
alter table public.variants
  add column platform_options jsonb not null default '{}'::jsonb check (jsonb_typeof(platform_options) = 'object');

-- Settings are frozen once the post is being published.
create or replace function public.variants_freeze_platform_options() returns trigger
language plpgsql as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon')
     and old.status in ('publishing', 'published')
     and new.platform_options is distinct from old.platform_options then
    raise exception 'variant is % and can no longer be edited', old.status;
  end if;
  return new;
end $$;
create trigger variants_freeze_platform_options before update on public.variants
  for each row execute function public.variants_freeze_platform_options();

-- ---------------------------------------------------------------------------
-- Jobs: keep TikTok refresh tokens alive (daily)
-- ---------------------------------------------------------------------------
alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats',
  'ugc_draft_offers', 'ugc_mail_sync', 'refresh_tiktok_tokens'));

select cron.schedule(
  'refresh-tiktok-tokens-daily',
  '23 3 * * *',
  $$ insert into public.jobs (owner_id, type, payload, dedupe_key, max_attempts)
     values (null, 'refresh_tiktok_tokens', '{}'::jsonb, 'refresh_tiktok_tokens', 3)
     on conflict do nothing $$
);
