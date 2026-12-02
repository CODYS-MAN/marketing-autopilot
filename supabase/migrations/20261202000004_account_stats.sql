-- Audience stats per Instagram account, one row per account per sync (the sync_post_stats job).
-- Instagram has no location data for the views of a post or an account. What it has: the account's
-- views by followers/non-followers and by format, and the countries and cities of the people it
-- reached, of those who engage with it and of its followers (only once there are enough of them).
create table public.account_stats (
  id bigint generated always as identity primary key,
  brand_id uuid not null references public.brands (id) on delete cascade,
  account_id uuid not null references public.accounts (id) on delete cascade,
  fetched_at timestamptz not null default now(),
  followers integer,
  -- [{ days, total, rows: [{ follow, format, value }] }] for the last 7 and 30 days
  views jsonb not null default '[]'::jsonb check (jsonb_typeof(views) = 'array'),
  -- { reached: { country, city }, engaged: { country, city }, followers: { country, city } },
  -- each [{ key, value }];
  -- [] = Instagram has too little data, null = it didn't answer
  audience jsonb not null default '{}'::jsonb check (jsonb_typeof(audience) = 'object')
);
create index account_stats_account_idx on public.account_stats (account_id, fetched_at desc);
create index account_stats_brand_idx on public.account_stats (brand_id, fetched_at desc);

alter table public.account_stats enable row level security;
-- Members read their workspace's stats; only the worker (service role) writes them.
create policy account_stats_select on public.account_stats for select to authenticated
  using ((select public.is_brand_member(brand_id)));
grant select on public.account_stats to authenticated;
grant select, insert, update, delete on public.account_stats to service_role;

-- The latest reading of every account. security_invoker: the reader's RLS applies.
create view public.account_stats_latest with (security_invoker = true) as
  select distinct on (account_id) *
    from public.account_stats
   order by account_id, fetched_at desc;
grant select on public.account_stats_latest to authenticated, service_role;
