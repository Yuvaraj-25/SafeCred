import { ORDER_TTL_S, razorpayConfig, siteUrl } from '../_lib/config.js';
import { createOrder as createRazorpayOrder } from '../_lib/razorpay.js';
import { keyedHash } from '../_lib/crypto.js';
import { rateLimit, verifyTurnstile } from '../_lib/guard.js';
import { HttpError, clientIp, handle, json, log, readJson, requireSameOrigin } from '../_lib/http.js';
import { K, RZP_ORDER_RE, newOrder, payableOf, saveOrder, type Order } from '../_lib/orders.js';
import { getStore } from '../_lib/store.js';
import { recordCibilRequest, saveDiscount, saveGatewayOrderId, updateCibilStatus } from '../_lib/cibil-records.js';
import { priceOrder, rewardsPending, settleRewards, spendWallet } from '../_lib/referrals.js';
import { bearerFrom, supabaseConfigured, userFromToken } from '../_lib/supabase.js';
import { validateOrderInput } from '../_lib/validate.js';

export const POST = handle(async (request) => {
  requireSameOrigin(request);
  const store = getStore();
  const ip = clientIp(request);
  // generous backstop per connection for everyone, so nobody (logged in or not) can flood from one place
  await rateLimit(store, `order-ip-all:${ip}`, 100, 600);

  // a logged-in buyer is identified by their verified Supabase account, which a client cannot fake
  let userId: string | null = null;
  const bearer = bearerFrom(request);
  if (bearer && supabaseConfigured()) {
    try { const u = await userFromToken(bearer); userId = u ? u.id : null; } catch { userId = null; }
  }
  // DSAs and connectors order many reports from shared office connections: count them per account, not per connection.
  // Guests keep the strict per-connection limit.
  if (userId) await rateLimit(store, `order-user:${userId}`, 60, 3600);
  else await rateLimit(store, `order-ip:${ip}`, 10, 600);

  const body = await readJson(request);
  const input = validateOrderInput(body);
  // ordering for a customer needs a login, so every such order is tied to the account that declared the customer's consent
  if (input.consentFor === 'client' && !userId) throw new HttpError(401, 'login_required', 'Please log in to order a report for your customer.');
  await verifyTurnstile(body.turnstileToken, ip);
  // shared and per-phone quotas only count requests that passed validation and the bot check,
  // so junk or bot traffic cannot use them up and lock real customers out
  await rateLimit(store, 'order-all', Number(process.env.ORDER_GLOBAL_LIMIT_PER_10MIN) || 300, 600);
  const phoneKey = keyedHash('phone:' + input.phone);
  await rateLimit(store, `order-phone:${phoneKey.slice(0, 32)}`, 6, 3600);

  const site = siteUrl(request);
  if (!site) throw new HttpError(503, 'payments_unavailable', 'Payments are not available right now.');

  // a friend's referral code or the buyer's wallet (both off unless REFERRALS_ENABLED): decided here, never by the browser
  const pricing = await priceOrder(input, userId);
  const { order, token } = newOrder(input, userId, pricing);
  if (order.wallet && userId) await spendWallet(userId, order.id);
  try {
    await saveOrder(store, order);
  } catch (e) {
    // the order could not be kept: give the wallet money straight back
    if (order.wallet) { order.status = 'CREATE_FAILED'; await settleRewards(order); }
    throw e;
  }

  // keep a copy of every submission in the database (guests too); a logged-in buyer is linked to their account
  const recorded = await recordCibilRequest(order, input, { userId, followup: input.followup });
  if (recorded && order.discount) await saveDiscount(order);

  // the order could not be opened at the gateway: mark it, so it is never charged or retried, and say so plainly
  const createFailed = async (event: string, extra: Record<string, unknown> = {}): Promise<never> => {
    order.status = 'CREATE_FAILED';
    await settleRewards(order); // wallet money used on it goes back
    await saveOrder(store, order);
    // the cron finishes giving wallet money back, and saves the database copy if that failed
    if (rewardsPending(order) || order.dbRetry) await store.zadd(K.pending, Date.now(), order.id);
    if (recorded) await updateCibilStatus(order);
    log('error', event, { orderId: order.id, gateway: order.gateway, ...extra });
    throw new HttpError(502, 'gateway_error', 'Could not start the payment. Please try again.');
  };

  return razorpayCheckout(order, token, createFailed, recorded);
});

/* Razorpay: open an order at Razorpay for exactly the price charged (list price less any referral or wallet
   discount), tied to ours by its receipt. The browser gets only
   the public key id and Razorpay's order id; the secret never leaves the server. The payment is confirmed later by
   reading it back from Razorpay (status check, webhook or cron), never from what the browser says. */
async function razorpayCheckout(order: Order, token: string, createFailed: (event: string, extra?: Record<string, unknown>) => Promise<never>, recorded: boolean) {
  const store = getStore();
  let ro: any;
  try {
    ro = await createRazorpayOrder({
      amount: payableOf(order) * 100,
      currency: 'INR',
      receipt: order.id,
      notes: { order_id: order.id, product: order.bureau }
    });
  } catch (e) {
    const err = e as { status?: unknown; code?: unknown } | null | undefined;
    return createFailed('order_create_failed', { status: err && err.status, code: err && err.code });
  }
  if (!ro || typeof ro.id !== 'string' || !RZP_ORDER_RE.test(ro.id) || ro.receipt !== order.id || Number(ro.amount) !== payableOf(order) * 100 || ro.currency !== 'INR') {
    return createFailed('order_create_bad_response');
  }
  order.gwOrderId = ro.id;
  await saveOrder(store, order);
  await store.set(K.gw(ro.id), order.id, ORDER_TTL_S);
  if (recorded) await saveGatewayOrderId(order);
  await store.zadd(K.pending, Date.now(), order.id);
  log('info', 'order_created', { orderId: order.id, bureau: order.bureau, amount: payableOf(order), discount: order.discountKind || null, consentFor: order.consentFor, loggedIn: Boolean(order.orderedBy), gateway: 'razorpay' });
  const cfg = razorpayConfig();
  return json(201, {
    orderId: order.id,
    accessToken: token,
    gateway: 'razorpay',
    keyId: cfg.keyId,
    gatewayOrderId: ro.id,
    mode: cfg.mode,
    amount: payableOf(order),
    listAmount: order.amount,
    discount: order.discount || 0,
    expiresAt: order.expiresAt
  });
}
