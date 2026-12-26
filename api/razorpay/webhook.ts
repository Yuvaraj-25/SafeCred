import { ORDER_ID_RE } from '../_lib/config.js';
import { verifyWebhookSignature } from '../_lib/razorpay.js';
import { sha256 } from '../_lib/crypto.js';
import { handle, json, log } from '../_lib/http.js';
import { K, RZP_ORDER_RE, syncOrder } from '../_lib/orders.js';
import { getStore } from '../_lib/store.js';

// Razorpay webhook (set in the Razorpay dashboard with the secret in RAZORPAY_WEBHOOK_SECRET).
// It only tells us which order changed. Its contents are never trusted: the order and payment are always read back
// from Razorpay's API with the secret key before anything is updated.
const PAYMENT_EVENTS = ['payment.captured', 'payment.authorized', 'order.paid'];

export const POST = handle(async (request) => {
  const raw = await request.text();
  if (Buffer.byteLength(raw) > 64 * 1024) return json(413, { error: 'payload_too_large' });
  if (!verifyWebhookSignature(raw, request.headers.get('x-razorpay-signature'))) {
    log('warn', 'webhook_bad_signature', { gateway: 'razorpay' });
    return json(401, { error: 'invalid_signature' });
  }

  let evt: any;
  try { evt = JSON.parse(raw); } catch { return json(400, { error: 'bad_json' }); }
  const p = (evt && evt.payload) || {};
  const pay = p.payment && p.payment.entity;
  const ord = p.order && p.order.entity;
  const ref = p.refund && p.refund.entity;

  const store = getStore();
  // our order id: the order's receipt, or our own map from Razorpay's order id
  let orderId: string | null = ord && typeof ord.receipt === 'string' && ORDER_ID_RE.test(ord.receipt) ? ord.receipt : null;
  const rzpOrderId = (pay && pay.order_id) || (ord && ord.id);
  if (!orderId && typeof rzpOrderId === 'string' && RZP_ORDER_RE.test(rzpOrderId)) orderId = await store.get(K.gw(rzpOrderId));
  if (!orderId || !ORDER_ID_RE.test(orderId)) return json(200, { ok: true, ignored: true });

  const fingerprint = sha256(['rzp', evt.event, orderId, pay && pay.id, pay && pay.status, ref && ref.id, ref && ref.status].join('|'));
  if (await store.get(K.evt(fingerprint))) return json(200, { ok: true, duplicate: true });

  const paymentEvent = PAYMENT_EVENTS.includes(evt && evt.event);
  const r = await syncOrder(store, orderId, { reopenExpired: paymentEvent });
  if (r.busy) return json(503, { error: 'busy' }, { 'retry-after': '5' });
  if (!r.order) {
    log('warn', 'webhook_unknown_order', { orderId, type: evt && evt.event, gateway: 'razorpay' });
    return json(200, { ok: true, unknown: true });
  }
  // Razorpay said captured but its API does not show it yet: ask it to send the webhook again
  if ((evt.event === 'payment.captured' || evt.event === 'order.paid') && r.order.status === 'CREATED') {
    log('warn', 'webhook_success_not_yet_visible', { orderId, gateway: 'razorpay' });
    return json(503, { error: 'not_yet_visible' }, { 'retry-after': '30' });
  }
  await store.set(K.evt(fingerprint), '1', 7 * 86400);
  log('info', 'webhook_processed', { orderId, type: evt.event, status: r.order.status, gateway: 'razorpay' });
  return json(200, { ok: true });
});
