-- Shared workspaces: a brand is the workspace. Members (owner/editor) see and edit everything
-- in it; owners also manage members. People join by invite: an invite is an email address that
-- becomes a membership the first time that person signs in.
-- owner_id on rows keeps meaning "created by"; access is decided by brand membership.

-- ---------------------------------------------------------------------------
-- Members and invites
-- ---------------------------------------------------------------------------
create table public.brand_members (
  brand_id uuid not null references public.brands (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  email text not null default '',
  role text not null default 'editor' check (role in ('owner', 'editor')),
  created_at timestamptz not null default now(),
  primary key (brand_id, user_id)
);
create index brand_members_user_idx on public.brand_members (user_id);

create table public.brand_invites (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands (id) on delete cascade,
  email text not null check (email = lower(trim(email)) and email like '%@%'),
  role text not null default 'editor' check (role in ('owner', 'editor')),
  invited_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  unique (brand_id, email)
);

-- Existing brands: their creator is the owner.
insert into public.brand_members (brand_id, user_id, email, role)
select b.id, b.owner_id, coalesce(u.email, ''), 'owner'
  from public.brands b join auth.users u on u.id = b.owner_id
on conflict do nothing;

-- New brands: same.
create or replace function public.brands_add_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.brand_members (brand_id, user_id, email, role)
  select new.id, new.owner_id, coalesce(u.email, ''), 'owner' from auth.users u where u.id = new.owner_id
  on conflict do nothing;
  return new;
end $$;
create trigger brands_add_owner after insert on public.brands
  for each row execute function public.brands_add_owner();

-- ---------------------------------------------------------------------------
-- Access helpers (security definer, so policies don't recurse through brand_members' own RLS)
-- ---------------------------------------------------------------------------
create or replace function public.is_brand_member(p_brand uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.brand_members m where m.brand_id = p_brand and m.user_id = auth.uid())
$$;

create or replace function public.is_brand_owner(p_brand uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.brand_members m where m.brand_id = p_brand and m.user_id = auth.uid() and m.role = 'owner')
$$;

create or replace function public.can_access_brief(p_brief uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.briefs b join public.brand_members m on m.brand_id = b.brand_id
     where b.id = p_brief and m.user_id = auth.uid())
$$;

-- Storage folders are named after the user who uploaded/created the files. A member may use
-- the folders of everyone who shares a brand with them. Takes text: folder names are untrusted.
create or replace function public.shares_brand_with(p_user text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user = auth.uid()::text or exists (
    select 1 from public.brand_members me join public.brand_members other on other.brand_id = me.brand_id
     where me.user_id = auth.uid() and other.user_id::text = p_user)
$$;

-- Called on sign-in: turn this user's pending invites into memberships. Returns how many
-- brands the user belongs to (0 = not invited anywhere).
create or replace function public.accept_brand_invites() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(coalesce(auth.email(), ''));
  v_count int;
begin
  if auth.uid() is null or v_email = '' then
    return 0;
  end if;
  insert into public.brand_members (brand_id, user_id, email, role)
  select i.brand_id, auth.uid(), v_email, i.role from public.brand_invites i
   where i.email = v_email and i.accepted_at is null
  on conflict (brand_id, user_id) do nothing;
  update public.brand_invites set accepted_at = now() where email = v_email and accepted_at is null;
  select count(*) into v_count from public.brand_members where user_id = auth.uid();
  return v_count;
end $$;

revoke all on function public.is_brand_member(uuid) from public, anon;
revoke all on function public.is_brand_owner(uuid) from public, anon;
revoke all on function public.can_access_brief(uuid) from public, anon;
revoke all on function public.shares_brand_with(text) from public, anon;
revoke all on function public.accept_brand_invites() from public, anon;
grant execute on function public.is_brand_member(uuid) to authenticated, service_role;
grant execute on function public.is_brand_owner(uuid) to authenticated, service_role;
grant execute on function public.can_access_brief(uuid) to authenticated, service_role;
grant execute on function public.shares_brand_with(text) to authenticated, service_role;
grant execute on function public.accept_brand_invites() to authenticated;

-- ---------------------------------------------------------------------------
-- Policies: from "rows I created" to "rows in a brand I belong to"
-- ---------------------------------------------------------------------------
alter table public.brand_members enable row level security;
alter table public.brand_invites enable row level security;

create policy brand_members_select on public.brand_members for select to authenticated
  using ((select public.is_brand_member(brand_id)));
create policy brand_members_delete on public.brand_members for delete to authenticated
  using ((select public.is_brand_owner(brand_id)) and user_id <> (select auth.uid()));
-- Memberships are created by the brand trigger and accept_brand_invites() only.

create policy brand_invites_select on public.brand_invites for select to authenticated
  using ((select public.is_brand_member(brand_id)));
create policy brand_invites_insert on public.brand_invites for insert to authenticated
  with check ((select public.is_brand_owner(brand_id)) and invited_by = (select auth.uid()));
create policy brand_invites_delete on public.brand_invites for delete to authenticated
  using ((select public.is_brand_owner(brand_id)));

grant select, delete on public.brand_members to authenticated;
grant select, insert, delete on public.brand_invites to authenticated;
grant select, insert, update, delete on public.brand_members, public.brand_invites to service_role;

drop policy brands_owner on public.brands;
create policy brands_select on public.brands for select to authenticated using ((select public.is_brand_member(id)));
create policy brands_insert on public.brands for insert to authenticated with check (owner_id = (select auth.uid()));
create policy brands_update on public.brands for update to authenticated
  using ((select public.is_brand_member(id))) with check ((select public.is_brand_member(id)));
create policy brands_delete on public.brands for delete to authenticated using ((select public.is_brand_owner(id)));

drop policy brand_assets_owner on public.brand_assets;
create policy brand_assets_member on public.brand_assets for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));

drop policy glossary_owner on public.glossary_terms;
create policy glossary_member on public.glossary_terms for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));

drop policy accounts_select on public.accounts;
drop policy accounts_update on public.accounts;
drop policy accounts_delete on public.accounts;
create policy accounts_select on public.accounts for select to authenticated using ((select public.is_brand_member(brand_id)));
create policy accounts_update on public.accounts for update to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
create policy accounts_delete on public.accounts for delete to authenticated using ((select public.is_brand_member(brand_id)));

drop policy briefs_owner on public.briefs;
create policy briefs_member on public.briefs for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));

drop policy variants_select on public.variants;
drop policy variants_update on public.variants;
drop policy variants_delete on public.variants;
create policy variants_select on public.variants for select to authenticated using ((select public.can_access_brief(brief_id)));
create policy variants_update on public.variants for update to authenticated
  using ((select public.can_access_brief(brief_id))) with check ((select public.can_access_brief(brief_id)));
create policy variants_delete on public.variants for delete to authenticated
  using ((select public.can_access_brief(brief_id)) and status not in ('publishing', 'published'));

drop policy playbooks_owner on public.playbooks;
create policy playbooks_member on public.playbooks for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));

drop policy media_select_own on storage.objects;
drop policy media_insert_own on storage.objects;
drop policy media_update_own on storage.objects;
drop policy media_delete_own on storage.objects;
create policy media_select_team on storage.objects for select to authenticated
  using (bucket_id = 'media' and public.shares_brand_with((storage.foldername(name))[1]));
-- New files always go into the uploader's own folder.
create policy media_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy media_update_team on storage.objects for update to authenticated
  using (bucket_id = 'media' and public.shares_brand_with((storage.foldername(name))[1]));
create policy media_delete_team on storage.objects for delete to authenticated
  using (bucket_id = 'media' and public.shares_brand_with((storage.foldername(name))[1]));
