-- TikTok "Send as draft": the worker uploads the post to the creator's TikTok inbox and a person
-- finishes it in the TikTok app. The choice is variants.platform_options.mode ('direct' | 'draft').
--
-- A sent draft stays in `publishing` with draft_sent_at set ("in TikTok inbox") until TikTok reports
-- it posted, or a person says whether they posted it.
alter table public.variants add column draft_sent_at timestamptz;

-- Like the other publish results, only the server may set it.
create or replace function public.variants_protect_draft_sent_at() returns trigger
language plpgsql as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon')
     and new.draft_sent_at is distinct from old.draft_sent_at then
    raise exception 'publish result fields are managed by the publisher';
  end if;
  return new;
end $$;
create trigger variants_protect_draft_sent_at before update on public.variants
  for each row execute function public.variants_protect_draft_sent_at();
