-- A playbook whose topics come from audiences can be narrowed to one audience, or to one pain point.
--   all        = every active pain point of every active audience (as before)
--   audience   = every active pain point of audience_id
--   pain_point = only pain_point_id
-- The scope is kept apart from the ids on purpose: when the chosen audience or pain point is deleted
-- its id becomes null, and the playbook then writes nothing instead of falling back to everything.

-- Lets a playbook point only at pain points of its own workspace.
alter table public.pain_points add constraint pain_points_id_brand_key unique (id, brand_id);

alter table public.playbooks
  add column topic_scope text not null default 'all' check (topic_scope in ('all', 'audience', 'pain_point')),
  add column audience_id uuid,
  add column pain_point_id uuid,
  add constraint playbooks_audience_fkey foreign key (audience_id, brand_id)
    references public.audiences (id, brand_id) on delete set null (audience_id),
  add constraint playbooks_pain_point_fkey foreign key (pain_point_id, brand_id)
    references public.pain_points (id, brand_id) on delete set null (pain_point_id);
create index playbooks_audience_idx on public.playbooks (audience_id) where audience_id is not null;
create index playbooks_pain_point_idx on public.playbooks (pain_point_id) where pain_point_id is not null;
