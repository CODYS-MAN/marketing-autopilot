-- Where a playbook's slide template gets its look:
--   reference = copy an uploaded carousel (as before)
--   brand_kit = Claude designs it from the brand kit and a high-level design prompt
alter table public.playbooks
  add column look_source text not null default 'reference' check (look_source in ('reference', 'brand_kit')),
  add column design_prompt text not null default '',
  -- What the current template was built from; set by the worker. Null on templates from before this.
  add column template_look text check (template_look in ('reference', 'brand_kit'));

create or replace function public.playbooks_protect_worker_fields() returns trigger
language plpgsql as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon') then
    if new.template is distinct from old.template
       or new.template_look is distinct from old.template_look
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
