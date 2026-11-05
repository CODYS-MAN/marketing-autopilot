-- Explicit Data API grants. Newer Supabase projects no longer grant table
-- privileges to anon/authenticated/service_role by default, so every table the
-- dashboard or worker touches is granted here. RLS still limits rows to the owner;
-- these grants decide which operations each role can attempt at all.
-- anon gets nothing.

-- Worker, OAuth callback (bypasses RLS).
grant usage on schema public to service_role, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Dashboard user.
grant select, insert, update, delete on public.brands, public.brand_assets, public.glossary_terms, public.briefs to authenticated;
grant select, update, delete on public.accounts, public.variants to authenticated; -- created server-side only
grant select, insert on public.jobs, public.audit_log to authenticated;
grant usage, select on sequence public.jobs_id_seq, public.audit_log_id_seq to authenticated;

-- Called from the variants trigger, which runs as the invoking role.
grant execute on function public.variant_transition_allowed(public.variant_status, public.variant_status) to authenticated, service_role;
