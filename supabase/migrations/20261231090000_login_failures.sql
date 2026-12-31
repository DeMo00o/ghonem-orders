-- Failed logins of the GG dashboard, so password guessing is limited across all server instances. Written only by orders-api.
create table if not exists public.login_failures (
  id bigint generated always as identity primary key,
  caller text not null check (length(caller) <= 64), -- keyed hash of the address, not the address
  at timestamptz not null default now()
);
create index if not exists login_failures_at on public.login_failures (at);
alter table public.login_failures enable row level security;
revoke all on public.login_failures from anon, authenticated;

-- Row Level Security already blocks the public key on these. Removing the unused grants means one RLS mistake can't expose them.
revoke all on public.monthly_expenses, public.wholesale_invoices, public.wholesale_products from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
