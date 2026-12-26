import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

// Razorpay orders in the database: Razorpay's order id is saved next to our order id (which stays the row's key)
// and is what My Orders shows customers. A database without the new column keeps working.
process.env.CM_STORE = 'memory';
process.env.DATA_ENC_KEY = randomBytes(32).toString('base64');
process.env.RAZORPAY_KEY_ID = 'rzp_test_abc123';
process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_xyz';
process.env.SITE_URL = 'https://credmates.test';
process.env.SUPABASE_URL = 'https://abcdefghijklmnopqrst.supabase.co';
const SERVICE_KEY = ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url'), 'sig'].join('.');
process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
delete process.env.PAYMENT_GATEWAY;
delete process.env.VERCEL_ENV;
delete process.env.TURNSTILE_SECRET_KEY;
delete process.env.TURNSTILE_SITE_KEY;

const { resetStoreForTests, getStore } = await import('../api/_lib/store.js');
const { setReportProvider } = await import('../api/_lib/bureau.js');
const { POST: orderPOST } = await import('../api/cibil/order.js');
const { POST: statusPOST } = await import('../api/cibil/status.js');
const { POST: accountOrdersPOST } = await import('../api/account/orders.js');

const USER = { id: '11111111-2222-3333-4444-555555555555', email: 'priya@example.com', user_metadata: { role: 'customer', onboarded: true } };
const TOKEN = 'eyJuser.token.valid_access_token_123';
let sb, rz;
const realFetch = globalThis.fetch;
function reset() {
  sb = { cibil: [], selects: [], noGatewayColumn: false };
  rz = { orders: new Map(), payments: new Map(), n: 0 };
}
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const method = init.method || 'GET';
  const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
  const ok = (data, status = 200) => new Response(data === null ? null : JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (u.host === 'abcdefghijklmnopqrst.supabase.co') {
    const h = init.headers || {};
    if (u.pathname === '/auth/v1/user') return h.authorization === 'Bearer ' + TOKEN ? ok(USER) : ok({ msg: 'invalid JWT' }, 401);
    if (u.pathname === '/rest/v1/cibil_requests' && method === 'POST') { sb.cibil.push({ ...body }); return ok(null, 201); }
    if (u.pathname === '/rest/v1/cibil_requests' && method === 'GET') {
      const sel = u.searchParams.get('select') || '';
      sb.selects.push(sel);
      if (sb.noGatewayColumn && sel.includes('gateway_order_id')) return ok({ code: '42703', message: 'column does not exist' }, 400);
      const uid = (u.searchParams.get('user_id') || '').replace(/^eq\./, '');
      return ok(sb.cibil.filter((r) => r.user_id === uid).map((r) => { const c = { ...r }; if (sb.noGatewayColumn) delete c.gateway_order_id; return c; }));
    }
    if (u.pathname === '/rest/v1/cibil_requests' && method === 'PATCH') {
      if (sb.noGatewayColumn && body && 'gateway_order_id' in body) return ok({ code: 'PGRST204' }, 400);
      const id = u.searchParams.get('order_id').replace(/^eq\./, '');
      sb.cibil.filter((r) => r.order_id === id).forEach((r) => Object.assign(r, body));
      return ok(null, 204);
    }
    return ok({ code: 'not_found' }, 404);
  }
  if (u.host !== 'api.razorpay.com') return realFetch(url, init);
  let m;
  if (method === 'POST' && u.pathname === '/v1/orders') {
    const o = { id: 'order_' + String(++rz.n).padStart(8, '0') + 'AbC', amount: body.amount, currency: body.currency, receipt: body.receipt, status: 'created' };
    rz.orders.set(o.id, o); rz.payments.set(o.id, []);
    return ok(o);
  }
  if ((m = u.pathname.match(/^\/v1\/orders\/([^/]+)$/))) return ok(rz.orders.get(m[1]));
  if ((m = u.pathname.match(/^\/v1\/orders\/([^/]+)\/payments$/))) return ok({ items: rz.payments.get(m[1]) || [] });
  return ok({ error: { code: 'NOT_FOUND' } }, 404);
};
function payRz(rzpOrderId) {
  const o = rz.orders.get(rzpOrderId);
  rz.payments.get(rzpOrderId).push({ id: 'pay_' + String(++rz.n).padStart(8, '0') + 'XyZ', order_id: rzpOrderId, amount: o.amount, currency: 'INR', status: 'captured', method: 'upi', created_at: Math.floor(Date.now() / 1000) });
}
let ipN = 0, phoneN = 0;
function req(path, body, headers = {}) {
  return new Request('https://credmates.test' + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://credmates.test', 'x-real-ip': `10.2.0.${++ipN}`, ...headers }, body: JSON.stringify(body) });
}
async function order(headers = {}) {
  phoneN += 1;
  const res = await orderPOST(req('/api/cibil/order', { bureau: 'crif', name: 'Rahul Sharma', pan: 'ABCPE1234F', phone: '96' + String(10000000 + phoneN).slice(-8), consent: true }, headers));
  assert.equal(res.status, 201);
  return res.json();
}
async function status(o) {
  await getStore().del(`cm:sync:${o.orderId}`);
  return (await statusPOST(req('/api/cibil/status', { orderId: o.orderId, token: o.accessToken }))).json();
}
const myOrders = async () => (await accountOrdersPOST(req('/api/account/orders', {}, { authorization: 'Bearer ' + TOKEN }))).json();

beforeEach(() => {
  resetStoreForTests();
  reset();
  setReportProvider(async () => ({ sample: true }));
});

test('a Razorpay order saves Razorpay\'s order id in the database; our id stays the row key', async () => {
  const o = await order({ authorization: 'Bearer ' + TOKEN });
  const row = sb.cibil.find((r) => r.order_id === o.orderId);
  assert.ok(row, 'the row is still keyed by our order id');
  assert.equal(row.gateway_order_id, o.gatewayOrderId);
  payRz(o.gatewayOrderId);
  assert.equal((await status(o)).state, 'READY');
  assert.equal(row.payment_status, 'PAID');
  assert.equal(row.gateway_order_id, o.gatewayOrderId);
});

test('My Orders shows Razorpay\'s order id (and only a well-formed one)', async () => {
  const o = await order({ authorization: 'Bearer ' + TOKEN });
  let j = await myOrders();
  assert.equal(j.orders.length, 1);
  assert.equal(j.orders[0].gatewayOrderId, o.gatewayOrderId);
  sb.cibil[0].gateway_order_id = '<script>x</script>';
  j = await myOrders();
  assert.equal(j.orders[0].gatewayOrderId, null);
});

test('before the new column is added, orders and My Orders keep working (without Razorpay\'s id)', async () => {
  sb.noGatewayColumn = true;
  const o = await order({ authorization: 'Bearer ' + TOKEN });
  payRz(o.gatewayOrderId);
  assert.equal((await status(o)).state, 'READY');
  assert.equal(sb.cibil[0].payment_status, 'PAID', 'the status is still saved');
  const j = await myOrders();
  assert.equal(j.orders.length, 1);
  assert.equal(j.orders[0].gatewayOrderId, null);
  assert.ok(sb.selects.some((s) => !s.includes('gateway_order_id')), 'falls back to the columns that exist');
});
