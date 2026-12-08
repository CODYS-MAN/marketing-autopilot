-- Visual brand kit: real assets Claude builds slides from (logo, app icon, App Store badge, font,
-- screenshots, mockups, references, slide templates, icons), plus colors, typography and rules.
-- See packages/core/src/brandkit.ts.

-- Colors, typography, logo rules and imagery rules.
alter table public.brands add column visual jsonb not null default '{}'::jsonb check (jsonb_typeof(visual) = 'object');

-- ---------------------------------------------------------------------------
-- brand_assets: one row per asset; templates reference them as {{asset:<key>}}
-- ---------------------------------------------------------------------------
alter table public.brand_assets drop constraint if exists brand_assets_kind_check;
alter table public.brand_assets add constraint brand_assets_kind_check check (kind in (
  'logo', 'app_icon', 'app_store_badge', 'font', 'screenshot', 'mockup', 'reference', 'template', 'icon',
  'screen_recording', 'other'));
-- Slide templates may have no preview image.
alter table public.brand_assets alter column storage_path drop not null;
alter table public.brand_assets
  add column key text,
  add column mime text,
  add column meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  add column sort int not null default 0,
  add column updated_at timestamptz not null default now();
update public.brand_assets set key = replace(kind, '_', '-') || '-' || left(id::text, 8) where key is null;
alter table public.brand_assets alter column key set not null;
alter table public.brand_assets add constraint brand_assets_key_format check (key ~ '^[a-z0-9][a-z0-9-]{0,63}$');
alter table public.brand_assets add constraint brand_assets_brand_key unique (brand_id, key);
create trigger brand_assets_updated_at before update on public.brand_assets
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Storage: private bucket, files under "<brand id>/…", for members of that brand
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('brand-kit', 'brand-kit', false, 20 * 1024 * 1024,
        array['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml',
              'font/woff2', 'font/woff', 'font/ttf', 'font/otf', 'font/sfnt',
              'application/font-woff', 'application/x-font-ttf', 'application/x-font-otf', 'application/vnd.ms-opentype',
              'application/octet-stream'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Folder names are untrusted text: anything that isn't a brand id the user belongs to is refused.
create or replace function public.is_brand_member_folder(p_folder text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return public.is_brand_member(p_folder::uuid);
end $$;
revoke all on function public.is_brand_member_folder(text) from public, anon;
grant execute on function public.is_brand_member_folder(text) to authenticated, service_role;

create policy brand_kit_select on storage.objects for select to authenticated
  using (bucket_id = 'brand-kit' and public.is_brand_member_folder((storage.foldername(name))[1]));
create policy brand_kit_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'brand-kit' and public.is_brand_member_folder((storage.foldername(name))[1]));
create policy brand_kit_update on storage.objects for update to authenticated
  using (bucket_id = 'brand-kit' and public.is_brand_member_folder((storage.foldername(name))[1]));
create policy brand_kit_delete on storage.objects for delete to authenticated
  using (bucket_id = 'brand-kit' and public.is_brand_member_folder((storage.foldername(name))[1]));
