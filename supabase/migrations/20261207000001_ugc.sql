-- UGC outreach: creators imported from a CSV (found by the user's own agent), offers drafted by
-- Claude, sent from the brand's own mailbox (SMTP with an app password) after a person approves
-- them, follow-ups, and replies/bounces/opt-outs read back from the inbox (IMAP).
-- See packages/core/src/ugc.ts and docs/ugc/.

-- ---------------------------------------------------------------------------
-- Settings: the brief (who to find + the offer) and the mailbox, one row per brand
-- ---------------------------------------------------------------------------
create table public.ugc_settings (
  brand_id uuid primary key references public.brands (id) on delete cascade,
  brief jsonb not null default '{}'::jsonb check (jsonb_typeof(brief) = 'object'),
  from_name text not null default '',
  from_email text not null default '',
  username text not null default '',
  smtp_host text not null default '',
  smtp_port int not null default 465 check (smtp_port between 1 and 65535),
  imap_host text not null default '',
  imap_port int not null default 993 check (imap_port between 1 and 65535),
  daily_limit int not null default 30 check (daily_limit between 1 and 200),
  -- Stops sending and follow-ups (replies are still read).
  paused boolean not null default false,
  -- Managed by the server (password, connection test) and the worker only:
  password_secret_id uuid,
  mailbox_status text not null default 'not_connected' check (mailbox_status in ('not_connected', 'connected', 'error')),
  mailbox_error text,
  mailbox_checked_at timestamptz,
  imap_uidvalidity bigint,
  imap_last_uid bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger ugc_settings_updated_at before update on public.ugc_settings
  for each row execute function public.set_updated_at();

alter table public.ugc_settings enable row level security;
create policy ugc_settings_member on public.ugc_settings for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select on public.ugc_settings to authenticated;
-- Members edit the brief and mailbox settings, not the password or the connection state.
grant insert (brand_id, brief, from_name, from_email, username, smtp_host, smtp_port, imap_host, imap_port, daily_limit, paused)
  on public.ugc_settings to authenticated;
-- brand_id is listed because an upsert writes every column it sends; RLS keeps it within the member's workspaces.
grant update (brand_id, brief, from_name, from_email, username, smtp_host, smtp_port, imap_host, imap_port, daily_limit, paused)
  on public.ugc_settings to authenticated;
grant select, insert, update, delete on public.ugc_settings to service_role;

-- The mailbox app password lives in Vault. Members may set it; only the service role reads it.
create or replace function public.set_ugc_mailbox_password(p_brand uuid, p_password text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_secret uuid;
begin
  if not public.is_brand_member(p_brand) and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'not a member of this workspace';
  end if;
  if coalesce(trim(p_password), '') = '' then
    raise exception 'empty password';
  end if;
  insert into public.ugc_settings (brand_id) values (p_brand) on conflict do nothing;
  select password_secret_id into v_secret from public.ugc_settings where brand_id = p_brand for update;
  if v_secret is null then
    v_secret := vault.create_secret(p_password, 'ugc_mailbox_' || p_brand::text, 'UGC outreach mailbox app password');
  else
    perform vault.update_secret(v_secret, p_password);
  end if;
  update public.ugc_settings
     set password_secret_id = v_secret, mailbox_status = 'not_connected', mailbox_error = null
   where brand_id = p_brand;
end $$;

create or replace function public.get_ugc_mailbox_password(p_brand uuid) returns text
language sql stable security definer set search_path = '' as $$
  select s.decrypted_secret
    from public.ugc_settings u
    join vault.decrypted_secrets s on s.id = u.password_secret_id
   where u.brand_id = p_brand
$$;

revoke all on function public.set_ugc_mailbox_password(uuid, text) from public, anon;
revoke all on function public.get_ugc_mailbox_password(uuid) from public, anon, authenticated;
grant execute on function public.set_ugc_mailbox_password(uuid, text) to authenticated, service_role;
grant execute on function public.get_ugc_mailbox_password(uuid) to service_role;

create or replace function public.ugc_settings_delete_secret() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.password_secret_id is not null then
    delete from vault.secrets where id = old.password_secret_id;
  end if;
  return old;
end $$;
create trigger ugc_settings_delete_secret after delete on public.ugc_settings
  for each row execute function public.ugc_settings_delete_secret();

-- ---------------------------------------------------------------------------
-- Creators
-- ---------------------------------------------------------------------------
create table public.ugc_creators (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands (id) on delete cascade,
  platform text not null check (platform in ('tiktok', 'instagram', 'youtube', 'other')),
  handle text not null check (handle <> '' and handle = lower(handle)),
  profile_url text,
  country text,
  followers int,
  avg_views int,
  bio text,
  contact_email text check (contact_email is null or contact_email = lower(trim(contact_email))),
  contact_source text,
  bio_link text,
  sample_video_url text,
  fit_score smallint check (fit_score between 1 and 5),
  fit_reason text,
  notes text,
  status text not null default 'new' check (status in (
    'new', 'needs_dm', 'dm_sent', 'drafting', 'drafted', 'approved', 'sent', 'follow_up_1', 'follow_up_2',
    'replied', 'negotiating', 'hired', 'declined', 'no_reply', 'bounced', 'skipped')),
  -- The drafts (editable until sent). The footer with the sender, address and opt-out is added when sending.
  email_subject text,
  email_body text,
  follow_up_1_body text,
  follow_up_2_body text,
  -- Why the last draft or send didn't happen (shown on the creator).
  last_error text,
  approved_at timestamptz,
  approved_by uuid references auth.users (id) on delete set null,
  last_sent_at timestamptz,
  -- When the worker should next act (a follow-up, or giving up): null when nothing is scheduled.
  next_action_at timestamptz,
  first_message_id text,
  last_message_id text,
  replied_at timestamptz,
  last_reply text,
  source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brand_id, platform, handle)
);
create index ugc_creators_brand_status_idx on public.ugc_creators (brand_id, status, created_at desc);
create index ugc_creators_email_idx on public.ugc_creators (brand_id, contact_email) where contact_email is not null;
create index ugc_creators_due_idx on public.ugc_creators (next_action_at) where next_action_at is not null;
create trigger ugc_creators_updated_at before update on public.ugc_creators
  for each row execute function public.set_updated_at();

-- What a person may do by hand. Keep in sync with UGC_MANUAL_TRANSITIONS in packages/core/src/ugc.ts.
create or replace function public.ugc_manual_transition_allowed(p_from text, p_to text)
returns boolean language sql immutable as $$
  select case p_from
    when 'new'         then p_to in ('skipped', 'needs_dm')
    when 'needs_dm'    then p_to in ('new', 'dm_sent', 'skipped')
    when 'dm_sent'     then p_to in ('replied', 'negotiating', 'hired', 'declined', 'no_reply')
    when 'drafting'    then false
    when 'drafted'     then p_to in ('approved', 'skipped')
    when 'approved'    then p_to in ('drafted')
    when 'sent'        then p_to in ('replied', 'negotiating', 'hired', 'declined')
    when 'follow_up_1' then p_to in ('replied', 'negotiating', 'hired', 'declined')
    when 'follow_up_2' then p_to in ('replied', 'negotiating', 'hired', 'declined')
    when 'replied'     then p_to in ('negotiating', 'hired', 'declined')
    when 'negotiating' then p_to in ('hired', 'declined')
    when 'hired'       then p_to in ('negotiating')
    when 'declined'    then false
    when 'no_reply'    then p_to in ('replied', 'negotiating', 'hired', 'declined')
    when 'bounced'     then p_to in ('new', 'skipped')
    when 'skipped'     then p_to in ('new')
    else false
  end
$$;

-- People can't send: only the worker moves creators into sent/follow-ups or records what was sent.
create or replace function public.ugc_creators_guard() returns trigger
language plpgsql as $$
declare
  is_user boolean := coalesce(auth.role(), '') in ('authenticated', 'anon');
begin
  if not is_user then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status not in ('new', 'needs_dm') then
      raise exception 'creators are imported as new or needs_dm (got %)', new.status;
    end if;
    if new.status = 'new' and new.contact_email is null then
      new.status := 'needs_dm';
    end if;
    return new;
  end if;
  if new.status is distinct from old.status
     and not public.ugc_manual_transition_allowed(old.status, new.status)
     and not (new.status = 'drafting' and old.status in ('new', 'drafted')) then
    raise exception 'illegal creator status change % -> % (the worker manages sending)', old.status, new.status;
  end if;
  if new.status = 'new' and new.contact_email is null then
    raise exception 'add an email address first';
  end if;
  if new.status = 'approved' and old.status <> 'approved' then
    if new.contact_email is null or coalesce(new.email_subject, '') = '' or coalesce(new.email_body, '') = '' then
      raise exception 'a creator needs an email address and a drafted offer before approval';
    end if;
    new.approved_at := now();
    new.approved_by := auth.uid();
  end if;
  -- Drafts are frozen once the first email is out.
  if old.status not in ('new', 'needs_dm', 'drafting', 'drafted', 'approved', 'skipped', 'bounced')
     and (new.email_subject, new.email_body, new.follow_up_1_body, new.follow_up_2_body, new.contact_email)
         is distinct from (old.email_subject, old.email_body, old.follow_up_1_body, old.follow_up_2_body, old.contact_email) then
    raise exception 'emails were already sent to this creator';
  end if;
  -- Sending state belongs to the worker.
  if (new.last_sent_at, new.next_action_at, new.first_message_id, new.last_message_id, new.replied_at, new.last_reply)
     is distinct from (old.last_sent_at, old.next_action_at, old.first_message_id, old.last_message_id, old.replied_at, old.last_reply) then
    raise exception 'sending state is managed by the worker';
  end if;
  -- Leaving a contacted state by hand stops the follow-ups.
  if new.status in ('replied', 'negotiating', 'hired', 'declined', 'no_reply', 'skipped') and new.status is distinct from old.status then
    new.next_action_at := null;
  end if;
  return new;
end $$;
create trigger ugc_creators_guard before insert or update on public.ugc_creators
  for each row execute function public.ugc_creators_guard();

alter table public.ugc_creators enable row level security;
create policy ugc_creators_member on public.ugc_creators for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, insert, update, delete on public.ugc_creators to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Messages: every email sent and every inbound message matched to a creator
-- ---------------------------------------------------------------------------
create table public.ugc_messages (
  id bigint generated always as identity primary key,
  brand_id uuid not null references public.brands (id) on delete cascade,
  creator_id uuid not null references public.ugc_creators (id) on delete cascade,
  direction text not null check (direction in ('out', 'in')),
  kind text not null check (kind in ('offer', 'follow_up_1', 'follow_up_2', 'reply', 'opt_out', 'bounce', 'auto_reply')),
  subject text,
  body text,
  message_id text,
  created_at timestamptz not null default now()
);
create index ugc_messages_creator_idx on public.ugc_messages (creator_id, created_at);
create index ugc_messages_sent_idx on public.ugc_messages (brand_id, created_at desc) where direction = 'out';
-- An inbound message is recorded once, however often the inbox is read.
create unique index ugc_messages_in_once_idx on public.ugc_messages (creator_id, message_id) where direction = 'in' and message_id is not null;

alter table public.ugc_messages enable row level security;
create policy ugc_messages_select on public.ugc_messages for select to authenticated
  using ((select public.is_brand_member(brand_id)));
grant select on public.ugc_messages to authenticated;
grant select, insert, update, delete on public.ugc_messages to service_role;

-- ---------------------------------------------------------------------------
-- Jobs: drafting (started from the UGC page) and the mail run (timer + "Check now")
-- ---------------------------------------------------------------------------
alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks', 'sync_post_stats',
  'ugc_draft_offers', 'ugc_mail_sync'));

drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts', 'sync_post_stats',
                 'ugc_draft_offers', 'ugc_mail_sync'));

-- Every 10 minutes: read replies, then send what's due (approved offers and follow-ups).
select cron.schedule(
  'ugc-mail-sync',
  '*/10 * * * *',
  $$ insert into public.jobs (owner_id, type, payload, dedupe_key, max_attempts)
     values (null, 'ugc_mail_sync', '{}'::jsonb, 'ugc_mail_sync', 1)
     on conflict do nothing $$
);
