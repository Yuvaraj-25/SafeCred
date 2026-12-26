import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.CM_STORE = 'memory';
process.env.DATA_ENC_KEY = randomBytes(32).toString('base64');
process.env.RAZORPAY_KEY_ID = 'rzp_test_abc123';
process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_xyz';
process.env.SITE_URL = 'https://credmates.test';
process.env.CRON_SECRET = 'cron_test_secret';
process.env.SUPABASE_URL = 'https://abcdefghijklmnopqrst.supabase.co';
const SERVICE_KEY = ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url'), 'sig'].join('.');
process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
delete process.env.VERCEL_ENV;
delete process.env.TURNSTILE_SECRET_KEY;

const { resetStoreForTests, getStore } = await import('../api/_lib/store.js');
const { setReportProvider } = await import('../api/_lib/bureau.js');
const { decrypt, keyedHash } = await import('../api/_lib/crypto.js');
const { supabaseAdminConfig } = await import('../api/_lib/supabase.js');
const { POST: orderPOST } = await import('../api/cibil/order.js');
const { POST: statusPOST } = await import('../api/cibil/status.js');
const { POST: profilePOST } = await import('../api/account/profile.js');
const { POST: deletePOST } = await import('../api/account/delete.js');
const { GET: retentionGET } = await import('../api/cron/retention.js');
const { POST: accountOrdersPOST } = await import('../api/account/orders.js');
const { encrypt } = await import('../api/_lib/crypto.js');
const { loadOrder, saveOrder, isSettled } = await import('../api/_lib/orders.js');
const { retryCibilRequest } = await import('../api/_lib/cibil-records.js');
const { GET: cronGET } = await import('../api/cron/reconcile.js');

// ---- fake Razorpay + fake Supabase ----
let cf, sb;
const realFetch = globalThis.fetch;
const USER = { id: '11111111-2222-3333-4444-555555555555', email: 'priya@example.com', user_metadata: { role: 'customer', onboarded: true, profile: { fullName: 'Priya Kulkarni', mobile: '+91 98220 11122', city: 'Pune', language: 'mr', interests: ['home', 'gold'], bestTime: 'evening', firm: 'Patil Associates', __proto__x: 'x' } } };
const TOKEN = 'eyJuser.token.valid_access_token_123';
function reset() {
  cf = { orders: new Map(), payments: new Map(), n: 0 };
  sb = { cibil: [], profiles: new Map(), deleted: [], calls: [], selects: [], selectFails: false, noScoreColumns: false, down: false, purge: { requests_deleted: 3, accounts_deleted: 1 } };
}
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const method = init.method || 'GET';
  const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
  const ok = (data, status = 200) => new Response(data === null ? null : JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (u.host === 'abcdefghijklmnopqrst.supabase.co') {
    const h = init.headers || {};
    sb.calls.push({ method, path: u.pathname + u.search, body, apikey: h.apikey, auth: h.authorization });
    if (sb.down) throw new TypeError('fetch failed');
    assert.equal(h.apikey, SERVICE_KEY, 'server must always send the service key as apikey');
    if (u.pathname === '/auth/v1/user') return h.authorization === 'Bearer ' + TOKEN ? ok(USER) : ok({ msg: 'invalid JWT' }, 401);
    assert.equal(h.authorization, 'Bearer ' + SERVICE_KEY, 'database writes must use the service key');
    if (u.pathname === '/rest/v1/cibil_requests' && method === 'POST') {
      // a retry inserts with on_conflict=order_id + ignore-duplicates: an existing row is left exactly as it is
      if (u.searchParams.get('on_conflict') === 'order_id' && /ignore-duplicates/.test(h.prefer || '') && sb.cibil.some((r) => r.order_id === body.order_id)) return ok(null, 201);
      sb.cibil.push({ ...body });
      return ok(null, 201);
    }
    if (u.pathname === '/rest/v1/cibil_requests' && method === 'GET') {
      sb.selects.push(u.search);
      if (sb.selectFails) return ok({ code: '42703', message: 'column does not exist' }, 400);
      const uid = (u.searchParams.get('user_id') || '').replace(/^eq\./, '');
      return ok(sb.cibil.filter((r) => r.user_id === uid).map((r) => ({ ...r, followup_note: 'internal note', followup_status: 'called' })));
    }
    if (u.pathname === '/rest/v1/cibil_requests' && method === 'PATCH' && sb.noScoreColumns && body && 'report_scores' in body) return ok({ code: 'PGRST204' }, 400);
    if (u.pathname === '/rest/v1/cibil_requests' && method === 'PATCH') {
      const id = u.searchParams.get('order_id').replace(/^eq\./, '');
      sb.cibil.filter((r) => r.order_id === id).forEach((r) => Object.assign(r, body));
      return ok(null, 204);
    }
    if (u.pathname === '/rest/v1/profiles' && method === 'POST') { assert.equal(u.searchParams.get('on_conflict'), 'user_id'); sb.profiles.set(body.user_id, body); return ok(null, 201); }
    if (u.pathname === '/rest/v1/rpc/fm_purge_expired') return ok(sb.purge);
    let m;
    if ((m = u.pathname.match(/^\/auth\/v1\/admin\/users\/(.+)$/)) && method === 'DELETE') {
      sb.deleted.push(m[1]);
      sb.cibil = sb.cibil.filter((r) => r.user_id !== m[1]); // ON DELETE CASCADE
      sb.profiles.delete(m[1]);
      return ok({});
    }
    return ok({ code: 'not_found' }, 404);
  }
  if (u.host !== 'api.razorpay.com') return realFetch(url, init);
  let m;
  if (method === 'POST' && u.pathname === '/v1/orders') {
    const o = { id: 'order_' + (++cf.n).toString(36).padStart(8, '0') + 'AbC', entity: 'order', amount: body.amount, currency: body.currency, receipt: body.receipt, status: 'created' };
    cf.orders.set(o.id, o);
    cf.payments.set(o.id, []);
    return ok(o);
  }
  if ((m = u.pathname.match(/^\/v1\/orders\/([^/]+)$/))) return ok(cf.orders.get(m[1]));
  if ((m = u.pathname.match(/^\/v1\/orders\/([^/]+)\/payments$/))) { const items = cf.payments.get(m[1]) || []; return ok({ entity: 'collection', count: items.length, items }); }
  return ok({ error: { code: 'NOT_FOUND' } }, 404);
};
// a captured UPI payment on the Razorpay order that belongs to our order id
function pay(orderId) {
  const o = [...cf.orders.values()].find((x) => x.receipt === orderId);
  cf.payments.get(o.id).push({ id: 'pay_' + (++cf.n).toString(36).padStart(8, '0') + 'AbC', entity: 'payment', order_id: o.id, amount: o.amount, currency: 'INR', status: 'captured', method: 'upi', created_at: Math.floor(Date.now() / 1000) });
  o.status = 'paid';
}
let ip = 0;
function req(path, body, { headers = {}, method = 'POST', origin = 'https://credmates.test' } = {}) {
  return new Request('https://credmates.test' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), 'x-real-ip': `10.1.0.${++ip}`, ...headers },
    body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
}
const VALID = { bureau: 'transunion', name: 'Rahul Sharma', pan: 'ABCPE1234F', phone: '9876543210', gender: 'male', consent: true };

beforeEach(() => { resetStoreForTests(); reset(); setReportProvider(async () => ({ sample: true })); });

test('service key check: only a service_role / sb_secret key is accepted for the server', () => {
  assert.ok(supabaseAdminConfig());
  const anon = ['x', Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url'), 'y'].join('.');
  assert.equal(supabaseAdminConfig({ SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: anon }), null);
  assert.equal(supabaseAdminConfig({ SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: 'sb_publishable_x' }), null);
  assert.ok(supabaseAdminConfig({ SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_x' }));
  assert.equal(supabaseAdminConfig({ SUPABASE_URL: 'https://evil.example.com', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_x' }), null);
});

test('guest CIBIL submission is saved with only the PAN encrypted', async () => {
  const res = await orderPOST(req('/api/cibil/order', { ...VALID, followupConsent: true }));
  assert.equal(res.status, 201);
  const o = await res.json();
  assert.equal(sb.cibil.length, 1);
  const row = sb.cibil[0];
  assert.equal(row.order_id, o.orderId);
  assert.equal(row.user_id, null);
  assert.equal(row.name, 'Rahul Sharma');
  assert.equal(row.mobile, '9876543210');
  assert.equal(row.gender, 'male');
  assert.equal(row.bureau, 'transunion');
  assert.equal(row.amount, 199);
  assert.equal(row.payment_status, 'CREATED');
  assert.ok(!JSON.stringify(row).includes('ABCPE1234F'), 'plain PAN must never be sent to the database');
  assert.match(row.pan_encrypted, /^v1\./);
  assert.equal(decrypt(row.pan_encrypted), 'ABCPE1234F');
  assert.equal(row.pan_masked, 'ABCPE****F');
  assert.equal(row.pan_hash, keyedHash('pan:ABCPE1234F'));
  assert.equal(row.followup_consent, true);
  assert.ok(row.followup_consent_at && row.consent_at);
  assert.equal(row.consent_for, 'self');
  assert.equal(row.ordered_by, null);
});

test('logged-in buyer is linked to their account; a bad token is treated as a guest', async () => {
  await orderPOST(req('/api/cibil/order', { ...VALID, bureau: 'crif', gender: undefined }, { headers: { authorization: 'Bearer ' + TOKEN } }));
  await orderPOST(req('/api/cibil/order', { ...VALID, bureau: 'crif', phone: '9876500000' }, { headers: { authorization: 'Bearer forged.token.value_xxxxxxxxxx' } }));
  assert.equal(sb.cibil[0].user_id, USER.id);
  assert.equal(sb.cibil[0].gender, null, 'CRIF orders do not store gender');
  assert.equal(sb.cibil[0].followup_consent, false);
  assert.equal(sb.cibil[1].user_id, null);
});

test('ordering for a customer needs a login; the order records who declared consent and for whom', async () => {
  const guest = await orderPOST(req('/api/cibil/order', { ...VALID, consentFor: 'client' }));
  assert.equal(guest.status, 401);
  assert.equal((await guest.json()).error, 'login_required');
  assert.equal(sb.cibil.length, 0, 'nothing is saved for a refused order');
  const bad = await orderPOST(req('/api/cibil/order', { ...VALID, consentFor: 'someone' }, { headers: { authorization: 'Bearer ' + TOKEN } }));
  assert.equal(bad.status, 422);
  const res = await orderPOST(req('/api/cibil/order', { ...VALID, consentFor: 'client' }, { headers: { authorization: 'Bearer ' + TOKEN } }));
  assert.equal(res.status, 201);
  const o = await res.json();
  const { loadOrder } = await import('../api/_lib/orders.js');
  const rec = await loadOrder(getStore(), o.orderId);
  assert.equal(rec.consentFor, 'client');
  assert.equal(rec.orderedBy, USER.id);
  const saved = sb.cibil[sb.cibil.length - 1];
  assert.equal(saved.consent_for, 'client', 'the database row records the customer-consent declaration');
  assert.equal(saved.ordered_by, USER.id);
  const self = await (await orderPOST(req('/api/cibil/order', { ...VALID, phone: '9876511111' }))).json();
  const recSelf = await loadOrder(getStore(), self.orderId);
  assert.equal(recSelf.consentFor, 'self', 'older pages that send no consentFor mean the buyer\'s own report');
  assert.equal(recSelf.orderedBy, null);
});

test('DSAs on one office connection: logged-in accounts are limited per account, guests per connection', async () => {
  const office = { 'x-real-ip': '10.9.9.9' };
  const phone = (i) => '97' + String(10000000 + i).slice(-8);
  for (let i = 0; i < 25; i++) {
    const r = await orderPOST(req('/api/cibil/order', { ...VALID, phone: phone(i) }, { headers: { ...office, authorization: 'Bearer ' + TOKEN } }));
    assert.equal(r.status, 201, 'logged-in order ' + (i + 1) + ' from a shared connection');
  }
  const guestIp = { 'x-real-ip': '10.9.9.10' };
  for (let i = 0; i < 10; i++) assert.equal((await orderPOST(req('/api/cibil/order', { ...VALID, phone: phone(100 + i) }, { headers: guestIp }))).status, 201);
  assert.equal((await orderPOST(req('/api/cibil/order', { ...VALID, phone: phone(200) }, { headers: guestIp }))).status, 429, 'guests keep 10 per 10 minutes per connection');
  const forged = await orderPOST(req('/api/cibil/order', { ...VALID, phone: phone(201) }, { headers: { ...guestIp, authorization: 'Bearer forged.token.value_xxxxxxxxxx' } }));
  assert.equal(forged.status, 429, 'an invalid login is a guest and cannot escape the guest limit');
});

test('a logged-in account is capped at 60 orders an hour', async () => {
  const phone = (i) => '96' + String(10000000 + i).slice(-8);
  for (let i = 0; i < 60; i++) assert.equal((await orderPOST(req('/api/cibil/order', { ...VALID, phone: phone(i) }, { headers: { authorization: 'Bearer ' + TOKEN } }))).status, 201);
  assert.equal((await orderPOST(req('/api/cibil/order', { ...VALID, phone: phone(99) }, { headers: { authorization: 'Bearer ' + TOKEN } }))).status, 429);
});

test('payment status in the database follows the order (paid, report ready)', async () => {
  const o = await (await orderPOST(req('/api/cibil/order', VALID))).json();
  pay(o.orderId);
  await getStore().del(`cm:sync:${o.orderId}`);
  const s = await (await statusPOST(req('/api/cibil/status', { orderId: o.orderId, token: o.accessToken }))).json();
  assert.equal(s.state, 'READY');
  assert.equal(sb.cibil[0].payment_status, 'PAID');
  assert.equal(sb.cibil[0].report_ready, true);
});

test('database outage never blocks a payment', async () => {
  sb.down = true;
  const res = await orderPOST(req('/api/cibil/order', VALID));
  assert.equal(res.status, 201);
});

const rowPosts = () => sb.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/rest/v1/cibil_requests')).length;

test('an order placed while the database was down is copied to it later, once, with its original time and status', async () => {
  sb.down = true;
  const o = await (await orderPOST(req('/api/cibil/order', { ...VALID, followupConsent: true }))).json();
  assert.equal(sb.cibil.length, 0);
  const store = getStore();
  let rec = await loadOrder(store, o.orderId);
  assert.equal(rec.dbRetry.tries, 0);
  assert.equal(rec.dbRetry.followup, true);
  assert.ok((await store.zrangeByScore('cm:pending', Date.now(), 10)).includes(o.orderId), 'the daily job will look at it');

  // the database is back, but the first wait (1 minute) is not over: the status check does not try yet
  sb.down = false;
  const before = rowPosts();
  await store.del(`cm:sync:${o.orderId}`);
  await statusPOST(req('/api/cibil/status', { orderId: o.orderId, token: o.accessToken }));
  assert.equal(rowPosts(), before);

  // wait over and the order is paid: the next check saves the copy, then the status follows the order as usual
  rec = await loadOrder(store, o.orderId);
  rec.dbRetry.next = 0;
  await saveOrder(store, rec);
  pay(o.orderId);
  await store.del(`cm:sync:${o.orderId}`);
  const s = await (await statusPOST(req('/api/cibil/status', { orderId: o.orderId, token: o.accessToken }))).json();
  assert.equal(s.state, 'READY');
  assert.equal(sb.cibil.length, 1);
  const row = sb.cibil[0];
  rec = await loadOrder(store, o.orderId);
  assert.equal(rec.dbRetry, undefined);
  assert.equal(row.order_id, o.orderId);
  assert.equal(row.name, 'Rahul Sharma');
  assert.equal(row.mobile, '9876543210');
  assert.equal(row.pan_hash, keyedHash('pan:ABCPE1234F'));
  assert.equal(decrypt(row.pan_encrypted), 'ABCPE1234F');
  assert.ok(!JSON.stringify(row).includes('ABCPE1234F'), 'plain PAN is never sent to the database');
  assert.equal(row.created_at, new Date(rec.createdAt).toISOString(), 'kept at the time the order was placed');
  assert.equal(row.followup_consent, true);
  assert.equal(row.payment_status, 'PAID');
  assert.equal(row.report_ready, true);
  assert.equal(row.gateway_order_id, rec.gwOrderId);

  await store.del(`cm:sync:${o.orderId}`);
  await statusPOST(req('/api/cibil/status', { orderId: o.orderId, token: o.accessToken }));
  assert.equal(sb.cibil.length, 1, 'never copied twice');
  assert.ok(isSettled(rec));
});

test('a retry whose earlier try did reach the database keeps the existing row', async () => {
  const o = await (await orderPOST(req('/api/cibil/order', VALID))).json();
  const store = getStore();
  const rec = await loadOrder(store, o.orderId);
  sb.cibil[0].followup_status = 'called';
  rec.dbRetry = { followup: false, at: Date.now(), tries: 0, next: 0 };
  assert.equal(await retryCibilRequest(rec), true);
  assert.equal(rec.dbRetry, undefined);
  assert.equal(sb.cibil.length, 1);
  assert.equal(sb.cibil[0].followup_status, 'called', 'the existing row is not overwritten');
});

test('the daily job keeps an unsaved order open until its copy is saved, and gives up after 12 tries', async () => {
  sb.down = true;
  const o = await (await orderPOST(req('/api/cibil/order', VALID))).json();
  const store = getStore();
  let rec = await loadOrder(store, o.orderId);
  rec.status = 'EXPIRED';
  rec.dbRetry.next = 0;
  await saveOrder(store, rec);
  assert.equal(isSettled(rec), false, 'an unsaved copy keeps the order open');
  await store.zadd('cm:pending', Date.now() - 10 * 60e3, o.orderId);
  const cron = () => cronGET(req('/api/cron/reconcile', null, { method: 'GET', headers: { authorization: 'Bearer cron_test_secret' } }));
  const errs = []; const orig = console.error; console.error = (l) => errs.push(String(l));
  try {
    assert.equal((await (await cron()).json()).requeued, 1, 'still down: tried again later');
    rec = await loadOrder(store, o.orderId);
    assert.equal(rec.dbRetry.tries, 1);
    assert.ok(rec.dbRetry.next > Date.now(), 'waits before the next try');
    for (let i = 1; i < 12; i++) { rec.dbRetry.next = 0; assert.equal(await retryCibilRequest(rec), true); }
  } finally { console.error = orig; }
  assert.equal(rec.dbRetry, undefined, 'gives up after 12 tries');
  assert.ok(isSettled(rec));
  assert.ok(errs.some((l) => /cibil_record_gave_up/.test(l)), 'giving up is logged as an error');

  // the database comes back in time: the daily job saves the copy and the order is done
  const o2 = await (await orderPOST(req('/api/cibil/order', { ...VALID, phone: '9000000012' }))).json();
  sb.down = false;
  const r2 = await loadOrder(store, o2.orderId);
  r2.status = 'EXPIRED'; r2.dbRetry.next = 0;
  await saveOrder(store, r2);
  await store.zadd('cm:pending', Date.now() - 10 * 60e3, o2.orderId);
  const j = await (await cron()).json();
  assert.equal(j.settled, 1);
  assert.equal(sb.cibil.filter((r) => r.order_id === o2.orderId).length, 1);
  assert.equal(sb.cibil.find((r) => r.order_id === o2.orderId).payment_status, 'EXPIRED');
});

test('profile sync saves only the caller\'s own row, built from their Supabase account', async () => {
  assert.equal((await profilePOST(req('/api/account/profile', {}))).status, 401);
  assert.equal((await profilePOST(req('/api/account/profile', {}, { headers: { authorization: 'Bearer ' + TOKEN }, origin: 'https://evil.test' }))).status, 403);
  const res = await profilePOST(req('/api/account/profile', { user_id: 'someone-else', role: 'agent', full_name: 'Hacker' }, { headers: { authorization: 'Bearer ' + TOKEN } }));
  assert.equal(res.status, 200);
  assert.equal(sb.profiles.size, 1);
  const p = sb.profiles.get(USER.id);
  assert.equal(p.full_name, 'Priya Kulkarni', 'request body is ignored');
  assert.equal(p.role, 'customer');
  assert.equal(p.mobile, '9822011122', 'mobile normalised');
  assert.deepEqual(p.interests, ['home', 'gold']);
  assert.equal(p.details.firm, 'Patil Associates');
  assert.ok(!('__proto__x' in p.details));
  assert.equal(p.onboarded, true);
  assert.ok(Date.now() - Date.parse(p.last_active_at) < 60000, 'profile sync marks the account active (2-year retention)');
  assert.equal(p.email, 'priya@example.com');
});

test('delete my data needs login + typed DELETE, then removes the account and linked rows', async () => {
  await orderPOST(req('/api/cibil/order', VALID, { headers: { authorization: 'Bearer ' + TOKEN } }));
  await orderPOST(req('/api/cibil/order', { ...VALID, phone: '9000000009' }));
  await profilePOST(req('/api/account/profile', {}, { headers: { authorization: 'Bearer ' + TOKEN } }));
  assert.equal((await deletePOST(req('/api/account/delete', { confirm: 'DELETE' }))).status, 401);
  assert.equal((await deletePOST(req('/api/account/delete', { confirm: 'yes' }, { headers: { authorization: 'Bearer ' + TOKEN } }))).status, 422);
  assert.equal((await deletePOST(req('/api/account/delete', { confirm: 'DELETE' }, { headers: { authorization: 'Bearer ' + TOKEN }, origin: 'https://evil.test' }))).status, 403);
  const res = await deletePOST(req('/api/account/delete', { confirm: 'DELETE' }, { headers: { authorization: 'Bearer ' + TOKEN } }));
  assert.equal(res.status, 200);
  assert.deepEqual(sb.deleted, [USER.id]);
  assert.equal(sb.profiles.size, 0);
  assert.equal(sb.cibil.length, 1, 'only the guest row remains');
  assert.equal(sb.cibil[0].user_id, null);
});

test('retention cron needs the cron secret and runs the 2-year purge', async () => {
  assert.equal((await retentionGET(req('/api/cron/retention', null, { method: 'GET' }))).status, 401);
  const res = await retentionGET(req('/api/cron/retention', null, { method: 'GET', headers: { authorization: 'Bearer cron_test_secret' } }));
  const j = await res.json();
  assert.equal(res.status, 200);
  assert.equal(j.requests_deleted, 3);
  assert.ok(sb.calls.some((c) => c.path === '/rest/v1/rpc/fm_purge_expired'));
});

const REAL = (score) => async () => ({ sample: false, bureau: 'transunion', score, linkEnc: encrypt('https://bureau.example.test/r.pdf?X-Amz-Expires=600'), clientId: null, fetchedAt: new Date().toISOString() });
async function paidOrder(headers = {}, body = VALID) {
  const o = await (await orderPOST(req('/api/cibil/order', body, { headers }))).json();
  pay(o.orderId);
  const v = await (await statusPOST(req('/api/cibil/status', { orderId: o.orderId, token: o.accessToken }))).json();
  return { o, v };
}

test('a ready report saves its score and time in the database, never the PDF link', async () => {
  setReportProvider(REAL(741));
  const { o, v } = await paidOrder({ authorization: 'Bearer ' + TOKEN });
  assert.equal(v.state, 'READY');
  const row = sb.cibil.find((r) => r.order_id === o.orderId);
  assert.equal(row.report_ready, true);
  assert.deepEqual(row.report_scores, { transunion: 741 });
  assert.ok(Date.now() - Date.parse(row.report_fetched_at) < 60000);
  assert.ok(!JSON.stringify(sb.calls).includes('bureau.example.test'), 'the bureau link is never sent to the database');
});

test('a database without the score columns still gets the payment status', async () => {
  sb.noScoreColumns = true;
  setReportProvider(REAL(741));
  const { o, v } = await paidOrder({ authorization: 'Bearer ' + TOKEN });
  assert.equal(v.state, 'READY', 'the customer still gets the report');
  const row = sb.cibil.find((r) => r.order_id === o.orderId);
  assert.equal(row.report_ready, true);
  assert.equal(row.payment_status, 'PAID');
  assert.equal(row.report_scores, undefined);
});

test('my saved orders: login needed, own rows only, only safe fields', async () => {
  setReportProvider(REAL(741));
  await paidOrder({ authorization: 'Bearer ' + TOKEN });
  const guest = await paidOrder({}, { ...VALID, phone: '9000000001' }); // a guest order: belongs to no account
  const guestRow = sb.cibil.find((r) => r.order_id === guest.o.orderId);
  assert.equal(guestRow.report_ready, true);
  assert.equal(guestRow.report_scores, undefined, 'a guest report is not kept');
  assert.equal((await accountOrdersPOST(req('/api/account/orders', {}))).status, 401);
  assert.equal((await accountOrdersPOST(req('/api/account/orders', {}, { headers: { authorization: 'Bearer forged.token.value_xxxxxxxxxx' } }))).status, 401);
  assert.equal((await accountOrdersPOST(req('/api/account/orders', {}, { headers: { authorization: 'Bearer ' + TOKEN }, origin: 'https://evil.test' }))).status, 403);
  const res = await accountOrdersPOST(req('/api/account/orders', {}, { headers: { authorization: 'Bearer ' + TOKEN } }));
  assert.equal(res.status, 200);
  const j = await res.json();
  const q = new URLSearchParams(sb.selects[sb.selects.length - 1]);
  assert.equal(q.get('user_id'), 'eq.' + USER.id, 'the account comes from the verified login');
  assert.ok(!/pan_encrypted|pan_hash|followup/.test(q.get('select')), 'never asks for PAN or internal notes');
  assert.equal(j.orders.length, 1, 'the guest order is not shown');
  const o = j.orders[0];
  assert.equal(o.status, 'PAID');
  assert.equal(o.reportReady, true);
  assert.deepEqual(o.scores, { transunion: 741 });
  assert.equal(o.customer.pan, 'ABCPE****F');
  assert.equal(o.customer.phone, '98******10');
  const text = JSON.stringify(j);
  for (const secret of ['ABCPE1234F', '9876543210', 'internal note', 'called', 'v1.', 'bureau.example.test']) assert.ok(!text.includes(secret), 'leaked ' + secret);
});

test('my saved orders: a database error gives a calm message, not a crash', async () => {
  sb.selectFails = true;
  const res = await accountOrdersPOST(req('/api/account/orders', {}, { headers: { authorization: 'Bearer ' + TOKEN } }));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, 'orders_unavailable');
});
