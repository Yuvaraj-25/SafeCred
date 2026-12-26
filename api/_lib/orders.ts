import { PRODUCTS, ORDER_TTL_S, CHECKOUT_WINDOW_MS, activeGateway, gatewayMode, type Bureau, type Gateway } from './config.js';
import { retryCibilRequest, updateCibilStatus } from './cibil-records.js';
import { encrypt, decrypt, randomHex, randomToken, sha256 } from './crypto.js';
import * as rzp from './razorpay.js';
import { fetchReport } from './bureau.js';
import { log } from './http.js';
import { rewardsPending, settleRewards, type Pricing } from './referrals.js';
import type { Store } from './store.js';
import type { OrderInput } from './validate.js';

export type Refund = { id: string; amount: number; status: string; note: string; attempts: number; doneAt?: number; gwId?: string };

export type Order = {
  id: string;
  v: number;
  bureau: Bureau;
  amount: number;
  gender: string | null;
  currency: string;
  status: string;
  fulfil: string;
  attempt: string | null;
  tokenHash: string;
  nameEnc: string;
  firstNameEnc?: string; // the first name and the last name as entered on the form (encrypted): what the bureaus are
  lastNameEnc?: string; //  given. Missing on older orders, which send the full name the old way (see crif.ts)
  panEnc: string;
  phoneEnc: string;
  panMasked: string;
  phoneMasked: string;
  consentAt: number;
  consentFor?: 'self' | 'client'; // who the buyer declared the report is for
  orderedBy?: string | null; // Supabase user id of a logged-in buyer (null for guests)
  gateway?: Gateway; // which payment gateway took this order: Razorpay (missing on older orders placed through Cashfree)
  gwOrderId?: string; // Razorpay's own order id (order_…)
  live?: boolean; // paid in the gateway's live mode: only then may the paid bureau be called (see bureau.ts)
  createdAt: number;
  expiresAt: number;
  updatedAt?: number;
  payment?: { id: string; method: string; paidAt: string };
  paidAmount?: number; // what the customer actually paid (rupees): a gateway fee can raise it. Refunds never exceed it or the list price.
  reviewRechecked?: boolean; // an order held for a payment amount that did not match is looked at again once
  report?: unknown;
  deliveredAt?: number;
  fulfilAttempts?: number;
  nextFulfilAt?: number;
  refund?: Refund;
  reviewReason?: string;
  dbRetry?: { followup: boolean; at: number; tries: number; next: number }; // the database copy could not be saved yet (cibil-records.ts)
  fulfilError?: { code: string; detail?: string }; // why the last report attempt failed (a code, never personal data)
  // refer a friend (only when REFERRALS_ENABLED): amount stays the list price, payable is what the customer is charged
  discount?: number;
  discountKind?: 'referral' | 'wallet';
  payable?: number;
  referral?: { code: string; referrerId: string; panHash: string; phoneHash: string; result?: string; tries?: number };
  wallet?: { amount: number; state: 'held' | 'released' | 'released_paid' | 'failed'; tries?: number };
};

// what the customer is charged (rupees): the list price, less a referral or wallet discount
export function payableOf(o: Order): number {
  return typeof o.payable === 'number' && o.payable > 0 && o.payable <= o.amount ? o.payable : o.amount;
}

export const K = {
  order: (id: string) => `cm:order:${id}`,
  lock: (id: string) => `cm:lock:${id}`,
  fulfil: (id: string) => `cm:fulfil:${id}`,
  sync: (id: string) => `cm:sync:${id}`,
  evt: (h: string) => `cm:evt:${h}`,
  gw: (gatewayOrderId: string) => `cm:gw:${gatewayOrderId}`, // Razorpay order id -> our order id (for webhooks)
  pending: 'cm:pending'
};

const MAX_FULFIL_ATTEMPTS = 3;
const MAX_REFUND_ATTEMPTS = 5;
const FULFIL_BACKOFF_MS = [0, 30e3, 120e3];

export function newOrder(input: OrderInput, orderedBy: string | null = null, pricing: Pricing | null = null): { order: Order; token: string } {
  const product = PRODUCTS[input.bureau];
  const token = randomToken();
  const now = Date.now();
  const gateway = activeGateway();
  const order: Order = {
    id: 'cm_' + randomHex(12),
    v: 1,
    bureau: input.bureau,
    amount: product.amount,
    gender: input.gender || null,
    currency: 'INR',
    status: 'CREATED',
    fulfil: 'NONE',
    attempt: null,
    tokenHash: sha256(token),
    nameEnc: encrypt(input.name),
    ...(input.firstName && input.lastName ? { firstNameEnc: encrypt(input.firstName), lastNameEnc: encrypt(input.lastName) } : {}),
    panEnc: encrypt(input.pan),
    phoneEnc: encrypt(input.phone),
    panMasked: input.pan.slice(0, 5) + '****' + input.pan.slice(9),
    phoneMasked: input.phone.slice(0, 2) + '******' + input.phone.slice(8),
    consentAt: now,
    consentFor: input.consentFor,
    orderedBy,
    gateway,
    live: gatewayMode() === 'production',
    createdAt: now,
    expiresAt: now + CHECKOUT_WINDOW_MS
  };
  if (pricing && pricing.kind && pricing.discount > 0 && pricing.discount < product.amount) {
    order.discount = pricing.discount;
    order.discountKind = pricing.kind;
    order.payable = product.amount - pricing.discount;
    if (pricing.kind === 'referral' && pricing.referral) order.referral = { ...pricing.referral };
    if (pricing.kind === 'wallet') order.wallet = { amount: pricing.discount, state: 'held' };
  }
  return { order, token };
}

export async function loadOrder(store: Store, id: string): Promise<Order | null> {
  const raw = await store.get(K.order(id));
  return raw ? JSON.parse(raw) : null;
}

export async function saveOrder(store: Store, o: Order): Promise<void> {
  o.updatedAt = Date.now();
  await store.set(K.order(o.id), JSON.stringify(o), ORDER_TTL_S);
}

// settled = nothing more to do, so the order is no longer checked; a referral reward or a wallet refund still owed,
// or a database copy not saved yet, keeps it open until done
export function isSettled(o: Order): boolean {
  const done = ['CREATE_FAILED', 'EXPIRED', 'REFUNDED', 'REVIEW'].includes(o.status) || (o.status === 'PAID' && o.fulfil === 'DONE');
  return done && !rewardsPending(o) && !o.dbRetry;
}

// An order held only because the paid amount did not match is looked at again, once, when the amount rules change
// (for example after the accepted range changed). Anything held for another reason stays held, and so does an older
// Cashfree order: it can no longer be checked with Cashfree and is handled by hand in the Cashfree dashboard.
export function canRecheck(o: Order): boolean {
  return o.gateway === 'razorpay' && o.status === 'REVIEW' && o.reviewReason === 'payment_amount_mismatch' && !o.reviewRechecked;
}

// The amount reported as paid can differ from the price charged, for example when a gateway or convenience fee
// raises it. The order itself is still checked against Razorpay for the exact price (reconcileRazorpay).
// A paid amount is accepted from PAYMENT_MIN_PERCENT of the list price (default 50) up to 125%; anything outside is held.
const MAX_PAID_PERCENT = 125;
function minPaidPercent(): number {
  const n = parseInt(process.env.PAYMENT_MIN_PERCENT || '', 10);
  return n >= 1 && n <= 100 ? n : 50;
}

function paise(n: unknown): number {
  return Math.round(Number(n) * 100);
}

function flag(o: Order, reason: string): void {
  o.status = 'REVIEW';
  o.reviewReason = reason;
  log('error', 'payment_needs_review', { orderId: o.id, reason });
}

// the paid amount (in paise) is accepted only within the allowed range of the price charged, and only in rupees
function amountOk(o: Order, paid: number, currency: unknown): boolean {
  const listP = paise(payableOf(o));
  const inRange = Number.isFinite(paid) && paid >= Math.ceil((listP * minPaidPercent()) / 100) && paid <= Math.floor((listP * MAX_PAID_PERCENT) / 100);
  if (!inRange || (currency && currency !== 'INR')) {
    log('error', 'payment_amount_out_of_range', { orderId: o.id, listAmount: o.amount, paidAmount: Number.isFinite(paid) ? paid / 100 : null });
    flag(o, 'payment_amount_mismatch');
    return false;
  }
  if (paid !== listP) log('warn', 'payment_amount_differs', { orderId: o.id, listAmount: o.amount, paidAmount: paid / 100 });
  return true;
}

async function fulfil(store: Store, o: Order): Promise<void> {
  if (o.fulfil === 'DONE' || o.fulfil === 'FAILED') return;
  if (o.nextFulfilAt && Date.now() < o.nextFulfilAt) return;
  if (!(await store.setNX(K.fulfil(o.id), '1', 120))) return;
  // the attempt budget is checked BEFORE the paid bureau call: an attempt that was cut off (function time limit,
  // store outage) never reaches the catch below, so counting only failures would let paid calls repeat without limit
  if ((o.fulfilAttempts || 0) >= MAX_FULFIL_ATTEMPTS) {
    o.fulfil = 'FAILED';
    o.fulfilError = { code: 'attempts_exhausted' };
    log('error', 'fulfil_attempts_exhausted', { orderId: o.id, attempts: o.fulfilAttempts });
    await startRefund(o, 'Credit report could not be generated');
    await store.del(K.fulfil(o.id));
    return;
  }
  o.fulfil = 'IN_PROGRESS';
  o.fulfilAttempts = (o.fulfilAttempts || 0) + 1;
  await saveOrder(store, o);
  try {
    const report = await fetchReport({
      bureau: o.bureau,
      name: decrypt(o.nameEnc),
      firstName: o.firstNameEnc ? decrypt(o.firstNameEnc) : null,
      lastName: o.lastNameEnc ? decrypt(o.lastNameEnc) : null,
      pan: decrypt(o.panEnc),
      phone: decrypt(o.phoneEnc),
      gender: o.gender || null,
      live: o.live
    });
    o.report = report;
    o.fulfil = 'DONE';
    o.deliveredAt = Date.now();
    delete o.nextFulfilAt;
    delete o.fulfilError;
  } catch (e) {
    const err = e as { permanent?: unknown; message?: unknown; code?: unknown; detail?: unknown } | null | undefined;
    o.fulfilError = { code: codeOf(err && err.code) || 'unknown' };
    const detail = codeOf(err && err.detail);
    if (detail) o.fulfilError.detail = detail;
    log('error', 'fulfil_failed', { orderId: o.id, attempt: o.fulfilAttempts, permanent: Boolean(err && err.permanent), err: err && err.message });
    if ((err && err.permanent) || o.fulfilAttempts >= MAX_FULFIL_ATTEMPTS) {
      o.fulfil = 'FAILED';
      await startRefund(o, 'Credit report could not be generated');
    } else {
      o.fulfil = 'RETRY';
      o.nextFulfilAt = Date.now() + FULFIL_BACKOFF_MS[o.fulfilAttempts];
    }
  } finally {
    await store.del(K.fulfil(o.id));
  }
}

function codeOf(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[^a-z0-9_]/gi, '').slice(0, 40) : '';
}

async function startRefund(o: Order, note: string): Promise<void> {
  if (o.refund) return;
  // refund what was actually paid after any discount, never more than the price charged (gateway fees are not
  // refundable); wallet money used on the order goes back to the wallet separately (settleRewards)
  o.refund = { id: 'rf_' + o.id.slice(3), amount: Math.min(o.paidAmount ?? payableOf(o), payableOf(o)), status: 'RETRY', note, attempts: 0 };
  o.status = 'REFUND_PENDING';
  await progressRefund(o);
}

async function progressRefund(o: Order): Promise<void> {
  const r = o.refund;
  if (!r) return;
  if (o.gateway === 'razorpay') return progressRazorpayRefund(o, r);
  // an older order paid through Cashfree: Cashfree is no longer connected, so the refund is made by hand in the
  // Cashfree dashboard; the order is held for review (and logged) instead of being retried
  if (r.status === 'RETRY' || r.status === 'PENDING') flag(o, 'cashfree_refund_manual');
}

function settleRefund(o: Order, r: Refund): void {
  if (r.status === 'SUCCESS') {
    o.status = 'REFUNDED';
    r.doneAt = Date.now();
    log('info', 'refund_completed', { orderId: o.id, amount: r.amount });
  } else if (r.status === 'FAILED') {
    flag(o, 'refund_failed');
  }
}

/* ---------- Razorpay ---------- */

function normRzpRefund(s: unknown): string {
  if (s === 'processed') return 'SUCCESS';
  if (s === 'failed') return 'FAILED';
  return 'PENDING';
}

// Refunds go to the payment that was captured. A refund that an earlier try created but never heard back about
// (time-out) is found again by its receipt, so a retry never refunds twice.
async function progressRazorpayRefund(o: Order, r: Refund): Promise<void> {
  const paymentId = o.payment && o.payment.id;
  try {
    if (!paymentId) throw new Error('no captured payment to refund');
    if (r.status === 'RETRY') {
      r.attempts += 1;
      const existing = (await rzp.listRefunds(paymentId)).find((x) => x && x.receipt === r.id);
      const res = existing || (await rzp.createRefund(paymentId, { amount: paise(r.amount), speed: 'normal', receipt: r.id, notes: { order_id: o.id, reason: r.note } }));
      if (res && typeof res.id === 'string') r.gwId = res.id;
      r.status = normRzpRefund(res && res.status);
    } else if (r.status === 'PENDING') {
      const res = r.gwId ? await rzp.fetchRefund(paymentId, r.gwId) : (await rzp.listRefunds(paymentId)).find((x) => x && x.receipt === r.id);
      if (res && typeof res.id === 'string') r.gwId = res.id;
      r.status = res ? normRzpRefund(res.status) : 'RETRY';
    }
  } catch (e) {
    log('error', 'refund_call_failed', { orderId: o.id, attempt: r.attempts, err: e && (e as { message?: unknown }).message });
    if (r.status === 'RETRY' && r.attempts >= MAX_REFUND_ATTEMPTS) flag(o, 'refund_not_created');
  }
  settleRefund(o, r);
}

const RZP_METHOD: Record<string, string> = { upi: 'UPI', card: 'Card', netbanking: 'Net banking', wallet: 'Wallet', emi: 'EMI', cardless_emi: 'EMI', paylater: 'Pay later' };
// what the payment page shows while the order is unpaid
const RZP_ATTEMPT: Record<string, string> = { created: 'PENDING', authorized: 'PENDING', failed: 'FAILED', captured: 'SUCCESS', refunded: 'SUCCESS' };
// how long after the checkout window a still-unpaid order is given up (a UPI payment can finish a few minutes late)
const RZP_EXPIRY_GRACE_MS = 15 * 60 * 1000;
const RZP_GIVE_UP_MS = 24 * 60 * 60 * 1000;
export const RZP_ORDER_RE = /^order_[A-Za-z0-9]{6,40}$/;

function rzpLatest(items: any[]): any[] {
  return items.slice().sort((a, b) => Number(b && b.created_at) - Number(a && a.created_at));
}

async function reconcileRazorpay(o: Order): Promise<void> {
  if (!o.gwOrderId || !RZP_ORDER_RE.test(o.gwOrderId)) {
    flag(o, 'order_mismatch');
    return;
  }
  // the order is read back from Razorpay with the secret key and must be exactly ours: same receipt, amount, currency
  const ro = await rzp.fetchOrder(o.gwOrderId);
  if (!ro || ro.id !== o.gwOrderId || ro.receipt !== o.id || Number(ro.amount) !== paise(payableOf(o)) || ro.currency !== 'INR') {
    flag(o, 'order_mismatch');
    return;
  }
  let payments = rzpLatest(await rzp.fetchOrderPayments(o.gwOrderId));
  let captured = payments.find((p) => p && p.status === 'captured');
  const authorized = payments.find((p) => p && p.status === 'authorized');
  // a payment that is authorised but not captured (auto-capture off or slow) is captured here, for exactly its own
  // amount, and only if that amount is acceptable; otherwise Razorpay returns it to the customer by itself
  if (!captured && authorized) {
    if (!amountOk(o, Number(authorized.amount), authorized.currency)) return;
    try {
      await rzp.capturePayment(String(authorized.id), Number(authorized.amount), String(authorized.currency || 'INR'));
    } catch (e) {
      log('warn', 'capture_failed', { orderId: o.id, err: e && (e as { message?: unknown }).message });
    }
    payments = rzpLatest(await rzp.fetchOrderPayments(o.gwOrderId));
    captured = payments.find((p) => p && p.status === 'captured');
  }
  if (captured) {
    const paid = Number(captured.amount);
    if (!amountOk(o, paid, captured.currency)) return;
    o.paidAmount = paid / 100;
    o.status = 'PAID';
    o.attempt = 'SUCCESS';
    o.payment = {
      id: String(captured.id),
      method: RZP_METHOD[captured.method] || 'Online',
      paidAt: Number.isFinite(Number(captured.created_at)) ? new Date(Number(captured.created_at) * 1000).toISOString() : new Date().toISOString()
    };
    log('info', 'payment_confirmed', { orderId: o.id, paymentId: o.payment.id, amount: o.amount, gateway: 'razorpay' });
    return;
  }
  const last = payments[0];
  o.attempt = last ? RZP_ATTEMPT[last.status] || null : null;
  const now = Date.now();
  const inFlight = payments.some((p) => p && (p.status === 'created' || p.status === 'authorized'));
  if (now > o.expiresAt + RZP_GIVE_UP_MS || (now > o.expiresAt + RZP_EXPIRY_GRACE_MS && !inFlight)) o.status = 'EXPIRED';
}

async function reconcile(store: Store, o: Order): Promise<void> {
  if (o.status === 'CREATED' && o.gateway === 'razorpay') {
    await reconcileRazorpay(o);
  } else if (o.status === 'CREATED') {
    // an older unpaid order placed through Cashfree: its payment page closed long ago and Cashfree is no longer
    // connected, so it is closed here instead of being checked again every night
    o.status = 'EXPIRED';
    log('info', 'cashfree_order_closed', { orderId: o.id });
  }
  // a late payment on an order that had been given up, whose wallet money already went back to the wallet: delivering
  // now would let the same Rs 50 be used again on every order, so the payment is returned in full instead
  if (o.status === 'PAID' && o.fulfil === 'NONE' && o.wallet && o.wallet.state !== 'held') {
    log('warn', 'late_payment_wallet_returned', { orderId: o.id, wallet: o.wallet.state });
    await startRefund(o, 'Order had expired before payment');
  }
  if (o.status === 'PAID') await fulfil(store, o);
  if (o.status === 'REFUND_PENDING') await progressRefund(o);
  await settleRewards(o);
}

// The lock must outlive the longest sync: two Razorpay reads (10 s each), CRIF and TransUnion for "both" (25 s each)
// and a refund call (10 s) add up to about 80 s. A shorter lock could expire mid-way and let a second sync save an
// older copy of the order over the newer result.
const SYNC_LOCK_S = 150;

export async function syncOrder(store: Store, id: string, opts: { reopenExpired?: boolean } = {}): Promise<{ order: Order | null; busy?: boolean }> {
  const lockVal = randomHex(8);
  if (!(await store.setNX(K.lock(id), lockVal, SYNC_LOCK_S))) return { order: await loadOrder(store, id), busy: true };
  try {
    const o = await loadOrder(store, id);
    if (!o) return { order: null };
    // Razorpay says a payment came in for an order we had given up on: look at it again instead of keeping the money
    if (opts.reopenExpired && o.gateway === 'razorpay' && o.status === 'EXPIRED') {
      o.status = 'CREATED';
      log('info', 'late_payment_recheck', { orderId: o.id });
    }
    if (canRecheck(o)) {
      o.reviewRechecked = true;
      o.status = 'CREATED';
      delete o.reviewReason;
      log('info', 'review_recheck', { orderId: o.id });
    }
    // the database copy that could not be saved when the order was placed (best effort, never blocks the order)
    if (o.dbRetry && (await retryCibilRequest(o)) && isSettled(o)) {
      await saveOrder(store, o);
      await store.zrem(K.pending, o.id);
    }
    if (isSettled(o)) return { order: o };
    const before = o.status + '/' + o.fulfil;
    await reconcile(store, o);
    // never write back if this sync no longer holds the lock: another sync may already have saved a newer state
    if ((await store.get(K.lock(id))) !== lockVal) {
      log('error', 'sync_lock_lost', { orderId: id });
      return { order: await loadOrder(store, id), busy: true };
    }
    await saveOrder(store, o);
    if (isSettled(o)) await store.zrem(K.pending, o.id);
    if (o.status + '/' + o.fulfil !== before) await updateCibilStatus(o);
    return { order: o };
  } finally {
    if ((await store.get(K.lock(id))) === lockVal) await store.del(K.lock(id));
  }
}

function safeName(o: Order): string {
  try { return decrypt(o.nameEnc); } catch { return ''; }
}

// The bureau's PDF link only works for a short time: the provider says 15 minutes, the links we have seen expired
// after 10 (600 s). So the view sends the link for 10 minutes after the bureau answered, minus a small margin so a
// click never opens a link that dies while it loads, and says how many seconds are left (counted on the server, so a
// wrong clock on the customer's phone does not matter). After that the link is no longer sent; the score stays.
export const LINK_WINDOW_MS = 10 * 60 * 1000;
const LINK_MARGIN_MS = 20 * 1000;

// the stored report keeps the bureau's PDF link encrypted; only the order's own view gets it back in plain text.
// "both" holds two reports, each with its own link.
function clientReport(r: unknown, now: number): unknown {
  if (!r || typeof r !== 'object') return r;
  if (Array.isArray((r as { reports?: unknown }).reports)) {
    const both = r as { reports: unknown[] } & Record<string, unknown>;
    return { ...both, reports: both.reports.map((x) => clientReport(x, now)) };
  }
  if (!('linkEnc' in r)) return r;
  const { linkEnc, ...rest } = r as { linkEnc: unknown } & Record<string, unknown>;
  const fetched = Date.parse(String(rest.fetchedAt || ''));
  const left = Number.isFinite(fetched) ? Math.min(fetched + LINK_WINDOW_MS - LINK_MARGIN_MS - now, LINK_WINDOW_MS - LINK_MARGIN_MS) : -1;
  const hadLink = typeof linkEnc === 'string' && linkEnc !== '';
  let link: string | null = null;
  if (hadLink && left > 0) {
    try { link = decrypt(linkEnc as string); } catch { link = null; }
  }
  const ok = Boolean(link && /^https:\/\//.test(link));
  return { ...rest, link: ok ? link : null, linkExpiresIn: ok ? Math.floor(left / 1000) : 0, linkExpired: hadLink && left <= 0 };
}

export function publicView(o: Order) {
  let state: string;
  if (o.status === 'PAID') state = o.fulfil === 'DONE' ? 'READY' : 'PROCESSING';
  else if (o.status === 'CREATED') state = o.attempt === 'PENDING' ? 'PENDING' : 'AWAITING_PAYMENT';
  else if (o.status === 'EXPIRED' || o.status === 'CREATE_FAILED') state = 'EXPIRED';
  else if (o.status === 'REFUND_PENDING' || o.status === 'REFUNDED') state = o.status;
  else state = 'REVIEW';
  return {
    state,
    orderId: o.id,
    // Razorpay's own order number, so a customer can quote an id that is searchable in the Razorpay dashboard
    gatewayOrderId: o.gateway === 'razorpay' && o.gwOrderId ? o.gwOrderId : null,
    bureau: o.bureau,
    bureauLabel: PRODUCTS[o.bureau].label,
    amount: o.amount,
    payable: payableOf(o),
    discount: o.discount || 0,
    discountKind: o.discountKind || null,
    paid: o.paidAmount ?? payableOf(o),
    attempt: o.attempt || null,
    customer: { name: safeName(o), phone: o.phoneMasked, pan: o.panMasked },
    payment: o.payment || null,
    report: state === 'READY' ? clientReport(o.report, Date.now()) : null,
    refund: o.refund ? { status: o.refund.status, amount: o.refund.amount } : null,
    fail: state === 'READY' || !o.fulfilError ? null : { code: o.fulfilError.code, detail: o.fulfilError.detail || null }
  };
}
