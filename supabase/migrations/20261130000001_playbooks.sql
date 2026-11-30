-- Carousel playbooks: a system prompt + a reference carousel → a slide template Claude builds
-- (approved once by the user) → daily candidate carousels generated in that style.

-- ---------------------------------------------------------------------------
-- Playbooks
-- ---------------------------------------------------------------------------
create table public.playbooks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  brand_id uuid not null references public.brands (id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  format text not null default 'carousel' check (format in ('carousel')),
  -- The user's system prompt for this format: audience, themes, tone, what a good post looks like.
  prompt text not null default '',
  -- Reference slides, in order: [{ "path": "<uid>/playbooks/<id>/ref/01.png", "mime": "image/png" }]
  reference_media jsonb not null default '[]'::jsonb check (jsonb_typeof(reference_media) = 'array'),
  target_account_ids uuid[] not null default '{}',
  candidates_per_run int not null default 2 check (candidates_per_run between 1 and 4),
  -- Runs at run_time (HH:MM, in `timezone`) on run_days (0=Sun..6=Sat).
  run_days int[] not null default '{0,1,2,3,4,5,6}',
  run_time text not null default '07:00' check (run_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone text not null default 'UTC',
  active boolean not null default false,
  -- Slide template built by the worker (see packages/core/src/playbook.ts → CarouselTemplate).
  template jsonb,
  template_status text not null default 'none'
    check (template_status in ('none', 'building', 'ready', 'approved', 'failed')),
  template_error text,
  -- Reviewer feedback for the next template build.
  template_note text,
  -- Sample renders of the current template: [{ "path": ..., "mime": "image/jpeg" }]
  template_sample jsonb not null default '[]'::jsonb check (jsonb_typeof(template_sample) = 'array'),
  -- Local date (in `timezone`) of the last scheduled run, so each day runs once.
  last_run_on date,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index playbooks_owner_idx on public.playbooks (owner_id);
create trigger playbooks_updated_at before update on public.playbooks
  for each row execute function public.set_updated_at();

-- The dashboard edits settings and moves the template status (request a build, approve it);
-- the template itself, its samples and the run bookkeeping belong to the worker.
create or replace function public.playbooks_protect_worker_fields() returns trigger
language plpgsql as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon') then
    if new.template is distinct from old.template
       or new.template_sample is distinct from old.template_sample
       or new.template_error is distinct from old.template_error
       or new.last_run_on is distinct from old.last_run_on
       or new.last_error is distinct from old.last_error then
      raise exception 'template and run fields are managed by the worker';
    end if;
    if new.template_status is distinct from old.template_status
       and not (
         (new.template_status = 'building' and old.template_status <> 'building')
         or (new.template_status = 'approved' and old.template_status = 'ready')
         or (new.template_status = 'ready' and old.template_status = 'approved')
       ) then
      raise exception 'illegal template status change % -> %', old.template_status, new.template_status;
    end if;
  end if;
  return new;
end $$;
create trigger playbooks_protect_worker_fields before update on public.playbooks
  for each row execute function public.playbooks_protect_worker_fields();

alter table public.playbooks enable row level security;
create policy playbooks_owner on public.playbooks for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid())
    and exists (select 1 from public.brands b where b.id = brand_id and b.owner_id = (select auth.uid())));
grant select, insert, update, delete on public.playbooks to authenticated;
grant select, insert, update, delete on public.playbooks to service_role;

-- ---------------------------------------------------------------------------
-- Briefs made by a playbook: each candidate carousel is one brief; the candidates of one
-- run share candidate_group. Slides are rendered per locale.
-- ---------------------------------------------------------------------------
alter table public.briefs drop constraint briefs_mode_check;
alter table public.briefs add constraint briefs_mode_check check (mode in ('upload', 'playbook'));
alter table public.briefs
  add column playbook_id uuid references public.playbooks (id) on delete set null,
  add column candidate_group uuid,
  -- English master slide content: [{ "layout": "hook", "fields": [{ "name": "headline", "value": "…" }] }]
  add column slides jsonb,
  -- Rendered slides per locale: { "es-ES": [{ "path": …, "mime": "image/jpeg", "kind": "image" }] }
  add column locale_media jsonb not null default '{}'::jsonb check (jsonb_typeof(locale_media) = 'object');
create index briefs_playbook_idx on public.briefs (playbook_id, created_at desc) where playbook_id is not null;
create index briefs_candidate_group_idx on public.briefs (candidate_group) where candidate_group is not null;

-- ---------------------------------------------------------------------------
-- Jobs: template builds, candidate generation, and the scheduler tick.
-- ---------------------------------------------------------------------------
alter table public.jobs drop constraint jobs_type_check;
alter table public.jobs add constraint jobs_type_check check (type in (
  'generate_captions', 'regenerate_variant', 'publish_variant', 'refresh_ig_tokens',
  'build_template', 'generate_playbook_posts', 'run_playbooks'));

drop policy jobs_insert on public.jobs;
create policy jobs_insert on public.jobs for insert to authenticated
  with check (owner_id = (select auth.uid())
    and type in ('generate_captions', 'regenerate_variant', 'build_template', 'generate_playbook_posts'));

-- Every 15 minutes: the worker checks which playbooks are due and starts their runs.
select cron.schedule(
  'run-playbooks',
  '*/15 * * * *',
  $$ insert into public.jobs (owner_id, type, payload, dedupe_key, max_attempts)
     values (null, 'run_playbooks', '{}'::jsonb, 'run_playbooks', 2)
     on conflict do nothing $$
);

-- ---------------------------------------------------------------------------
-- Storage: reference slides may be PNG or WebP (rendered and published slides stay JPEG).
-- ---------------------------------------------------------------------------
update storage.buckets
   set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime']
 where id = 'media';
