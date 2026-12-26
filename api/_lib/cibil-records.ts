import { decrypt, keyedHash } from './crypto.js';
import { log } from './http.js';
import type { Order } from './orders.js';
import { insertRow, insertRowOnce, supabaseConfigured, updateWhere } from './supabase.js';
import type { OrderInput } from './validate.js';

/* Copies each CIBIL form submission into Supabase (table cibil_requests) and keeps its payment
   status current. Best effort: if the database is down or not set up, payments carry on and the
   problem is logged. PAN is stored only as the encrypted blob already made for the order, a
   masked copy and a keyed hash; name, mobile and gender are stored as entered.
   If the database cannot be reached when the order is placed, the order remembers it (dbRetry) and the copy is made
   later, on the next status check or the daily job, so the order still shows in My Orders and still counts for the
   "first report only" referral rule. */

type Person = { name: string; phone: string; pan: string; gender: string | null };

function requestRow(order: Order, p: Person, userId: string | null, followup: boolean, followupAt: string) {
  return {
    order_id: order.id,
    user_id: userId,
    name: p.name,
    mobile: p.phone,
    gender: p.gender || null,
    pan_encrypted: order.panEnc,
    pan_masked: order.panMasked,
    pan_hash: keyedHash('pan:' + p.pan),
    bureau: order.bureau,
    amount: order.amount,
    payment_status: order.status,
    consent_at: new Date(order.consentAt).toISOString(),
    consent_for: order.consentFor === 'client' ? 'client' : 'self',
    ordered_by: order.orderedBy || null,
    followup_consent: followup === true,
    followup_consent_at: followup === true ? followupAt : null
  };
}

export async function recordCibilRequest(order: Order, input: OrderInput, { userId = null, followup = false }: { userId?: string | null; followup?: boolean } = {}): Promise<boolean> {
  if (!supabaseConfigured()) return false;
  const now = new Date().toISOString();
  try {
    await insertRow('cibil_requests', requestRow(order, { name: input.name, phone: input.phone, pan: input.pan, gender: input.gender || null }, userId, followup, now));
    return true;
  } catch (e) {
    log('error', 'cibil_record_failed', { orderId: order.id, err: e && (e as { code?: unknown }).code });
    // tried again later (see retryCibilRequest)
    order.dbRetry = { followup: followup === true, at: Date.now(), tries: 0, next: Date.now() + RETRY_BACKOFF_MS[0] };
    return false;
  }
}

// waits between tries of a copy that could not be saved: 1 min, 5 min, 30 min, 2 h, then every 6 h, 12 tries in all
const RETRY_BACKOFF_MS = [60e3, 5 * 60e3, 30 * 60e3, 2 * 3600e3, 6 * 3600e3];
const MAX_RECORD_TRIES = 12;

/* Makes the database copy of an order whose first save failed. Returns true when something changed on the order
   (saved, or given up), so the caller saves it. Never throws. The row carries the order's current status and its
   original time; if an earlier try did reach the database after all, the existing row is kept as it is. */
export async function retryCibilRequest(order: Order): Promise<boolean> {
  const r = order.dbRetry;
  if (!r || !supabaseConfigured()) return false;
  if (Date.now() < (r.next || 0)) return false;
  r.tries = (r.tries || 0) + 1;
  try {
    const p: Person = { name: decrypt(order.nameEnc), phone: decrypt(order.phoneEnc), pan: decrypt(order.panEnc), gender: order.gender || null };
    const row = { ...requestRow(order, p, order.orderedBy || null, r.followup, new Date(r.at).toISOString()), created_at: new Date(order.createdAt).toISOString() };
    await insertRowOnce('cibil_requests', row, 'order_id');
    delete order.dbRetry;
    if (order.discount) await saveDiscount(order);
    await updateCibilStatus(order); // report ready, Razorpay order id and scores, if any
    log('info', 'cibil_record_retried', { orderId: order.id, tries: r.tries });
  } catch (e) {
    if (r.tries >= MAX_RECORD_TRIES) {
      delete order.dbRetry;
      log('error', 'cibil_record_gave_up', { orderId: order.id, tries: r.tries });
    } else {
      r.next = Date.now() + RETRY_BACKOFF_MS[Math.min(r.tries, RETRY_BACKOFF_MS.length - 1)];
      log('warn', 'cibil_record_retry_failed', { orderId: order.id, tries: r.tries, err: e && (e as { code?: unknown }).code });
    }
  }
  return true;
}

export async function updateCibilStatus(order: Order): Promise<boolean> {
  if (!supabaseConfigured()) return false;
  const ready = order.status === 'PAID' && order.fulfil === 'DONE';
  try {
    await updateWhere('cibil_requests', 'order_id', order.id, {
      payment_status: order.status,
      report_ready: ready
    });
  } catch (e) {
    log('error', 'cibil_status_update_failed', { orderId: order.id, err: e && (e as { code?: unknown }).code });
    return false;
  }
  // Razorpay's order id is saved separately too, so a database without the gateway_order_id column still gets the status
  if (order.gateway === 'razorpay' && order.gwOrderId) await saveGatewayOrderId(order);
  // The score(s) are saved separately, so a database without the report_scores columns yet still gets the status.
  // Only the scores and the time are kept, never the bureau's PDF link, and only for an order placed while logged in
  // (it then shows in that account's My Orders); a guest's report is not kept.
  const scores = ready && order.orderedBy ? reportScores(order.report) : null;
  if (scores) {
    try {
      await updateWhere('cibil_requests', 'order_id', order.id, { report_scores: scores.scores, report_fetched_at: scores.fetchedAt });
    } catch (e) {
      log('error', 'cibil_scores_update_failed', { orderId: order.id, err: e && (e as { code?: unknown }).code });
    }
  }
  return true;
}

// Razorpay's order number, kept with the request so My Orders (and support) can show it after the 30-day order record is gone
export async function saveGatewayOrderId(order: Order): Promise<boolean> {
  if (!supabaseConfigured() || order.gateway !== 'razorpay' || !order.gwOrderId) return false;
  try {
    await updateWhere('cibil_requests', 'order_id', order.id, { gateway_order_id: order.gwOrderId });
    return true;
  } catch (e) {
    log('error', 'cibil_gateway_id_update_failed', { orderId: order.id, err: e && (e as { code?: unknown }).code });
    return false;
  }
}

// the referral or wallet discount on an order, kept with the request (amount stays the list price)
export async function saveDiscount(order: Order): Promise<boolean> {
  if (!supabaseConfigured() || !order.discount || !order.discountKind) return false;
  try {
    await updateWhere('cibil_requests', 'order_id', order.id, { discount: order.discount, discount_kind: order.discountKind });
    return true;
  } catch (e) {
    log('error', 'cibil_discount_update_failed', { orderId: order.id, err: e && (e as { code?: unknown }).code });
    return false;
  }
}

function scoreOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 300 && v <= 900 ? v : null;
}

/* { crif: 742 } / { transunion: 738 } / { crif: 742, transunion: 738 } (a score can be null: no history) plus when
   the bureau answered. Null for the sample path (no real report). */
export function reportScores(report: unknown): { scores: Record<string, number | null>; fetchedAt: string } | null {
  const r = report as { sample?: unknown; bureau?: unknown; score?: unknown; fetchedAt?: unknown; reports?: unknown } | null;
  if (!r || typeof r !== 'object' || r.sample !== false) return null;
  const list = r.bureau === 'both' && Array.isArray(r.reports) ? r.reports : [r];
  const scores: Record<string, number | null> = {};
  for (const x of list as { bureau?: unknown; score?: unknown }[]) {
    if (x && (x.bureau === 'crif' || x.bureau === 'transunion')) scores[x.bureau] = scoreOf(x.score);
  }
  if (!Object.keys(scores).length) return null;
  const t = Date.parse(String(r.fetchedAt || ''));
  return { scores, fetchedAt: new Date(Number.isFinite(t) ? t : Date.now()).toISOString() };
}
