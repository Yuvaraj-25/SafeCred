import { randomInt } from 'node:crypto';
import { CHECKOUT_WINDOW_MS } from './config.js';
import { keyedHash } from './crypto.js';
import { HttpError, log } from './http.js';
import { getStore } from './store.js';
import { insertRow, rpc, selectRows, supabaseConfigured } from './supabase.js';
import type { Order } from './orders.js';
import type { OrderInput } from './validate.js';

/* Refer a friend (see supabase/migrations/002_referrals.sql for the tables and the full rules).
   Off unless REFERRALS_ENABLED=1 is set and the database is configured: with it off, orders are exactly as before.
   Every rupee is decided here on the server: the browser only shows what the server answers. */

export const REFERRAL_DISCOUNT = 50; // off the friend's first report
export const REFERRAL_REWARD = 50; // to the code's owner, once the friend's report is delivered
export const WALLET_PER_ORDER = 50; // the most wallet money one report can use
export const REFERRAL_MONTHLY_CAP = 10; // rewards per code owner per calendar month
export const CODE_RE = /^SC[A-HJ-NP-Z2-9]{6}$/;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TRIES = 8; // database calls for a reward or a wallet refund, then it is logged for a manual look
const CODE_CHECKS_PER_ACCOUNT_PER_DAY = 6; // referral code checks one account may make in a day (see priceOrder)
// an unpaid order that already got a referral discount holds its PAN and mobile for its checkout window plus the
// grace for a slow payment, so the same first report cannot be discounted on two open orders at once
const OPEN_ORDER_HOLD_MS = CHECKOUT_WINDOW_MS + 15 * 60 * 1000;
// an order in one of these states never took the customer's money for good: wallet money it used goes back
const RELEASE_STATES = ['EXPIRED', 'CREATE_FAILED', 'REFUND_PENDING', 'REFUNDED'];

export function referralsEnabled(): boolean {
  return process.env.REFERRALS_ENABLED === '1' && supabaseConfigured();
}

export type Pricing = {
  discount: number;
  kind: 'referral' | 'wallet' | null;
  referral?: { code: string; referrerId: string; panHash: string; phoneHash: string };
};

function codeError(status: number, message: string): HttpError {
  return new HttpError(status, status === 422 ? 'invalid_input' : 'referral_unavailable', message, { fields: { referralCode: message } });
}

async function rows(table: string, query: string): Promise<unknown[]> {
  const r = await selectRows(table, query);
  return Array.isArray(r) ? r : [];
}

/* Has this PAN, mobile number or account already had a report (or a referral reward), or is a referral discount for
   it already on an unpaid order? Then it is not a first report. referral_used keeps the hashes of paid reports whose
   account was deleted (the deletion removes their cibil_requests rows), so deleting an account does not reset this. */
async function hadReport(panHash: string, phone: string, phoneHash: string, userId: string | null): Promise<boolean> {
  const paid = 'payment_status=in.(PAID,REVIEW)';
  if ((await rows('cibil_requests', `select=order_id&${paid}&or=(pan_hash.eq.${panHash},mobile.eq.${phone})&limit=1`)).length) return true;
  if (userId && (await rows('cibil_requests', `select=order_id&${paid}&user_id=eq.${encodeURIComponent(userId)}&limit=1`)).length) return true;
  const since = encodeURIComponent(new Date(Date.now() - OPEN_ORDER_HOLD_MS).toISOString());
  if ((await rows('cibil_requests', `select=order_id&payment_status=eq.CREATED&discount_kind=eq.referral&created_at=gte.${since}&or=(pan_hash.eq.${panHash},mobile.eq.${phone})&limit=1`)).length) return true;
  if ((await rows('referral_used', `select=id&or=(pan_hash.eq.${panHash},phone_hash.eq.${phoneHash})&limit=1`)).length) return true;
  return (await rows('referrals', `select=id&status=eq.rewarded&or=(referee_pan_hash.eq.${panHash},referee_phone_hash.eq.${phoneHash})&limit=1`)).length > 0;
}

/* The discount for a new order: a friend's referral code (first report only) or Rs 50 from the buyer's own wallet.
   The wallet itself is only charged once the order has an id (spendWallet). */
export async function priceOrder(input: OrderInput, userId: string | null): Promise<Pricing> {
  if (!input.referralCode && !input.useWallet) return { discount: 0, kind: null };
  if (!referralsEnabled()) throw codeError(422, 'Referral codes and the wallet are not available right now. Remove the code to continue.');
  if (input.useWallet) {
    if (!userId) throw new HttpError(401, 'login_required', 'Please log in to use your SafeCred wallet.');
    return { discount: WALLET_PER_ORDER, kind: 'wallet' };
  }
  const code = input.referralCode as string;
  // a code needs a login: the "not your own code" rule and the reward both need to know who is ordering
  if (!userId) throw new HttpError(401, 'login_required', 'Please log in to use a referral code.', { fields: { referralCode: 'Please log in to use a referral code, or remove it to pay the full price.' } });
  /* Whether a code is accepted says whether a PAN or mobile number has had a report here, so each account may check
     codes only a few times a day (every check counts, counted before the lookup, so parallel requests cannot get past
     it), and every refusal gives the same answer. A per-account count also means nobody can use up someone else's code. */
  const checks = await getStore().incrWindow(`cm:refchk:${userId}`, 86400);
  if (checks > CODE_CHECKS_PER_ACCOUNT_PER_DAY) {
    log('warn', 'referral_checks_capped', {});
    throw codeError(422, 'Too many referral code tries today. Remove the code to pay the full price, or try again tomorrow.');
  }
  const panHash = keyedHash('pan:' + input.pan);
  const phoneHash = keyedHash('phone:' + input.phone);
  let owner: unknown = null;
  let repeat = false;
  try {
    const found = await rows('referral_codes', `select=user_id&code=eq.${code}&limit=1`);
    owner = found.length ? (found[0] as { user_id?: unknown }).user_id : null;
    if (typeof owner === 'string' && UUID_RE.test(owner) && owner !== userId) repeat = await hadReport(panHash, input.phone, phoneHash, userId);
  } catch {
    log('error', 'referral_check_failed', {});
    throw codeError(503, 'Referral codes cannot be checked right now. Please try again in a moment, or remove the code to pay the full price.');
  }
  if (typeof owner !== 'string' || !UUID_RE.test(owner)) throw codeError(422, 'This referral code is not valid. Check it, or remove it to pay the full price.');
  if (owner === userId) throw codeError(422, 'You cannot use your own referral code. Share it with friends instead.');
  if (repeat) throw codeError(422, 'This referral code cannot be used for this order. Codes are only for a first CIBIL report. Remove the code to pay the full price.');
  return { discount: REFERRAL_DISCOUNT, kind: 'referral', referral: { code, referrerId: owner, panHash, phoneHash } };
}

/* Takes WALLET_PER_ORDER from the buyer's wallet for this order, all or nothing (the database locks the account,
   so two orders at the same moment cannot both use the same Rs 50). */
export async function spendWallet(userId: string, orderId: string): Promise<void> {
  let ok: unknown = false;
  try {
    ok = await rpc('fm_wallet_spend', { p_user: userId, p_order: orderId, p_amount: WALLET_PER_ORDER });
  } catch {
    log('error', 'wallet_spend_failed', { orderId });
    throw new HttpError(503, 'wallet_unavailable', 'Your wallet cannot be used right now. Please try again in a moment, or pay without the wallet.', { fields: { useWallet: 'Your wallet cannot be used right now. Untick it to pay the full price.' } });
  }
  if (ok !== true) {
    throw new HttpError(422, 'invalid_input', 'Your wallet does not have enough balance for this.', { fields: { useWallet: `Your wallet needs at least ₹${WALLET_PER_ORDER}. Untick it to pay the full price.` } });
  }
}

/* Work still owed on an order after its payment settled: the referral reward (paid and delivered) or giving
   wallet money back (not paid, or refunded). Until it is done the order counts as unsettled, so the status check
   and the cron keep trying. */
export function rewardsPending(o: Order): boolean {
  if (o.referral && !o.referral.result && o.status === 'PAID' && o.fulfil === 'DONE') return true;
  if (o.wallet && o.wallet.state === 'held' && RELEASE_STATES.includes(o.status)) return true;
  return false;
}

export async function settleRewards(o: Order): Promise<void> {
  const w = o.wallet;
  if (w && w.state === 'held' && RELEASE_STATES.includes(o.status)) {
    try {
      await rpc('fm_wallet_release', { p_order: o.id });
      w.state = 'released';
      log('info', 'wallet_released', { orderId: o.id, amount: w.amount, status: o.status });
    } catch {
      w.tries = (w.tries || 0) + 1;
      if (w.tries >= MAX_TRIES) { w.state = 'failed'; log('error', 'wallet_release_gave_up', { orderId: o.id, amount: w.amount }); }
      else log('warn', 'wallet_release_retry', { orderId: o.id, tries: w.tries });
    }
  } else if (w && w.state === 'released' && o.status === 'PAID') {
    // a late payment came in for an order whose wallet money was already given back: the customer got Rs 50 twice
    w.state = 'released_paid';
    log('error', 'wallet_released_but_paid', { orderId: o.id, amount: w.amount });
  }
  const r = o.referral;
  if (r && !r.result && o.status === 'PAID' && o.fulfil === 'DONE') {
    try {
      const res = await rpc('fm_referral_reward', {
        p_order: o.id, p_code: r.code, p_referee: o.orderedBy || null, p_pan_hash: r.panHash, p_phone_hash: r.phoneHash,
        p_reward: REFERRAL_REWARD, p_cap: REFERRAL_MONTHLY_CAP
      });
      r.result = typeof res === 'string' && /^[a-z_]{1,20}$/.test(res) ? res : 'unknown';
      log('info', 'referral_settled', { orderId: o.id, result: r.result });
    } catch {
      r.tries = (r.tries || 0) + 1;
      if (r.tries >= MAX_TRIES) { r.result = 'failed'; log('error', 'referral_reward_gave_up', { orderId: o.id }); }
      else log('warn', 'referral_reward_retry', { orderId: o.id, tries: r.tries });
    }
  }
}

function newCode(): string {
  let s = 'SC';
  for (let i = 0; i < 6; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

async function codeOf(userId: string): Promise<string | null> {
  const r = await rows('referral_codes', `select=code&user_id=eq.${encodeURIComponent(userId)}&limit=1`);
  const c = r.length ? (r[0] as { code?: unknown }).code : null;
  return typeof c === 'string' && CODE_RE.test(c) ? c : null;
}

// the account's code, made on first use (a clash with another code, or a second tab doing the same, just retries)
export async function codeFor(userId: string): Promise<string> {
  for (let i = 0; i < 4; i++) {
    const have = await codeOf(userId);
    if (have) return have;
    try { await insertRow('referral_codes', { user_id: userId, code: newCode() }); } catch { /* clash: look again */ }
  }
  const last = await codeOf(userId);
  if (!last) throw new HttpError(503, 'referral_unavailable', 'Your referral code could not be made right now. Please try again later.');
  return last;
}

// a code is given after the account's first paid report
export async function canRefer(userId: string): Promise<boolean> {
  return (await rows('cibil_requests', `select=order_id&user_id=eq.${encodeURIComponent(userId)}&payment_status=eq.PAID&limit=1`)).length > 0;
}

export async function walletBalance(userId: string): Promise<number> {
  const n = Number(await rpc('fm_wallet_balance', { p_user: userId }));
  return Number.isFinite(n) ? n : 0;
}

// start of this calendar month in India (UTC+5:30, no daylight saving)
export function monthStartIST(now = Date.now()): string {
  const ist = new Date(now + 330 * 60e3);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 330 * 60e3).toISOString();
}

export async function rewardsThisMonth(userId: string): Promise<number> {
  const r = await rows('referrals', `select=id&referrer_id=eq.${encodeURIComponent(userId)}&status=eq.rewarded&created_at=gte.${encodeURIComponent(monthStartIST())}&limit=${REFERRAL_MONTHLY_CAP + 1}`);
  return r.length;
}

/* Just before an account is deleted: keep the keyed hashes (never the PAN or number) of its paid reports in
   referral_used, because the delete removes its cibil_requests rows and "first report only" must still hold. */
export async function rememberFirstReports(userId: string): Promise<void> {
  if (!referralsEnabled()) return;
  const list = await rows('cibil_requests', `select=pan_hash,mobile&user_id=eq.${encodeURIComponent(userId)}&payment_status=in.(PAID,REVIEW)&limit=500`);
  const seen = new Set<string>();
  for (const r of list as { pan_hash?: unknown; mobile?: unknown }[]) {
    if (typeof r.pan_hash !== 'string' || !/^[a-f0-9]{64}$/.test(r.pan_hash) || typeof r.mobile !== 'string' || !r.mobile) continue;
    const phoneHash = keyedHash('phone:' + r.mobile);
    if (seen.has(r.pan_hash + phoneHash)) continue;
    seen.add(r.pan_hash + phoneHash);
    await insertRow('referral_used', { pan_hash: r.pan_hash, phone_hash: phoneHash });
  }
}
