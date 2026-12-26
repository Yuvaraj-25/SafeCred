-- SafeCred: refer a friend (referral codes, referrals, wallet).
-- Paste this whole file into Supabase -> SQL Editor -> New query -> Run. It is safe to run more than once.
-- It only ADDS tables, columns and functions; nothing that exists today is changed or removed.
-- The website keeps working without this file: the referral feature stays off until REFERRALS_ENABLED=1 is set in Vercel.
--
-- The rules (all checked on the server, never in the browser)
--   * A logged-in customer gets a referral code after their first paid report.
--   * A friend who uses the code gets Rs 50 off their FIRST report (one per PAN and mobile number, own code not allowed).
--   * When the friend's report is paid AND delivered, the code's owner gets Rs 50 in their SafeCred wallet.
--     At most 10 rewards per owner per calendar month (India time). A refunded or failed order earns nothing.
--   * Wallet money can only be used on SafeCred reports (at most Rs 50 per report). It cannot be withdrawn.
--
-- Security model (same as 001): Row Level Security is ON, browsers get no access at all; only SafeCred's server code
-- reads and writes, with the service_role key. Every balance change goes through the functions below, which lock per
-- account so two requests at the same moment can never spend the same rupees twice.

-- ---------- referral_codes: one code per account ----------
create table if not exists public.referral_codes (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  code        text not null unique check (code ~ '^SC[A-HJ-NP-Z2-9]{6}$'),  -- e.g. SCK7M2QX (no 0/O/1/I to avoid mix-ups)
  created_at  timestamptz not null default now()
);

-- ---------- referrals: one row per friend's order that used a code and was delivered ----------
-- status: rewarded  = the code's owner got the reward
--         capped    = the owner had already reached the monthly limit (the friend still got the discount)
--         duplicate = this PAN or mobile number was already rewarded once (no second reward)
--         self      = the owner used their own code from the same account (no reward)
create table if not exists public.referrals (
  id                  bigint generated always as identity primary key,
  order_id            text not null unique check (order_id ~ '^cm_[a-f0-9]{24}$'),
  referrer_id         uuid references auth.users (id) on delete set null,
  code                text not null check (code ~ '^SC[A-HJ-NP-Z2-9]{6}$'),
  referee_user_id     uuid references auth.users (id) on delete set null,          -- empty when the friend ordered as a guest
  referee_pan_hash    text not null check (referee_pan_hash ~ '^[a-f0-9]{64}$'),   -- keyed one-way hash, never the PAN
  referee_phone_hash  text not null check (referee_phone_hash ~ '^[a-f0-9]{64}$'), -- keyed one-way hash, never the number
  reward              integer not null default 0 check (reward between 0 and 1000),
  status              text not null check (status in ('rewarded', 'capped', 'duplicate', 'self')),
  created_at          timestamptz not null default now()
);
create index if not exists referrals_referrer_idx on public.referrals (referrer_id, status, created_at);
create index if not exists referrals_pan_idx on public.referrals (referee_pan_hash);
create index if not exists referrals_phone_idx on public.referrals (referee_phone_hash);
-- a PAN or mobile number can bring a reward only once, ever (also if two orders finish at the same moment)
create unique index if not exists referrals_one_reward_per_pan on public.referrals (referee_pan_hash) where status = 'rewarded';
create unique index if not exists referrals_one_reward_per_phone on public.referrals (referee_phone_hash) where status = 'rewarded';

-- ---------- wallet_ledger: every change to a wallet, never edited (the balance is the sum) ----------
-- kind: referral_reward (+50 when a friend's report is delivered), order_spend (-50 used on a report),
--       order_release (+50 back when that report was not paid, or was refunded), adjustment (by SafeCred staff only).
create table if not exists public.wallet_ledger (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  amount      integer not null check (amount <> 0 and amount between -1000 and 1000),
  kind        text not null check (kind in ('referral_reward', 'order_spend', 'order_release', 'adjustment')),
  order_id    text check (order_id is null or order_id ~ '^cm_[a-f0-9]{24}$'),
  note        text check (char_length(note) <= 200),
  created_at  timestamptz not null default now(),
  unique (kind, order_id)  -- each order can be rewarded, spent on and given back at most once
);
create index if not exists wallet_ledger_user_idx on public.wallet_ledger (user_id, created_at);

-- ---------- first reports of deleted accounts ----------
-- Deleting an account removes its cibil_requests rows (ON DELETE CASCADE), which would make a PAN or mobile number
-- that already had a report look new again. Just before the delete, the server copies the keyed one-way hashes of
-- that account's paid reports here (never the PAN or the number itself), so "first report only" still holds.
-- Kept 2 years, like the referral records.
create table if not exists public.referral_used (
  id          bigint generated always as identity primary key,
  pan_hash    text not null check (pan_hash ~ '^[a-f0-9]{64}$'),
  phone_hash  text not null check (phone_hash ~ '^[a-f0-9]{64}$'),
  created_at  timestamptz not null default now()
);
create index if not exists referral_used_pan_idx on public.referral_used (pan_hash);
create index if not exists referral_used_phone_idx on public.referral_used (phone_hash);

-- ---------- the discount on an order (Rs; the amount column keeps the list price) ----------
alter table public.cibil_requests add column if not exists discount integer not null default 0;
alter table public.cibil_requests add column if not exists discount_kind text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'cibil_requests_discount_check') then
    alter table public.cibil_requests add constraint cibil_requests_discount_check
      check (discount >= 0 and discount < amount and (discount = 0) = (discount_kind is null) and (discount_kind is null or discount_kind in ('referral', 'wallet')));
  end if;
end $$;

-- ---------- Row Level Security: browsers get nothing ----------
alter table public.referral_codes enable row level security;
alter table public.referrals enable row level security;
alter table public.wallet_ledger enable row level security;
alter table public.referral_used enable row level security;
revoke all on public.referral_codes from anon, authenticated;
revoke all on public.referrals from anon, authenticated;
revoke all on public.wallet_ledger from anon, authenticated;
revoke all on public.referral_used from anon, authenticated;
revoke all on sequence public.referrals_id_seq from anon, authenticated;
revoke all on sequence public.wallet_ledger_id_seq from anon, authenticated;
revoke all on sequence public.referral_used_id_seq from anon, authenticated;
-- (no policies: only the service role / dashboard can read or write these tables)

-- ---------- wallet balance ----------
create or replace function public.fm_wallet_balance(p_user uuid)
returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(amount), 0)::integer from public.wallet_ledger where user_id = p_user
$$;

-- ---------- take money from a wallet for an order: true only if the whole amount was there ----------
create or replace function public.fm_wallet_spend(p_user uuid, p_order text, p_amount integer)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  bal integer;
begin
  if p_user is null or p_amount is null or p_amount <= 0 or p_amount > 1000 then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('fm_wallet:' || p_user::text, 0));
  select coalesce(sum(amount), 0) into bal from public.wallet_ledger where user_id = p_user;
  if bal < p_amount then return false; end if;
  insert into public.wallet_ledger (user_id, amount, kind, order_id, note)
  values (p_user, -p_amount, 'order_spend', p_order, 'Used on a CIBIL report')
  on conflict (kind, order_id) do nothing;
  return found;
end $$;

-- ---------- give back what an order took (order not paid, or refunded); once per order ----------
create or replace function public.fm_wallet_release(p_order text)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  s record;
begin
  select user_id, amount into s from public.wallet_ledger where kind = 'order_spend' and order_id = p_order;
  if not found then return 0; end if;
  perform pg_advisory_xact_lock(hashtextextended('fm_wallet:' || s.user_id::text, 0));
  insert into public.wallet_ledger (user_id, amount, kind, order_id, note)
  values (s.user_id, -s.amount, 'order_release', p_order, 'Returned: the report was not paid for or was refunded')
  on conflict (kind, order_id) do nothing;
  return -s.amount;
end $$;

-- ---------- reward the code's owner for a friend's delivered order; once per order ----------
-- Returns rewarded / capped / duplicate / self, or no_code when the code no longer exists (owner deleted the account).
create or replace function public.fm_referral_reward(p_order text, p_code text, p_referee uuid, p_pan_hash text, p_phone_hash text, p_reward integer, p_cap integer)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_referrer uuid;
  v_status text;
  n integer;
begin
  if p_reward is null or p_reward <= 0 or p_reward > 1000 or p_cap is null or p_cap < 0 then raise exception 'bad reward settings'; end if;
  select user_id into v_referrer from public.referral_codes where code = p_code;
  if v_referrer is null then return 'no_code'; end if;
  perform pg_advisory_xact_lock(hashtextextended('fm_wallet:' || v_referrer::text, 0));
  select status into v_status from public.referrals where order_id = p_order;
  if found then return v_status; end if;  -- already handled: same answer again
  if p_referee is not null and p_referee = v_referrer then
    v_status := 'self';
  elsif exists (select 1 from public.referrals where status = 'rewarded' and (referee_pan_hash = p_pan_hash or referee_phone_hash = p_phone_hash))
     or exists (select 1 from public.referral_used where pan_hash = p_pan_hash or phone_hash = p_phone_hash) then
    v_status := 'duplicate';
  else
    select count(*) into n from public.referrals
     where referrer_id = v_referrer and status = 'rewarded'
       and created_at >= (date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata');
    v_status := case when n >= p_cap then 'capped' else 'rewarded' end;
  end if;
  insert into public.referrals (order_id, referrer_id, code, referee_user_id, referee_pan_hash, referee_phone_hash, reward, status)
  values (p_order, v_referrer, p_code, p_referee, p_pan_hash, p_phone_hash, case when v_status = 'rewarded' then p_reward else 0 end, v_status);
  if v_status = 'rewarded' then
    insert into public.wallet_ledger (user_id, amount, kind, order_id, note)
    values (v_referrer, p_reward, 'referral_reward', p_order, 'A friend you referred got their CIBIL report')
    on conflict (kind, order_id) do nothing;
  end if;
  return v_status;
end $$;

-- ---------- 2-year retention for referral records (the wallet goes with the account) ----------
create or replace function public.fm_purge_referrals()
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  delete from public.referrals where created_at < now() - interval '2 years';
  get diagnostics n = row_count;
  delete from public.referral_used where created_at < now() - interval '2 years';
  return n;
end $$;

revoke all on function public.fm_wallet_balance(uuid) from public, anon, authenticated;
revoke all on function public.fm_wallet_spend(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.fm_wallet_release(text) from public, anon, authenticated;
revoke all on function public.fm_referral_reward(text, text, uuid, text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.fm_purge_referrals() from public, anon, authenticated;
grant execute on function public.fm_wallet_balance(uuid) to service_role;
grant execute on function public.fm_wallet_spend(uuid, text, integer) to service_role;
grant execute on function public.fm_wallet_release(text) to service_role;
grant execute on function public.fm_referral_reward(text, text, uuid, text, text, integer, integer) to service_role;
grant execute on function public.fm_purge_referrals() to service_role;
