-- mona. — initial schema (PostgreSQL 15+, Supabase compatible, also runs on PGlite for local mode/tests)
--
-- Two families of tables:
--   * PUBLIC SHARED DATA (market data, filings, facts, news, macro): written only by the ingestion
--     service, readable by everyone (anon + authenticated). Never contains personal data.
--   * PRIVATE DATA (profiles, watchlists, portfolio, documents, notes, AI answers, alerts…): every row
--     carries user_id and is protected by Row Level Security: a user can only see/modify rows where
--     user_id = auth.uid(). The backend runs private queries with `set local role authenticated` and the
--     verified user id in request.jwt.claims, so the DATABASE enforces isolation, not the frontend.
--
-- The script is idempotent and safe to re-run.

-- ───────────────────────── Supabase compatibility shims (no-ops on Supabase) ─────────────────────────
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists auth;
do $$ begin
  if to_regprocedure('auth.uid()') is null then
    execute $f$create function auth.uid() returns uuid language sql stable as
      'select nullif(nullif(current_setting(''request.jwt.claims'', true), '''')::json->>''sub'', '''')::uuid'$f$;
  end if;
end $$;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;

-- ───────────────────────── PUBLIC SHARED DATA ─────────────────────────

create table if not exists ticker_directory (
  ticker text primary key,
  cik text not null,
  name text not null,
  exchange text
);
create index if not exists idx_tickerdir_cik on ticker_directory(cik);
create index if not exists idx_tickerdir_name on ticker_directory(lower(name));

create table if not exists companies (
  id integer generated always as identity primary key,
  cik text not null unique,
  ticker text not null,
  name text not null,
  exchange text,
  sic text,
  sic_description text,
  country text,
  state_of_incorporation text,
  fiscal_year_end text,
  taxonomy text,
  reporting_currency text,
  website text,
  facts_retrieved_at timestamptz,
  filings_retrieved_at timestamptz,
  previous_tickers jsonb not null default '[]',
  created_at timestamptz not null default now()
);
create index if not exists idx_companies_ticker on companies(ticker);

-- Raw XBRL facts exactly as published (one row per reported value)
create table if not exists facts (
  id integer generated always as identity primary key,
  company_id integer not null references companies(id) on delete cascade,
  taxonomy text not null,
  concept text not null,
  label text,
  unit text not null,
  value double precision not null,
  period_start date,
  period_end date not null,
  fy integer,
  fp text,
  form text,
  accession text not null,
  filed date not null,
  frame text
);
create index if not exists idx_facts_company_concept on facts(company_id, concept);

create table if not exists filings (
  accession text primary key,
  company_id integer not null references companies(id) on delete cascade,
  form text not null,
  filing_date date not null,
  report_date date,
  primary_document text,
  description text,
  items text,
  url text not null
);
create index if not exists idx_filings_company on filings(company_id, filing_date desc);

-- Latest market observation per instrument + short history. Status = verification status.
create table if not exists market_quotes (
  symbol text primary key,
  provider text not null,
  name text not null,
  category text not null,
  currency text,
  value double precision,
  prev_close double precision,
  change double precision,
  change_pct double precision,
  as_of timestamptz,
  retrieved_at timestamptz not null,
  latency text not null,
  latency_note text,
  source_url text,
  spark jsonb,
  verification text not null default 'secondary',
  verification_note text
);

create table if not exists macro_series (
  series_id text primary key,
  provider text not null,
  title text not null,
  units text not null,
  frequency text not null,
  category text not null,
  source_url text not null,
  transform text,
  retrieved_at timestamptz,
  verification text not null default 'primary',
  verification_note text
);
create table if not exists macro_observations (
  series_id text not null references macro_series(series_id) on delete cascade,
  date date not null,
  value double precision not null,
  primary key (series_id, date)
);

-- News: one row per article as provided by the feed (headline, link, feed excerpt). No full text.
create table if not exists news_articles (
  id text primary key,                  -- content hash
  feed_id text not null,
  source text not null,
  publisher text,
  kind text not null,                   -- official | media
  title text not null,
  url text not null,
  summary text,
  author text,
  language text,
  published_at timestamptz,
  fetched_at timestamptz not null,
  categories jsonb not null default '[]',
  companies jsonb not null default '[]',
  story_id text
);
create index if not exists idx_news_published on news_articles(published_at desc);
create index if not exists idx_news_story on news_articles(story_id);

create table if not exists news_stories (
  id text primary key,
  headline text not null,
  headline_article_id text,
  first_seen_at timestamptz,
  latest_at timestamptz,
  categories jsonb not null default '[]',
  companies jsonb not null default '[]',
  source_count integer not null default 1,
  score double precision,
  score_components jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists idx_stories_latest on news_stories(latest_at desc);

create table if not exists feed_state (
  feed_id text primary key,
  etag text,
  last_modified text,
  last_status integer,
  last_ok_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);

-- Screener universe computed from SEC XBRL frames
create table if not exists screener_records (
  cik text primary key,
  ticker text,
  name text,
  record jsonb not null,
  computed_at timestamptz not null
);

-- Data verification log: every check run on ingested data (schema, units, dates, outliers, cross-source…)
create table if not exists data_checks (
  id integer generated always as identity primary key,
  domain text not null,                 -- market | macro | fundamentals | news | screener
  subject text not null,                -- symbol / series / cik / concept
  check_type text not null,             -- schema | unit | date | duplicate | missing | accounting | outlier | cross_source | split | ticker_change | stale
  status text not null,                 -- pass | warn | fail
  message text not null,
  details jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_checks_subject on data_checks(domain, subject, created_at desc);

-- Raw payload digests for traceability (payload kept briefly, digest kept)
create table if not exists raw_ingest (
  id integer generated always as identity primary key,
  provider text not null,
  url text not null,
  sha256 text not null,
  bytes integer not null,
  payload text,
  fetched_at timestamptz not null default now()
);
create index if not exists idx_raw_ingest on raw_ingest(provider, fetched_at desc);

create table if not exists sync_runs (
  id integer generated always as identity primary key,
  job text not null,
  provider text not null,
  trigger text not null default 'schedule',   -- schedule | manual | read
  status text not null,                      -- running | ok | partial | error | skipped
  started_at timestamptz not null,
  finished_at timestamptz,
  items integer default 0,
  rejected integer default 0,
  message text,
  checkpoint jsonb
);
create index if not exists idx_sync_runs on sync_runs(job, started_at desc);

-- API calls per provider per day (quota accounting)
create table if not exists provider_usage (
  provider text not null,
  day date not null,
  calls integer not null default 0,
  errors integer not null default 0,
  primary key (provider, day)
);

-- ───────────────────────── PRIVATE DATA (RLS) ─────────────────────────

create table if not exists profiles (
  id uuid primary key,
  email text,
  display_name text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  prev_seen_at timestamptz
);

-- Local mode only (no Supabase): password credentials. Never readable through RLS.
create table if not exists local_credentials (
  user_id uuid primary key references profiles(id) on delete cascade,
  email text not null unique,
  password_hash text not null
);
create table if not exists local_sessions (
  id text primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists user_settings (
  user_id uuid not null references profiles(id) on delete cascade,
  key text not null,
  value jsonb not null,
  primary key (user_id, key)
);

create table if not exists watchlist_items (
  id integer generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  company_id integer not null references companies(id) on delete cascade,
  thesis_group text not null default 'Général',
  note text,
  added_at timestamptz not null default now(),
  unique (user_id, company_id)
);

create table if not exists alert_rules (
  id integer generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  company_id integer references companies(id) on delete cascade,
  kind text not null,
  params jsonb not null default '{}',
  channel text not null default 'in_app',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists alert_events (
  id integer generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  rule_id integer references alert_rules(id) on delete set null,
  company_id integer references companies(id) on delete cascade,
  kind text not null,
  title text not null,
  body text,
  source_url text,
  dedupe_key text,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (user_id, dedupe_key)
);

create table if not exists journal_entries (
  id integer generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  company_id integer references companies(id) on delete set null,
  kind text not null,
  title text not null,
  body text not null default '',
  status text not null default 'open',
  review_at date,
  attachments jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_journal_user on journal_entries(user_id, company_id);

create table if not exists documents (
  id integer generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  filename text not null,
  mime text not null,
  ext text not null,
  size integer not null,
  sha256 text not null,
  storage_path text not null,
  storage text not null default 'server',    -- server (private bucket / local disk)
  source_url text,
  status text not null,
  stage text,
  error text,
  doc_type text,
  doc_type_confidence double precision,
  issuer text,
  company_id integer references companies(id) on delete set null,
  fiscal_year integer,
  period_label text,
  period_end text,
  currency text,
  units text,
  language text,
  page_count integer,
  text_chars integer,
  folder text not null default 'Bibliothèque',
  tags jsonb not null default '[]',
  summary jsonb,
  metrics jsonb,
  risks jsonb,
  warnings jsonb not null default '[]',
  duplicate_of integer references documents(id) on delete set null,
  previous_version_id integer references documents(id) on delete set null,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists idx_documents_user on documents(user_id, created_at desc);
create index if not exists idx_documents_status on documents(status);

create table if not exists document_pages (
  document_id integer not null references documents(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  page integer not null,
  label text,
  text text not null,
  primary key (document_id, page)
);
create table if not exists document_tables (
  id integer generated always as identity primary key,
  document_id integer not null references documents(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  page integer not null,
  name text,
  rows jsonb not null
);
create table if not exists document_chunks (
  id integer generated always as identity primary key,
  document_id integer not null references documents(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  page integer not null,
  ord integer not null,
  char_start integer not null,
  char_end integer not null,
  text text not null,
  search_text text not null,
  tsv tsvector generated always as (to_tsvector('simple', search_text)) stored
);
create index if not exists idx_chunks_doc on document_chunks(document_id, page);
create index if not exists idx_chunks_tsv on document_chunks using gin(tsv);

create table if not exists ai_answers (
  id integer generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  question text not null,
  scope jsonb not null,
  mode text not null,
  answer jsonb not null,
  verification jsonb,
  created_at timestamptz not null default now()
);

create table if not exists search_history (
  id integer generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  query text not null,
  kind text not null default 'global',
  created_at timestamptz not null default now()
);

create table if not exists saved_articles (
  user_id uuid not null references profiles(id) on delete cascade,
  article_id text not null references news_articles(id) on delete cascade,
  note text,
  saved_at timestamptz not null default now(),
  primary key (user_id, article_id)
);

create table if not exists portfolio_transactions (
  id integer generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  ticker text not null,
  type text not null check (type in ('buy','sell','dividend','split','deposit','withdrawal','fee')),
  date date not null,
  quantity double precision,
  price double precision,
  currency text not null,
  fees double precision not null default 0,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists idx_ptx_user on portfolio_transactions(user_id, date);

create table if not exists simulations (
  id integer generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  title text not null,
  kind text not null,
  inputs jsonb not null,
  outputs jsonb,
  created_at timestamptz not null default now()
);

-- ───────────────────────── Row Level Security ─────────────────────────
do $$
declare t text;
begin
  -- public tables: readable by everyone, writable only by the service (table owner / service_role)
  foreach t in array array['ticker_directory','companies','facts','filings','market_quotes','macro_series','macro_observations',
                           'news_articles','news_stories','screener_records','data_checks','sync_runs','provider_usage','feed_state'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists public_read on %I', t);
    execute format('create policy public_read on %I for select to anon, authenticated using (true)', t);
    execute format('grant select on %I to anon, authenticated', t);
  end loop;

  -- private tables keyed by user_id
  foreach t in array array['user_settings','watchlist_items','alert_rules','alert_events','journal_entries','documents',
                           'document_pages','document_tables','document_chunks','ai_answers','search_history','saved_articles',
                           'portfolio_transactions','simulations'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
  end loop;

  alter table profiles enable row level security;
  drop policy if exists own_profile on profiles;
  create policy own_profile on profiles for all to authenticated using (id = auth.uid()) with check (id = auth.uid());
  grant select, insert, update, delete on profiles to authenticated;

  -- credentials and local sessions: RLS on, no policy at all => invisible to anon/authenticated
  alter table local_credentials enable row level security;
  alter table local_sessions enable row level security;
  alter table raw_ingest enable row level security;
end $$;

grant usage, select on all sequences in schema public to authenticated;

-- ───────────────────────── Supabase-only: link to auth.users and private storage bucket ─────────────────────────
do $$ begin
  if to_regclass('auth.users') is not null then
    if not exists (select 1 from pg_constraint where conname = 'profiles_id_fkey') then
      alter table profiles add constraint profiles_id_fkey foreign key (id) references auth.users(id) on delete cascade;
    end if;
  end if;
end $$;

do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('documents', 'documents', false)
      on conflict (id) do update set public = false;
    -- objects are stored under "<user uuid>/<sha256>.<ext>": the first path segment must be the caller's id
    drop policy if exists "documents_owner_select" on storage.objects;
    drop policy if exists "documents_owner_insert" on storage.objects;
    drop policy if exists "documents_owner_delete" on storage.objects;
    create policy "documents_owner_select" on storage.objects for select to authenticated
      using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);
    create policy "documents_owner_insert" on storage.objects for insert to authenticated
      with check (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);
    create policy "documents_owner_delete" on storage.objects for delete to authenticated
      using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);
  end if;
end $$;
