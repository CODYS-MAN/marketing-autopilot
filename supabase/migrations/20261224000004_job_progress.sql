-- The step a long job is on ({step, at, done, of}), so the dashboard can show a progress bar.
alter table public.jobs add column progress jsonb;
