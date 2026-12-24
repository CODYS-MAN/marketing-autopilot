-- Videos are deleted from storage once every post that uses them is published (or rejected).
-- The posts themselves stay, with their captions, links, covers and stats.
alter table public.briefs add column videos_deleted_at timestamptz;

-- A rejected post can normally be revived; without its video there is nothing left to publish.
create or replace function public.variants_need_video() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'rejected' and new.status <> 'rejected'
     and new.media @> '[{"kind": "video"}]'::jsonb
     and exists (select 1 from public.briefs b where b.id = new.brief_id and b.videos_deleted_at is not null) then
    raise exception 'The video was deleted after its other posts were published. Upload it again to post it.';
  end if;
  return new;
end $$;
revoke all on function public.variants_need_video() from public, anon, authenticated;
create trigger variants_need_video before update of status on public.variants
  for each row execute function public.variants_need_video();
