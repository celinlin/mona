-- European listed issuers whose annual reports are published in the ESEF format (XBRL International registry,
-- filings.xbrl.org). Public reference data: readable by everyone, written only by the backend.
create table if not exists eu_issuers (
  lei text primary key,
  name text not null,
  country text,
  ticker text,
  isin text,
  exchange text,
  latest_period date,
  filings_count integer not null default 0,
  ticker_checked_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists idx_eu_issuers_name on eu_issuers(lower(name));
create index if not exists idx_eu_issuers_ticker on eu_issuers(ticker);

alter table companies add column if not exists source text not null default 'sec';
alter table companies add column if not exists lei text;

alter table eu_issuers enable row level security;
drop policy if exists eu_issuers_read on eu_issuers;
create policy eu_issuers_read on eu_issuers for select to anon, authenticated using (true);
grant select on eu_issuers to anon, authenticated;
