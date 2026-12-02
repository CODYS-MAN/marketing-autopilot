-- Disconnecting an account keeps the account and its posts. Deleting the row used to delete every
-- variant of the account with it (variants.account_id is ON DELETE CASCADE), and connecting again
-- then created a new account without any history.

-- Disconnect: forget the token, stop posting. Scheduled posts go back to review so nothing tries to
-- publish without a token. Connecting the same Instagram account again reuses this row
-- (store_account_token sets it back to 'connected').
create or replace function public.disconnect_account(p_account_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_secret uuid;
begin
  select token_secret_id into v_secret from public.accounts where id = p_account_id for update;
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
         last_error = null
   where id = p_account_id;
  if v_secret is not null then
    delete from vault.secrets where id = v_secret;
  end if;
end $$;
revoke all on function public.disconnect_account(uuid) from public, anon, authenticated;
grant execute on function public.disconnect_account(uuid) to service_role;

-- Members can no longer delete accounts (that is what took the posts with it).
drop policy accounts_delete on public.accounts;
