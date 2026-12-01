-- Audiences and their pain points. A playbook can take its topics from them: each run writes a
-- set of candidate carousels for every active pain point (of an active audience).

-- ---------------------------------------------------------------------------
-- Audiences
-- ---------------------------------------------------------------------------
create table public.audiences (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands (id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  -- Who they are, in a sentence or two: age, situation, what they want.
  description text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, brand_id)
);
create index audiences_brand_idx on public.audiences (brand_id, created_at);
create trigger audiences_updated_at before update on public.audiences
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Pain points (the pain point always belongs to the same workspace as its audience)
-- ---------------------------------------------------------------------------
create table public.pain_points (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null,
  audience_id uuid not null,
  description text not null check (length(trim(description)) > 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (audience_id, brand_id) references public.audiences (id, brand_id) on delete cascade
);
create index pain_points_audience_idx on public.pain_points (audience_id, created_at);
create index pain_points_brand_idx on public.pain_points (brand_id);
create trigger pain_points_updated_at before update on public.pain_points
  for each row execute function public.set_updated_at();

alter table public.audiences enable row level security;
alter table public.pain_points enable row level security;
create policy audiences_member on public.audiences for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
create policy pain_points_member on public.pain_points for all to authenticated
  using ((select public.is_brand_member(brand_id))) with check ((select public.is_brand_member(brand_id)));
grant select, insert, update, delete on public.audiences, public.pain_points to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Playbooks: where the topics come from.
--   brief     = the playbook's own brief (one set of candidates per run)
--   audiences = one set of candidates per active pain point per run
-- ---------------------------------------------------------------------------
alter table public.playbooks
  add column topic_source text not null default 'brief' check (topic_source in ('brief', 'audiences'));

-- Candidate briefs written for a pain point remember it, so a pain point whose candidates still
-- wait for a pick is skipped, and the next set avoids repeating earlier angles.
alter table public.briefs
  add column pain_point_id uuid references public.pain_points (id) on delete set null;
create index briefs_pain_point_idx on public.briefs (pain_point_id, created_at desc) where pain_point_id is not null;
