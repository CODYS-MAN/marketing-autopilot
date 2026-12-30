-- Interests from Meta's own list that a list of ads was started with (see packages/core/src/ad-plan/interests.ts).
-- [{ id, name, low, high, off? }]: off means that a person unticked it.
alter table public.ad_plans add column interests jsonb not null default '[]'::jsonb
  check (jsonb_typeof(interests) = 'array' and jsonb_array_length(interests) <= 10);
grant insert (interests), update (interests) on public.ad_plans to authenticated;
