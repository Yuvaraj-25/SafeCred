import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';

process.env.CM_STORE = 'memory';
process.env.DATA_ENC_KEY = randomBytes(32).toString('base64');
process.env.RAZORPAY_KEY_ID = 'rzp_test_abc123';
process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_xyz';
process.env.RAZORPAY_WEBHOOK_SECRET = 'rzp_webhook_secret';
process.env.SITE_URL = 'https://credmates.test';
process.env.CRON_SECRET = 'cron_test_secret';
delete process.env.PAYMENT_GATEWAY;
delete process.env.VERCEL_ENV;
delete process.env.TURNSTILE_SECRET_KEY;
delete process.env.TURNSTILE_SITE_KEY;

const { resetStoreForTests, getStore } = await import('../api/_lib/store.js');
const { setReportProvider, liveBureauAllowed } = await import('../api/_lib/bureau.js');
const { GET: configGET } = await import('../api/cibil/config.js');
const { POST: orderPOST } = await import('../api/cibil/order.js');
const { POST: statusPOST } = await import('../api/cibil/status.js');
const { POST: webhookPOST } = await import('../api/razorpay/webhook.js');
const { loadOrder, saveOrder } = await import('../api/_lib/orders.js');

// ---- fake Razorpay API ----
let rz;
let reportCalls;
const realFetch = globalThis.fetch;
const AUTH = 'Basic ' + Buffer.from('rzp_test_abc123:rzp_secret_xyz').toString('base64');
function resetFake() {
  rz = { orders: new Map(), payments: new Map(), refunds: new Map(), calls: [], failCreate: false, refundStatus: 'pending', amountOverride: null, receiptOverride: null, n: 0 };
}
const id = (p) => p + '_' + (++rz.n).toString(36).padStart(8, '0') + 'AbC';
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.host !== 'api.razorpay.com') return realFetch(url, init);
  const method = init.method || 'GET';
  const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
  rz.calls.push({ method, path: u.pathname, body });
  assert.equal(init.headers.authorization, AUTH, 'every call is made with the secret key, server side');
  const ok = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  let m;
  if (method === 'POST' && u.pathname === '/v1/orders') {
    if (rz.failCreate) return ok({ error: { code: 'SERVER_ERROR' } }, 500);
    const o = { id: id('order'), entity: 'order', amount: body.amount, currency: body.currency, receipt: body.receipt, status: 'created', notes: body.notes, created_at: Math.floor(Date.now() / 1000) };
    rz.orders.set(o.id, o);
    rz.payments.set(o.id, []);
    return ok(o);
  }
  if ((m = u.pathname.match(/^\/v1\/orders\/([^/]+)$/)) && method === 'GET') {
    const o = rz.orders.get(m[1]);
    if (!o) return ok({ error: { code: 'BAD_REQUEST_ERROR' } }, 400);
    return ok({ ...o, amount: rz.amountOverride ?? o.amount, receipt: rz.receiptOverride ?? o.receipt });
  }
  if ((m = u.pathname.match(/^\/v1\/orders\/([^/]+)\/payments$/))) {
    const items = rz.payments.get(m[1]) || [];
    return ok({ entity: 'collection', count: items.length, items });
  }
  if ((m = u.pathname.match(/^\/v1\/payments\/([^/]+)\/capture$/)) && method === 'POST') {
    for (const list of rz.payments.values()) {
      const p = list.find((x) => x.id === m[1]);
      if (p) {
        assert.equal(body.amount, p.amount, 'captures exactly the authorised amount');
        p.status = 'captured';
        rz.orders.get(p.order_id).status = 'paid';
        return ok(p);
      }
    }
    return ok({ error: { code: 'BAD_REQUEST_ERROR' } }, 400);
  }
  if ((m = u.pathname.match(/^\/v1\/payments\/([^/]+)\/refund$/)) && method === 'POST') {
    const r = { id: id('rfnd'), entity: 'refund', payment_id: m[1], amount: body.amount, receipt: body.receipt, status: rz.refundStatus, notes: body.notes };
    rz.refunds.set(r.id, r);
    return ok(r);
  }
  if ((m = u.pathname.match(/^\/v1\/payments\/([^/]+)\/refunds$/))) {
    const items = [...rz.refunds.values()].filter((r) => r.payment_id === m[1]);
    return ok({ entity: 'collection', count: items.length, items });
  }
  if ((m = u.pathname.match(/^\/v1\/payments\/([^/]+)\/refunds\/([^/]+)$/))) return ok(rz.refunds.get(m[2]));
  return ok({ error: { code: 'NOT_FOUND' } }, 404);
};

function payRz(rzpOrderId, { status = 'captured', amount, method = 'upi' } = {}) {
  const o = rz.orders.get(rzpOrderId);
  const p = { id: id('pay'), entity: 'payment', order_id: rzpOrderId, amount: amount ?? o.amount, currency: 'INR', status, method, created_at: Math.floor(Date.now() / 1000) + rz.n };
  rz.payments.get(rzpOrderId).push(p);
  if (status === 'captured') o.status = 'paid';
  return p;
}

// ---- request helpers ----
const ORIGIN = 'https://credmates.test';
let ipN = 0, phoneN = 0;
function req(path, body) {
  return new Request('https://credmates.test' + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-real-ip': `10.1.0.${++ipN}` }, body: JSON.stringify(body) });
}
async function createOrder(extra = {}) {
  phoneN += 1;
  const res = await orderPOST(req('/api/cibil/order', { bureau: 'crif', name: 'Rahul Sharma', pan: 'ABCPE1234F', phone: '97' + String(10000000 + phoneN).slice(-8), gender: 'male', consent: true, ...extra }));
  return { res, body: await res.json() };
}
async function status(orderId, token) {
  await getStore().del(`cm:sync:${orderId}`);
  const res = await statusPOST(req('/api/cibil/status', { orderId, token }));
  return { res, body: await res.json() };
}
function hook(payload, secret = 'rzp_webhook_secret') {
  const raw = JSON.stringify(payload);
  const sig = createHmac('sha256', secret).update(raw).digest('hex');
  return new Request('https://credmates.test/api/razorpay/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig }, body: raw });
}
const captured = (p) => ({ entity: 'event', event: 'payment.captured', payload: { payment: { entity: p } } });

beforeEach(() => {
  resetStoreForTests();
  resetFake();
  reportCalls = 0;
  setReportProvider(async () => { reportCalls += 1; return { sample: true }; });
});

// ---- tests ----
test('with Razorpay keys set, new orders go to Razorpay in test mode', async () => {
  const j = await (await configGET(new Request('https://credmates.test/api/cibil/config'))).json();
  assert.deepEqual(j, { enabled: true, gateway: 'razorpay', mode: 'sandbox', turnstileSiteKey: null });
});

test('Razorpay is the only gateway: the old PAYMENT_GATEWAY=cashfree switch no longer does anything', async () => {
  process.env.PAYMENT_GATEWAY = 'cashfree';
  try {
    const j = await (await configGET(new Request('https://credmates.test/api/cibil/config'))).json();
    assert.equal(j.gateway, 'razorpay');
    assert.equal(j.enabled, true);
    const { res, body } = await createOrder();
    assert.equal(res.status, 201);
    assert.equal(body.gateway, 'razorpay');
  } finally { delete process.env.PAYMENT_GATEWAY; }
});

// an order placed through Cashfree before the switch: no gateway mark, no Razorpay order id, no live mark
async function olderCashfreeOrder(change) {
  const { body } = await createOrder();
  const o = await loadOrder(getStore(), body.orderId);
  delete o.gateway; delete o.gwOrderId; delete o.live;
  change(o);
  await saveOrder(getStore(), o);
  rz.calls.length = 0;
  return body;
}

test('an older unpaid Cashfree order is closed without calling any gateway', async () => {
  const body = await olderCashfreeOrder(() => {});
  const v = (await status(body.orderId, body.accessToken)).body;
  assert.equal(v.state, 'EXPIRED');
  assert.equal(rz.calls.length, 0, 'Razorpay is not asked about a Cashfree order');
  assert.equal(reportCalls, 0);
});

test('an older Cashfree order that needs a refund is held for a refund by hand in the Cashfree dashboard', async () => {
  const body = await olderCashfreeOrder((o) => {
    o.status = 'REFUND_PENDING'; o.fulfil = 'FAILED';
    o.payment = { id: '5550001', method: 'UPI', paidAt: new Date().toISOString() };
    o.refund = { id: 'rf_' + o.id.slice(3), amount: 149, status: 'RETRY', note: 'Credit report could not be generated', attempts: 0 };
  });
  const v = (await status(body.orderId, body.accessToken)).body;
  assert.equal(v.state, 'REVIEW');
  assert.equal(rz.calls.length, 0, 'no refund is tried at Razorpay for a Cashfree payment');
  assert.equal((await loadOrder(getStore(), body.orderId)).reviewReason, 'cashfree_refund_manual');
});

test('an older Cashfree order held for its paid amount stays held (it cannot be checked again)', async () => {
  const body = await olderCashfreeOrder((o) => { o.status = 'REVIEW'; o.reviewReason = 'payment_amount_mismatch'; });
  assert.equal((await status(body.orderId, body.accessToken)).body.state, 'REVIEW');
  assert.equal(rz.calls.length, 0);
});

test('the price is set by the server; the browser gets only the public key and Razorpay order id', async () => {
  const { res, body } = await createOrder({ bureau: 'transunion', amount: 1 });
  assert.equal(res.status, 201);
  assert.equal(body.gateway, 'razorpay');
  assert.equal(body.amount, 199);
  assert.equal(body.keyId, 'rzp_test_abc123');
  assert.match(body.gatewayOrderId, /^order_/);
  assert.equal(body.mode, 'sandbox');
  assert.ok(!JSON.stringify(body).includes('rzp_secret_xyz'), 'the secret never reaches the browser');
  const sent = rz.calls.find((c) => c.path === '/v1/orders').body;
  assert.equal(sent.amount, 19900, 'paise');
  assert.equal(sent.currency, 'INR');
  assert.equal(sent.receipt, body.orderId);
  assert.ok(!JSON.stringify(sent).includes('ABCPE1234F'), 'PAN is never sent to the gateway');
  const o = await loadOrder(getStore(), body.orderId);
  assert.equal(o.gateway, 'razorpay');
  assert.equal(o.gwOrderId, body.gatewayOrderId);
  assert.equal(o.live, false, 'a test key never makes a live order');
});

test('gateway failure returns a clean error and the order is closed', async () => {
  rz.failCreate = true;
  const { res, body } = await createOrder();
  assert.equal(res.status, 502);
  assert.equal(body.error, 'gateway_error');
});

test('happy path: unpaid, then captured, then the report is ready (delivered once)', async () => {
  const { body } = await createOrder();
  assert.equal((await status(body.orderId, body.accessToken)).body.state, 'AWAITING_PAYMENT');
  payRz(body.gatewayOrderId);
  const v = (await status(body.orderId, body.accessToken)).body;
  assert.equal(v.state, 'READY');
  assert.equal(v.gatewayOrderId, body.gatewayOrderId, 'the customer sees the Razorpay order number to quote');
  assert.equal(v.payment.method, 'UPI');
  assert.match(v.payment.id, /^pay_/);
  assert.equal(v.paid, 149);
  await status(body.orderId, body.accessToken);
  assert.equal(reportCalls, 1);
});

test('an authorised payment is captured by the server for exactly its amount, then delivered', async () => {
  const { body } = await createOrder();
  payRz(body.gatewayOrderId, { status: 'authorized' });
  const v = (await status(body.orderId, body.accessToken)).body;
  assert.equal(v.state, 'READY');
  assert.ok(rz.calls.some((c) => c.path.endsWith('/capture')));
});

test('a failed attempt shows as unpaid and can be retried on the same order', async () => {
  const { body } = await createOrder();
  payRz(body.gatewayOrderId, { status: 'failed' });
  const v1 = (await status(body.orderId, body.accessToken)).body;
  assert.equal(v1.state, 'AWAITING_PAYMENT');
  assert.equal(v1.attempt, 'FAILED');
  payRz(body.gatewayOrderId);
  assert.equal((await status(body.orderId, body.accessToken)).body.state, 'READY');
});

test('amount or receipt tampering at the gateway is caught and never delivered', async () => {
  let { body } = await createOrder();
  rz.amountOverride = 100;
  payRz(body.gatewayOrderId, { amount: 100 });
  assert.equal((await status(body.orderId, body.accessToken)).body.state, 'REVIEW');
  rz.amountOverride = null;
  ({ body } = await createOrder());
  rz.receiptOverride = 'cm_' + 'f'.repeat(24);
  payRz(body.gatewayOrderId);
  assert.equal((await status(body.orderId, body.accessToken)).body.state, 'REVIEW');
  rz.receiptOverride = null;
  ({ body } = await createOrder());
  payRz(body.gatewayOrderId, { status: 'authorized', amount: 100 }); // far below the price: held, never captured
  assert.equal((await status(body.orderId, body.accessToken)).body.state, 'REVIEW');
  assert.ok(!rz.calls.some((c) => c.path.endsWith('/capture')));
  assert.equal(reportCalls, 0);
});

test('webhook: missing or wrong signature is rejected', async () => {
  const { body } = await createOrder();
  const p = payRz(body.gatewayOrderId);
  assert.equal((await webhookPOST(hook(captured(p), 'wrong_secret'))).status, 401);
  const unsigned = new Request('https://credmates.test/api/razorpay/webhook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(captured(p)) });
  assert.equal((await webhookPOST(unsigned)).status, 401);
  assert.equal(reportCalls, 0);
});

test('webhook: a signed "captured" event without a real payment cannot mark the order paid', async () => {
  const { body } = await createOrder();
  const fake = { id: 'pay_fake0001', order_id: body.gatewayOrderId, amount: 14900, currency: 'INR', status: 'captured' };
  const res = await webhookPOST(hook(captured(fake)));
  assert.equal(res.status, 503, 'asks Razorpay to retry until its API shows the payment');
  assert.equal((await loadOrder(getStore(), body.orderId)).status, 'CREATED');
  assert.equal(reportCalls, 0);
});

test('webhook confirms a payment even if the customer closed the tab; duplicates are skipped', async () => {
  const { body } = await createOrder();
  const p = payRz(body.gatewayOrderId);
  assert.equal((await webhookPOST(hook(captured(p)))).status, 200);
  assert.equal((await loadOrder(getStore(), body.orderId)).fulfil, 'DONE');
  const again = await (await webhookPOST(hook(captured(p)))).json();
  assert.equal(again.duplicate, true);
  assert.equal(reportCalls, 1);
  const other = await (await webhookPOST(hook(captured({ ...p, order_id: 'order_unknown123' })))).json();
  assert.equal(other.ignored, true);
});

test('a report that cannot be made is refunded once; a retry after a lost reply never refunds twice', async () => {
  setReportProvider(async () => { const e = new Error('no record'); e.permanent = true; e.code = 'no_record'; throw e; });
  const { body } = await createOrder();
  payRz(body.gatewayOrderId);
  const v = (await status(body.orderId, body.accessToken)).body;
  assert.equal(v.state, 'REFUND_PENDING');
  assert.equal(rz.refunds.size, 1);
  const r = [...rz.refunds.values()][0];
  assert.equal(r.amount, 14900);
  // simulate a lost reply: the order forgets the refund was created, and tries again
  const o = await loadOrder(getStore(), body.orderId);
  o.refund.status = 'RETRY';
  delete o.refund.gwId;
  await saveOrder(getStore(), o);
  await status(body.orderId, body.accessToken);
  assert.equal(rz.refunds.size, 1, 'the existing refund is found by its receipt');
  r.status = 'processed';
  assert.equal((await status(body.orderId, body.accessToken)).body.state, 'REFUNDED');
});

test('an unpaid order expires after the checkout window; a late payment is picked up by the webhook', async () => {
  const { body } = await createOrder();
  const o = await loadOrder(getStore(), body.orderId);
  o.expiresAt = Date.now() - 20 * 60 * 1000;
  await saveOrder(getStore(), o);
  assert.equal((await status(body.orderId, body.accessToken)).body.state, 'EXPIRED');
  const p = payRz(body.gatewayOrderId);
  assert.equal((await webhookPOST(hook(captured(p)))).status, 200);
  assert.equal((await status(body.orderId, body.accessToken)).body.state, 'READY', 'the money is not kept without a report');
});

test('a test-mode payment never charges the bureau, even on the production site', () => {
  const prev = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = 'production';
  try {
    assert.equal(liveBureauAllowed(false), false);
    assert.equal(liveBureauAllowed(true), true);
    assert.equal(liveBureauAllowed(undefined), false, 'an older order without the live mark never calls the paid bureau');
  } finally {
    if (prev === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = prev;
  }
  assert.equal(liveBureauAllowed(true), false, 'and never outside production');
});
