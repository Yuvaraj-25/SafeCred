-- FinMatrix: user profiles + CIBIL requests.
-- Paste this whole file into Supabase -> SQL Editor -> New query -> Run.
-- It is safe to run more than once.
--
-- Security model
--   * Row Level Security is ON for both tables.
--   * The website never writes to these tables. Only FinMatrix's server code does, using the
--     service_role key (which bypasses RLS) kept in Vercel as SUPABASE_SERVICE_ROLE_KEY.
--   * A logged-in user may READ only their own profile row. Nobody but the owner (dashboard /
--     service role) can read cibil_requests, so follow-up notes are never shown to customers.
--   * PAN is stored only encrypted (AES-256-GCM, done on the server before it reaches Supabase),
--     plus a masked copy (ABCDE****F) and a keyed one-way hash for lookups.

-- ---------- profiles: one row per login ----------
create table if not exists public.profiles (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  role         text not null default 'customer' check (role in ('customer', 'agent')),  -- self-declared at sign-up; never use for authorization
  full_name    text check (char_length(full_name) <= 80),
  mobile       text check (mobile ~ '^[6-9][0-9]{9}$'),
  email        text check (char_length(email) <= 254),
  city         text check (char_length(city) <= 60),
  language     text check (char_length(language) <= 10),
  employment   text check (char_length(employment) <= 40),
  timeline     text check (char_length(timeline) <= 20),
  interests    text[] not null default '{}',
  best_time    text check (char_length(best_time) <= 20),
  contact_via  text check (char_length(contact_via) <= 20),
  details      jsonb not null default '{}'::jsonb,   -- any other onboarding answers (agent fields etc.)
  onboarded    boolean not null default false,
  last_active_at timestamptz not null default now(),  -- refreshed when the user uses the site (for 2-year retention)
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ---------- cibil_requests: every CIBIL form submission (paid or not, logged in or guest) ----------
create table if not exists public.cibil_requests (
  id                   bigint generated always as identity primary key,
  order_id             text not null unique check (order_id ~ '^cm_[a-f0-9]{24}$'),
  user_id              uuid references auth.users (id) on delete cascade,   -- empty for guests
  name                 text not null check (char_length(name) between 3 and 80),
  mobile               text not null check (mobile ~ '^[6-9][0-9]{9}$'),
  gender               text check (gender in ('male', 'female')),
  pan_encrypted        text not null check (pan_encrypted like 'v1.%'),
  pan_masked           text not null check (pan_masked ~ '^[A-Z]{5}\*{4}[A-Z]$'),
  pan_hash             text not null check (pan_hash ~ '^[a-f0-9]{64}$'),
  bureau               text not null check (bureau in ('crif', 'transunion', 'both')),
  amount               integer not null check (amount > 0),
  payment_status       text not null default 'CREATED'
                         check (payment_status in ('CREATED', 'CREATE_FAILED', 'PAID', 'EXPIRED', 'REFUND_PENDING', 'REFUNDED', 'REVIEW')),
  report_ready         boolean not null default false,
  consent_at           timestamptz not null,
  followup_consent     boolean not null default false,
  followup_consent_at  timestamptz,
  followup_status      text not null default 'new'
                         check (followup_status in ('new', 'called', 'interested', 'not_interested', 'converted')),
  followup_note        text check (char_length(followup_note) <= 2000),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

-- (for databases created by an earlier version of this file)
alter table public.profiles add column if not exists last_active_at timestamptz not null default now();

create index if not exists cibil_requests_user_idx      on public.cibil_requests (user_id);
create index if not exists cibil_requests_created_idx   on public.cibil_requests (created_at);
create index if not exists cibil_requests_pan_hash_idx  on public.cibil_requests (pan_hash);
create index if not exists cibil_requests_followup_idx  on public.cibil_requests (followup_consent, followup_status);

-- keep updated_at current
create or replace function public.fm_touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.fm_touch_updated_at();
drop trigger if exists cibil_requests_touch on public.cibil_requests;
create trigger cibil_requests_touch before update on public.cibil_requests
  for each row execute function public.fm_touch_updated_at();

-- ---------- Row Level Security ----------
alter table public.profiles enable row level security;
alter table public.cibil_requests enable row level security;

-- browsers (anon / logged-in) get no write access at all; reads only through the policy below
revoke all on public.profiles from anon, authenticated;
revoke all on public.cibil_requests from anon, authenticated;
revoke all on sequence public.cibil_requests_id_seq from anon, authenticated;
revoke all on function public.fm_touch_updated_at() from public, anon, authenticated;
grant select on public.profiles to authenticated;

drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles
  for select to authenticated using ((select auth.uid()) = user_id);
-- (no policies on cibil_requests: only the service role / dashboard can read or write it)

-- ---------- 2-year retention ----------
-- Deletes CIBIL requests older than 2 years, and accounts (with their profile and CIBIL rows) not
-- used for 2 years: no sign-in AND no site activity (profiles.last_active_at, refreshed at most daily
-- while the user is logged in - Supabase does not update last_sign_in_at for long-lived sessions).
-- Called once a day by FinMatrix's server cron (/api/cron/retention).
create or replace function public.fm_purge_expired()
returns json
language plpgsql security definer set search_path = '' as $$
declare
  cutoff timestamptz := now() - interval '2 years';
  n_requests integer;
  n_users integer;
begin
  delete from public.cibil_requests where created_at < cutoff;
  get diagnostics n_requests = row_count;
  delete from auth.users u
   where greatest(coalesce(u.last_sign_in_at, u.created_at),
                  coalesce((select p.last_active_at from public.profiles p where p.user_id = u.id), u.created_at)) < cutoff;
  get diagnostics n_users = row_count;
  return json_build_object('requests_deleted', n_requests, 'accounts_deleted', n_users);
end $$;

revoke all on function public.fm_purge_expired() from public, anon, authenticated;
grant execute on function public.fm_purge_expired() to service_role;

-- ---------- who a CIBIL report is for (added later; safe to run more than once) ----------
-- consent_for: 'self' = buyer checks their own credit; 'client' = a DSA / connector orders for a customer and
--              declared that customer's consent on the form (such orders need a login).
-- ordered_by:  the logged-in account that placed the order (empty for guests). Kept even if the account is
--              later deleted, so the consent record stays traceable.
alter table public.cibil_requests add column if not exists consent_for text not null default 'self';
alter table public.cibil_requests add column if not exists ordered_by uuid references auth.users (id) on delete set null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'cibil_requests_consent_for_check') then
    alter table public.cibil_requests add constraint cibil_requests_consent_for_check check (consent_for in ('self', 'client'));
  end if;
end $$;
create index if not exists cibil_requests_consent_for_idx on public.cibil_requests (consent_for, created_at);

-- ---------- the report's score, so "My Orders" can show it after the bureau's PDF link expires (safe to re-run) ----------
-- report_scores:     {"crif": 742} / {"transunion": 738} / {"crif": 742, "transunion": 738}; a score is null when the
--                    bureau has no score (thin credit history). Never the PDF link or any report detail.
-- report_fetched_at: when the bureau returned the report.
-- Customers read their own rows only through FinMatrix's server (/api/account/orders), never directly.
alter table public.cibil_requests add column if not exists report_scores jsonb;
alter table public.cibil_requests add column if not exists report_fetched_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'cibil_requests_report_scores_check') then
    alter table public.cibil_requests add constraint cibil_requests_report_scores_check
      check (report_scores is null or (jsonb_typeof(report_scores) = 'object' and octet_length(report_scores::text) <= 200));
  end if;
end $$;

-- ---------- Razorpay's order id, shown to customers as their Order ID (safe to re-run) ----------
-- gateway_order_id: Razorpay's order number (order_…), searchable in the Razorpay dashboard. Empty for orders paid
--                   through Cashfree, whose order id is order_id itself. order_id stays the row's key: it links the
--                   payment, status, scores and refunds, and is never shown to customers for Razorpay orders.
alter table public.cibil_requests add column if not exists gateway_order_id text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'cibil_requests_gateway_order_id_check') then
    alter table public.cibil_requests add constraint cibil_requests_gateway_order_id_check
      check (gateway_order_id is null or gateway_order_id ~ '^order_[A-Za-z0-9]{6,40}$');
  end if;
end $$;
create index if not exists cibil_requests_gateway_order_id_idx on public.cibil_requests (gateway_order_id);
