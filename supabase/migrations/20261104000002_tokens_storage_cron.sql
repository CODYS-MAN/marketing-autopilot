-- Encrypted platform tokens (Supabase Vault), media bucket, daily token refresh cron.

-- ---------------------------------------------------------------------------
-- Tokens in Supabase Vault. Only the service role (Next.js server routes and the
-- worker) can call these; the browser never sees a token.
-- ---------------------------------------------------------------------------
create extension if not exists supabase_vault with schema vault;

create or replace function public.store_account_token(
  p_account_id uuid,
  p_token text,
  p_expires_at timestamptz
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_secret uuid;
begin
  select token_secret_id into v_secret from public.accounts where id = p_account_id for update;
  if not found then
    raise exception 'account % not found', p_account_id;
  end if;
  if v_secret is null then
    v_secret := vault.create_secret(p_token, 'account_token_' || p_account_id::text, 'Platform access token');
  else
    perform vault.update_secret(v_secret, p_token);
  end if;
  update public.accounts
     set token_secret_id = v_secret,
         token_expires_at = p_expires_at,
         token_refreshed_at = now(),
         status = 'connected',
         last_error = null
   where id = p_account_id;
end $$;

create or replace function public.get_account_token(p_account_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select s.decrypted_secret
    from public.accounts a
    join vault.decrypted_secrets s on s.id = a.token_secret_id
   where a.id = p_account_id
$$;

revoke all on function public.store_account_token(uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.get_account_token(uuid) from public, anon, authenticated;
grant execute on function public.store_account_token(uuid, text, timestamptz) to service_role;
grant execute on function public.get_account_token(uuid) to service_role;

-- Remove the vault secret when an account is deleted.
create or replace function public.accounts_delete_token() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.token_secret_id is not null then
    delete from vault.secrets where id = old.token_secret_id;
  end if;
  return old;
end $$;
create trigger accounts_delete_token after delete on public.accounts
  for each row execute function public.accounts_delete_token();

-- ---------------------------------------------------------------------------
-- Storage: private `media` bucket, objects live under "<auth.uid()>/…".
-- Instagram only accepts JPEG images and MP4/MOV video.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', false, 300 * 1024 * 1024,
        array['image/jpeg', 'video/mp4', 'video/quicktime'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy media_select_own on storage.objects for select to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy media_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy media_update_own on storage.objects for update to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy media_delete_own on storage.objects for delete to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------------------------------------------------------------------------
-- Daily token refresh. IG long-lived tokens last 60 days and can be refreshed
-- once they are at least 24 h old; the worker refreshes anything older than
-- a few days and flags accounts it cannot refresh.
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron;

select cron.schedule(
  'refresh-ig-tokens-daily',
  '17 3 * * *',
  $$ insert into public.jobs (owner_id, type, payload, dedupe_key, max_attempts)
     values (null, 'refresh_ig_tokens', '{}'::jsonb, 'refresh_ig_tokens', 3)
     on conflict do nothing $$
);

-- Housekeeping: drop finished jobs after 30 days.
select cron.schedule(
  'prune-finished-jobs',
  '42 4 * * *',
  $$ delete from public.jobs where status in ('done', 'failed') and updated_at < now() - interval '30 days' $$
);
