-- Internal migration ledger: no client access. The migrator connects as the
-- table owner, which bypasses RLS; anon/authenticated get nothing.
alter table if exists public.mona_migrations enable row level security;
revoke all on table public.mona_migrations from anon, authenticated;
