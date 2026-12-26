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
delete process.env.VERCEL_ENV;
delete process.env.TURNSTILE_SECRET_KEY;
delete process.env.TURNSTILE_SITE_KEY;

const { resetStoreForTests, getStore } = await import('../api/_lib/store.js');
const { setReportProvider } = await import('../api/_lib/bureau.js');
const { GET: configGET } = await import('../api/cibil/config.js');
const { POST: orderPOST } = await import('../api/cibil/order.js');
const { POST: statusPOST } = await import('../api/cibil/status.js');
const { POST: webhookPOST } = await import('../api/razorpay/webhook.js');
const { GET: cronGET } = await import('../api/cron/reconcile.js');
const { loadOrder } = await import('../api/_lib/orders.js');

// ---- fake Razorpay + Turnstile ----
let rz;
const realFetch = globalThis.fetch;
function resetFake() {
  rz = { orders: new Map(), payments: new Map(), refunds: new Map(), calls: [], failCreate: false, refundStatus: 'pending', turnstileOk: true, amountOverride: null, n: 0 };
}
const newId = (p) => p + '_' + (++rz.n).toString(36).padStart(8, '0') + 'AbC';
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const method = init.method || 'GET';
  const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
  rz.calls.push({ method, path: u.pathname, body, headers: init.headers });
  const ok = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (u.host === 'challenges.cloudflare.com') return ok({ success: rz.turnstileOk });
  if (u.host !== 'api.razorpay.com') return realFetch(url, init);
  let m;
  if (method === 'POST' && u.pathname === '/v1/orders') {
    if (rz.failCreate) return ok({ error: { code: 'SERVER_ERROR' } }, 500);
    const o = { id: newId('order'), entity: 'order', amount: body.amount, currency: body.currency, receipt: body.receipt, status: 'created', notes: body.notes };
    rz.orders.set(o.id, o);
    rz.payments.set(o.id, []);
    return ok(o);
  }
  if ((m = u.pathname.match(/^\/v1\/orders\/([^/]+)$/)) && method === 'GET') {
    const o = rz.orders.get(m[1]);
    if (!o) return ok({ error: { code: 'BAD_REQUEST_ERROR' } }, 400);
    return ok({ ...o, amount: rz.amountOverride ?? o.amount });
  }
  if ((m = u.pathname.match(/^\/v1\/orders\/([^/]+)\/payments$/))) {
    const items = rz.payments.get(m[1]) || [];
    return ok({ entity: 'collection', count: items.length, items });
  }
  if ((m = u.pathname.match(/^\/v1\/payments\/([^/]+)\/refund$/)) && method === 'POST') {
    const r = { id: newId('rfnd'), entity: 'refund', payment_id: m[1], amount: body.amount, receipt: body.receipt, status: rz.refundStatus };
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

// the Razorpay order that belongs to our order id
const rzOrder = (orderId) => [...rz.orders.values()].find((o) => o.receipt === orderId);
// a payment on our order; amount in rupees (default: the order's own amount); status as Razorpay names it
function pay(orderId, { status = 'captured', amount } = {}) {
  const o = rzOrder(orderId);
  const p = { id: newId('pay'), entity: 'payment', order_id: o.id, amount: amount === undefined ? o.amount : Math.round(amount * 100), currency: 'INR', status, method: 'upi', created_at: Math.floor(Date.now() / 1000) + rz.n };
  rz.payments.get(o.id).push(p);
  if (status === 'captured') o.status = 'paid';
  return p;
}

// ---- request helpers ----
const ORIGIN = 'https://credmates.test';
let ipCounter = 0;
function req(path, body, { origin = ORIGIN, type = 'application/json', ip, headers = {}, method = 'POST' } = {}) {
  return new Request('https://credmates.test' + path, {
    method,
    headers: { ...(type ? { 'content-type': type } : {}), ...(origin ? { origin } : {}), 'x-real-ip': ip || `10.0.0.${++ipCounter}`, ...headers },
    body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
}
const VALID = { bureau: 'crif', name: 'Rahul Sharma', pan: 'ABCPE1234F', phone: '9876543210', gender: 'male', consent: true };
let phoneN = 0;
function details(extra = {}) {
  phoneN += 1;
  return { ...VALID, phone: '98' + String(10000000 + phoneN).slice(-8), ...extra };
}
async function createOrder(extra = {}, opts) {
  const res = await orderPOST(req('/api/cibil/order', details(extra), opts));
  return { res, body: await res.json() };
}
async function status(orderId, token) {
  await getStore().del(`cm:sync:${orderId}`);
  const res = await statusPOST(req('/api/cibil/status', { orderId, token }));
  return { res, body: await res.json() };
}
function signed(payload) {
  const raw = JSON.stringify(payload);
  const sig = createHmac('sha256', 'rzp_webhook_secret').update(raw).digest('hex');
  return new Request('https://credmates.test/api/razorpay/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig }, body: raw });
}
const capturedEvt = (p) => ({ entity: 'event', event: 'payment.captured', payload: { payment: { entity: p } } });
const refundOf = (orderId) => [...rz.refunds.values()].find((r) => r.receipt === 'rf_' + orderId.slice(3));

beforeEach(() => {
  resetStoreForTests();
  resetFake();
  setReportProvider(async () => ({ sample: true }));
});

// ---- tests ----
test('config reports enabled sandbox checkout', async () => {
  const j = await (await configGET(new Request('https://credmates.test/api/cibil/config'))).json();
  assert.deepEqual(j, { enabled: true, gateway: 'razorpay', mode: 'sandbox', turnstileSiteKey: null });
});

test('Turnstile shows only when the server can verify it; a half setup never shows an unchecked widget', async () => {
  const cfg = async () => (await configGET(new Request('https://credmates.test/api/cibil/config'))).json();
  const errs = []; const orig = console.error; console.error = (l) => errs.push(String(l));
  try {
    process.env.TURNSTILE_SITE_KEY = 'ts_site';
    assert.deepEqual(await cfg(), { enabled: true, gateway: 'razorpay', mode: 'sandbox', turnstileSiteKey: null }); // site key only: widget hidden, orders still work
    assert.equal((await createOrder()).res.status, 201);
    process.env.TURNSTILE_SECRET_KEY = 'ts_secret';
    assert.deepEqual(await cfg(), { enabled: true, gateway: 'razorpay', mode: 'sandbox', turnstileSiteKey: 'ts_site' }); // both: shown and enforced
    assert.equal((await createOrder()).res.status, 403);
    delete process.env.TURNSTILE_SITE_KEY;
    assert.deepEqual(await cfg(), { enabled: false, gateway: 'razorpay', mode: 'sandbox', turnstileSiteKey: null }); // secret only: payments off instead of refusing after the form
  } finally {
    console.error = orig;
    delete process.env.TURNSTILE_SITE_KEY; delete process.env.TURNSTILE_SECRET_KEY;
  }
  assert.ok(errs.some((l) => /turnstile_misconfigured/.test(l)), 'half setup is logged as an error');
});

test('price is set by the server, not the browser', async () => {
  const { res, body } = await createOrder({ bureau: 'transunion', amount: 1, order_amount: 1 });
  assert.equal(res.status, 201);
  assert.equal(body.amount, 199);
  assert.equal(rzOrder(body.orderId).amount, 19900);
  assert.match(body.orderId, /^cm_[a-f0-9]{24}$/);
  assert.ok(body.accessToken.length >= 40);
  const sent = rz.calls.find((c) => c.path === '/v1/orders').body;
  assert.equal(sent.receipt, body.orderId);
  assert.ok(!JSON.stringify(sent).includes('ABCPE1234F'), 'PAN must not be sent to the gateway');
});

test('gender is required for TransUnion and Both, optional for CRIF', async () => {
  for (const bureau of ['transunion', 'both']) {
    for (const gender of [undefined, '', 'other', 'M', 5]) {
      const { res, body } = await createOrder({ bureau, gender });
      assert.equal(res.status, 422, bureau + ' ' + gender);
      assert.ok(body.fields.gender);
    }
    assert.equal((await createOrder({ bureau, gender: 'female' })).res.status, 201);
  }
  assert.equal((await createOrder({ bureau: 'crif', gender: undefined })).res.status, 201);
});

test('PAN, name and phone are encrypted at rest', async () => {
  const { body } = await createOrder();
  const raw = await getStore().get(`cm:order:${body.orderId}`);
  assert.ok(!raw.includes('ABCPE1234F') && !raw.includes('Rahul'));
  assert.ok(raw.includes('ABCPE****F'));
  assert.equal(JSON.parse(raw).dbRetry, undefined, 'no database set up: nothing to copy later');
});

test('invalid input is rejected with field errors', async () => {
  for (const [bad, field] of [[{ bureau: 'gold' }, 'bureau'], [{ pan: 'ABCDE1234F' }, 'pan'], [{ pan: 'abc' }, 'pan'], [{ phone: '1234567890' }, 'phone'], [{ name: 'R' }, 'name'], [{ name: '<script>x</script>' }, 'name'], [{ consent: 'yes' }, 'consent'], [{ bureau: '__proto__' }, 'bureau']]) {
    const { res, body } = await createOrder(bad);
    assert.equal(res.status, 422, JSON.stringify(bad));
    assert.ok(body.fields[field], field);
  }
  assert.equal(rz.orders.size, 0);
});

test('cross-site, missing origin, wrong content type, bad JSON and oversized bodies are refused', async () => {
  assert.equal((await orderPOST(req('/api/cibil/order', details(), { origin: 'https://evil.test' }))).status, 403);
  assert.equal((await orderPOST(req('/api/cibil/order', details(), { origin: null }))).status, 403);
  assert.equal((await orderPOST(req('/api/cibil/order', details(), { type: 'text/plain' }))).status, 415);
  assert.equal((await orderPOST(req('/api/cibil/order', '{bad'))).status, 400);
  assert.equal((await orderPOST(req('/api/cibil/order', '[1,2]'))).status, 400);
  assert.equal((await orderPOST(req('/api/cibil/order', { ...details(), pad: 'x'.repeat(5000) }))).status, 413);
});

test('order creation is rate limited per IP and per phone', async () => {
  let last;
  for (let i = 0; i < 11; i++) last = await orderPOST(req('/api/cibil/order', details(), { ip: '1.2.3.4' }));
  assert.equal(last.status, 429);
  assert.ok(last.headers.get('retry-after'));
  for (let i = 0; i < 7; i++) last = await orderPOST(req('/api/cibil/order', { ...VALID, phone: '9000000001' }));
  assert.equal(last.status, 429);
});

test('rejected requests do not use up the shared or per-phone order quotas', async () => {
  process.env.ORDER_GLOBAL_LIMIT_PER_10MIN = '3';
  try {
    for (let i = 0; i < 3; i++) assert.equal((await orderPOST(req('/api/cibil/order', '{bad', { ip: '10.9.8.' + i }))).status, 400);
    assert.equal((await createOrder()).res.status, 201);
  } finally {
    delete process.env.ORDER_GLOBAL_LIMIT_PER_10MIN;
  }
  process.env.TURNSTILE_SECRET_KEY = 'ts_secret';
  try {
    rz.turnstileOk = false;
    for (let i = 0; i < 7; i++) assert.equal((await orderPOST(req('/api/cibil/order', { ...VALID, phone: '9000000002', turnstileToken: 'bad' }, { ip: '10.9.9.' + i }))).status, 403);
    rz.turnstileOk = true;
    assert.equal((await orderPOST(req('/api/cibil/order', { ...VALID, phone: '9000000002', turnstileToken: 'good' }, { ip: '10.9.7.1' }))).status, 201);
  } finally {
    delete process.env.TURNSTILE_SECRET_KEY;
  }
});

test('gateway failure returns a clean error and nothing is charged', async () => {
  rz.failCreate = true;
  const { res, body } = await createOrder();
  assert.equal(res.status, 502);
  assert.equal(body.error, 'gateway_error');
  assert.ok(!('stack' in body));
});

test('status needs the private token (no access by order ID alone)', async () => {
  const { body } = await createOrder();
  assert.equal((await status(body.orderId, 'wrong')).res.status, 404);
  assert.equal((await status('cm_000000000000000000000000', body.accessToken)).res.status, 404);
  assert.equal((await status('../etc', body.accessToken)).res.status, 404);
});

test('happy path: unpaid -> pending -> paid and report ready', async () => {
  const { body: o } = await createOrder({ bureau: 'both' });
  let s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'AWAITING_PAYMENT');
  assert.equal(s.body.report, null);

  const pending = pay(o.orderId, { status: 'created' });
  s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'PENDING');

  pending.status = 'captured';
  s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'READY');
  assert.equal(s.body.amount, 299);
  assert.equal(s.body.payment.method, 'UPI');
  assert.equal(s.body.payment.id, pending.id);
  assert.equal(s.body.customer.pan, 'ABCPE****F');
  assert.equal(s.body.customer.name, 'Rahul Sharma');
  assert.ok(s.body.customer.phone.includes('******'));
  assert.deepEqual(s.body.report, { sample: true });
});

test('a closed payment window leaves the order unpaid and retryable', async () => {
  const { body: o } = await createOrder();
  const s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'AWAITING_PAYMENT');
  assert.equal(s.body.attempt, null);
});

test('failed then successful retry on the same order', async () => {
  const { body: o } = await createOrder();
  pay(o.orderId, { status: 'failed' });
  assert.equal((await status(o.orderId, o.accessToken)).body.attempt, 'FAILED');
  pay(o.orderId);
  assert.equal((await status(o.orderId, o.accessToken)).body.state, 'READY');
});

test('expired checkout session shows as expired', async () => {
  const { body: o } = await createOrder();
  const store = getStore();
  const rec = await loadOrder(store, o.orderId);
  rec.expiresAt = Date.now() - 60 * 60e3; // the checkout window closed an hour ago, nothing was paid
  await store.set(`cm:order:${o.orderId}`, JSON.stringify(rec), 60);
  assert.equal((await status(o.orderId, o.accessToken)).body.state, 'EXPIRED');
});

test('amount tampering at the gateway is caught and never delivered', async () => {
  const { body: o } = await createOrder();
  pay(o.orderId, { amount: 1 });
  let s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'REVIEW');
  assert.equal(s.body.report, null);

  const { body: o2 } = await createOrder();
  pay(o2.orderId);
  rz.amountOverride = 100;
  s = await status(o2.orderId, o2.accessToken);
  assert.equal(s.body.state, 'REVIEW');
});

test('a lower paid amount within the accepted range is accepted and shown; a refund never exceeds what was paid', async () => {
  const { body: o } = await createOrder();
  pay(o.orderId, { amount: 129 });
  const s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'READY');
  assert.equal(s.body.amount, 149, 'the list price stays the order amount');
  assert.equal(s.body.paid, 129, 'the screen shows what the customer paid');

  setReportProvider(async () => { const e = new Error('no record'); e.permanent = true; throw e; });
  const { body: o2 } = await createOrder({ phone: '9876500011' });
  pay(o2.orderId, { amount: 129 });
  const s2 = await status(o2.orderId, o2.accessToken);
  assert.equal(s2.body.state, 'REFUND_PENDING');
  assert.equal(refundOf(o2.orderId).amount, 12900, 'refunds the amount actually paid, not the list price');
  assert.equal(s2.body.refund.amount, 129);
});

test('a gateway fee: a paid amount up to 125% is accepted, the refund is capped at the list price; beyond that it is held', async () => {
  const { body: o } = await createOrder();
  pay(o.orderId, { amount: 152 });
  const s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'READY');
  assert.equal(s.body.paid, 152);

  setReportProvider(async () => { const e = new Error('no record'); e.permanent = true; throw e; });
  const { body: o2 } = await createOrder({ phone: '9876500012' });
  pay(o2.orderId, { amount: 152 });
  await status(o2.orderId, o2.accessToken);
  assert.equal(refundOf(o2.orderId).amount, 14900, 'gateway fees are not refunded above the list price');

  const { body: o3 } = await createOrder({ phone: '9876500013' });
  pay(o3.orderId, { amount: 190 });
  assert.equal((await status(o3.orderId, o3.accessToken)).body.state, 'REVIEW', 'more than 125% of the price is held');
});

test('an order held only for a paid amount that did not match is checked again once, then delivered', async () => {
  process.env.PAYMENT_MIN_PERCENT = '95';
  try {
    const { body: o } = await createOrder();
    pay(o.orderId, { amount: 129 });
    assert.equal((await status(o.orderId, o.accessToken)).body.state, 'REVIEW', 'held under the stricter rule');
    delete process.env.PAYMENT_MIN_PERCENT;
    const s = await status(o.orderId, o.accessToken);
    assert.equal(s.body.state, 'READY', 'the same order goes through once the rule allows the discount');
    assert.equal(s.body.paid, 129);

    process.env.PAYMENT_MIN_PERCENT = '95';
    const { body: o2 } = await createOrder({ phone: '9876500014' });
    pay(o2.orderId, { amount: 129 });
    await status(o2.orderId, o2.accessToken);
    assert.equal((await status(o2.orderId, o2.accessToken)).body.state, 'REVIEW', 'still held after the one recheck');
    const rec = await loadOrder(getStore(), o2.orderId);
    assert.equal(rec.reviewRechecked, true);
    const before = rz.calls.filter((c) => c.path.endsWith('/payments')).length;
    await status(o2.orderId, o2.accessToken);
    assert.equal(rz.calls.filter((c) => c.path.endsWith('/payments')).length, before, 'no endless rechecks');
  } finally {
    delete process.env.PAYMENT_MIN_PERCENT;
  }
});

test('webhook asks for a retry while another check holds the order lock', async () => {
  const { body: o } = await createOrder();
  const p = pay(o.orderId);
  await getStore().setNX(`cm:lock:${o.orderId}`, 'other', 30);
  const res = await webhookPOST(signed(capturedEvt(p)));
  assert.equal(res.status, 503);
});

test('concurrent status checks fulfil the report exactly once', async () => {
  let calls = 0;
  setReportProvider(async () => { calls += 1; await new Promise((r) => setTimeout(r, 30)); return { sample: true }; });
  const { body: o } = await createOrder();
  const p = pay(o.orderId);
  await Promise.all([1, 2, 3, 4, 5].map(() => statusPOST(req('/api/cibil/status', { orderId: o.orderId, token: o.accessToken }))));
  await webhookPOST(signed(capturedEvt(p)));
  assert.equal(calls, 1);
  assert.equal((await status(o.orderId, o.accessToken)).body.state, 'READY');
});

test('report failure retries with backoff, then refunds automatically', async () => {
  setReportProvider(async () => { throw new Error('bureau down'); });
  const { body: o } = await createOrder();
  const p = pay(o.orderId);
  let s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'PROCESSING');
  const store = getStore();
  for (let i = 0; i < 2; i++) {
    const rec = await loadOrder(store, o.orderId);
    rec.nextFulfilAt = 0;
    await store.set(`cm:order:${o.orderId}`, JSON.stringify(rec), 60);
    s = await status(o.orderId, o.accessToken);
  }
  assert.equal(s.body.state, 'REFUND_PENDING');
  assert.equal(rz.refunds.size, 1);
  const refund = [...rz.refunds.values()][0];
  assert.equal(refund.amount, 14900);
  assert.equal(refund.payment_id, p.id, 'the captured payment is refunded');

  refund.status = 'processed';
  await webhookPOST(signed({ entity: 'event', event: 'refund.processed', payload: { payment: { entity: p }, refund: { entity: refund } } }));
  s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'REFUNDED');
  assert.equal(rz.refunds.size, 1, 'never refunds twice');
});

test('attempts cut off before they finish still count: after 3 the order is refunded without another paid call', async () => {
  let calls = 0;
  setReportProvider(async () => { calls++; return { sample: true }; });
  const { body: o } = await createOrder();
  const store = getStore();
  // simulate three attempts that were each killed mid-call (function time limit): state stuck IN_PROGRESS, never caught
  pay(o.orderId);
  await status(o.orderId, o.accessToken); // confirms the payment and delivers; reset to the stuck state below
  const rec = await loadOrder(store, o.orderId);
  rec.status = 'PAID'; rec.fulfil = 'IN_PROGRESS'; rec.fulfilAttempts = 3; delete rec.report; delete rec.nextFulfilAt;
  await store.set(`cm:order:${o.orderId}`, JSON.stringify(rec), 60);
  calls = 0;
  const s = await status(o.orderId, o.accessToken);
  assert.equal(calls, 0, 'no fourth paid bureau call');
  assert.equal(s.body.state, 'REFUND_PENDING');
  assert.equal(s.body.fail.code, 'attempts_exhausted');
  assert.equal(rz.refunds.size, 1);
});

test('a sync that lost its lock never writes an older copy over a newer result', async () => {
  const store = getStore();
  const { body: o } = await createOrder();
  pay(o.orderId);
  setReportProvider(async () => {
    // while this slow call runs, the lock is taken over and a newer state is saved by another sync
    await store.set(`cm:lock:${o.orderId}`, 'someone-else', 150);
    const newer = await loadOrder(store, o.orderId);
    newer.marker = 'newer';
    await store.set(`cm:order:${o.orderId}`, JSON.stringify(newer), 60);
    return { sample: true };
  });
  const errs = []; const orig = console.error; console.error = (l) => errs.push(String(l));
  try { await status(o.orderId, o.accessToken); } finally { console.error = orig; }
  const after = await loadOrder(store, o.orderId);
  assert.equal(after.marker, 'newer', 'the newer state was not overwritten');
  assert.ok(errs.some((l) => /sync_lock_lost/.test(l)));
});

test('permanent report errors (e.g. no credit record) refund immediately', async () => {
  setReportProvider(async () => { const e = new Error('no record'); e.permanent = true; throw e; });
  const { body: o } = await createOrder();
  pay(o.orderId);
  const s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'REFUND_PENDING');
  assert.equal(s.body.report, null);
});

test('the customer is told why: the failure code (never personal data) reaches the order view', async () => {
  setReportProvider(async () => { const e = new Error('CRIF rejected the details (invalid_pan)'); e.permanent = true; e.code = 'invalid_input'; e.detail = 'invalid_pan<script>'; throw e; });
  const { body: o } = await createOrder();
  pay(o.orderId);
  const s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'REFUND_PENDING');
  assert.deepEqual(s.body.fail, { code: 'invalid_input', detail: 'invalid_panscript' }, 'codes are cleaned to letters, digits and _');
  setReportProvider(async () => { const e = new Error('no record'); e.permanent = true; e.code = 'not_found'; throw e; });
  const { body: o2 } = await createOrder();
  pay(o2.orderId);
  assert.deepEqual((await status(o2.orderId, o2.accessToken)).body.fail, { code: 'not_found', detail: null });
});

test('a retry in progress shows the reason; a later success clears it', async () => {
  let n = 0;
  setReportProvider(async () => { if (n++ === 0) { const e = new Error('slow'); e.code = 'timeout'; throw e; } return { sample: true }; });
  const { body: o } = await createOrder();
  pay(o.orderId);
  let s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'PROCESSING');
  assert.equal(s.body.fail.code, 'timeout');
  const store = getStore();
  const rec = await loadOrder(store, o.orderId);
  rec.nextFulfilAt = 0;
  await store.set(`cm:order:${o.orderId}`, JSON.stringify(rec), 60);
  s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'READY');
  assert.equal(s.body.fail, null);
  assert.equal((await loadOrder(store, o.orderId)).fulfilError, undefined);
});

test('Turnstile is enforced when configured', async () => {
  process.env.TURNSTILE_SECRET_KEY = 'ts_secret';
  try {
    assert.equal((await createOrder()).res.status, 403);
    rz.turnstileOk = false;
    assert.equal((await createOrder({ turnstileToken: 'tok' })).res.status, 403);
    rz.turnstileOk = true;
    assert.equal((await createOrder({ turnstileToken: 'tok' })).res.status, 201);
  } finally {
    delete process.env.TURNSTILE_SECRET_KEY;
  }
});

test('reconcile job needs the cron secret and settles stuck orders', async () => {
  const { body: o } = await createOrder();
  pay(o.orderId);
  await getStore().zadd('cm:pending', Date.now() - 10 * 60e3, o.orderId);
  assert.equal((await cronGET(req('/api/cron/reconcile', null, { method: 'GET' }))).status, 401);
  assert.equal((await cronGET(req('/api/cron/reconcile', null, { method: 'GET', headers: { authorization: 'Bearer nope' } }))).status, 401);
  const res = await cronGET(req('/api/cron/reconcile', null, { method: 'GET', headers: { authorization: 'Bearer cron_test_secret' } }));
  const j = await res.json();
  assert.equal(j.settled, 1);
  assert.equal((await loadOrder(getStore(), o.orderId)).fulfil, 'DONE');
});

test('global order cap stops IP-rotating bots', async () => {
  process.env.ORDER_GLOBAL_LIMIT_PER_10MIN = '3';
  try {
    for (let i = 0; i < 3; i++) assert.equal((await createOrder()).res.status, 201);
    assert.equal((await createOrder()).res.status, 429);
  } finally {
    delete process.env.ORDER_GLOBAL_LIMIT_PER_10MIN;
  }
});

test('Cloudflare client IP is used only when explicitly trusted', async () => {
  const { clientIp } = await import('../api/_lib/http.js');
  const r = new Request('https://x.test', { headers: { 'cf-connecting-ip': '9.9.9.9', 'x-real-ip': '1.1.1.1' } });
  assert.equal(clientIp(r), '1.1.1.1');
  process.env.TRUST_CF_CONNECTING_IP = '1';
  try { assert.equal(clientIp(r), '9.9.9.9'); } finally { delete process.env.TRUST_CF_CONNECTING_IP; }
});

test('in production the in-memory store is refused and payments switch off', async () => {
  process.env.VERCEL_ENV = 'production';
  resetStoreForTests();
  try {
    const j = await (await configGET(new Request('https://credmates.test/api/cibil/config'))).json();
    assert.equal(j.enabled, false);
    assert.equal((await createOrder()).res.status, 503);
  } finally {
    delete process.env.VERCEL_ENV;
  }
});

test('missing keys switch payments off instead of faking success', async () => {
  const saved = process.env.RAZORPAY_KEY_SECRET;
  delete process.env.RAZORPAY_KEY_SECRET;
  try {
    const j = await (await configGET(new Request('https://credmates.test/api/cibil/config'))).json();
    assert.equal(j.enabled, false);
  } finally {
    process.env.RAZORPAY_KEY_SECRET = saved;
  }
});

test('first and last name: checked one by one, given to the bureau exactly as typed, kept encrypted', async () => {
  let got = null;
  setReportProvider(async (input) => { got = input; return { sample: true }; });
  // the current form sends the two boxes and no full name; "Sai Kumar" stays one first name (never split or rearranged)
  const { res, body: o } = await createOrder({ name: undefined, firstName: '  Sai   Kumar ', lastName: 'Reddy ' });
  assert.equal(res.status, 201);
  pay(o.orderId);
  const s = await status(o.orderId, o.accessToken);
  assert.equal(s.body.state, 'READY');
  assert.equal(got.firstName, 'Sai Kumar');
  assert.equal(got.lastName, 'Reddy');
  assert.equal(got.name, 'Sai Kumar Reddy');
  assert.equal(s.body.customer.name, 'Sai Kumar Reddy', 'the receipt shows first and last name');
  const rec = await loadOrder(getStore(), o.orderId);
  assert.ok(rec.firstNameEnc && rec.lastNameEnc, 'both parts are kept');
  assert.ok(!/Sai|Reddy/.test(JSON.stringify(rec)), 'no name is stored in plain text');

  // each box has its own error, and a full name sent alongside never replaces a missing box
  for (const [bad, field] of [
    [{ firstName: '', lastName: 'Sharma' }, 'firstName'],
    [{ firstName: 'Rahul', lastName: '   ' }, 'lastName'],
    [{ firstName: 'Rahul' }, 'lastName'],
    [{ firstName: 'Rahul', lastName: '<script>x</script>' }, 'lastName'],
    [{ firstName: ['Rahul'], lastName: 'Sharma' }, 'firstName'],
    [{ firstName: 'R'.repeat(40), lastName: 'Sharma' }, 'firstName']
  ]) {
    const r = await createOrder({ name: 'Rahul Sharma', ...bad });
    assert.equal(r.res.status, 422, JSON.stringify(bad));
    assert.ok(r.body.fields && r.body.fields[field], field + ' is named for ' + JSON.stringify(bad));
  }
  // an initial as a surname is a real name
  assert.equal((await createOrder({ name: undefined, firstName: 'Ramesh', lastName: 'K.' })).res.status, 201);
});
