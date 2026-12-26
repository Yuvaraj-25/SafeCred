-- SafeCred: index for the "referral code only for a first report" check.
-- That check looks up earlier orders by PAN hash OR mobile number (api/_lib/referrals.ts). pan_hash already has an
-- index (001); mobile did not, so the lookup had to read the whole table and would slow down as orders build up.
-- Safe to run more than once. It only adds an index: no data is changed or removed.
-- Run in Supabase: SQL Editor -> New query -> paste -> Run.

create index if not exists cibil_requests_mobile_idx on public.cibil_requests (mobile);
