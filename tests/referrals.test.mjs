import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';

// Refer a friend: the friend's Rs 50 off, the code owner's Rs 50 reward on delivery, and the wallet. Every amount is
// decided on the server; Razorpay is asked for exactly the discounted price and the payment is checked against it.
process.env.CM_STORE = 'memory';
process.env.DATA_ENC_KEY = randomBytes(32).toString('base64');
process.env.RAZORPAY_KEY_ID = 'rzp_test_abc123';
process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_xyz';
process.env.RAZORPAY_WEBHOOK_SECRET = 'rzp_webhook_secret';
process.env.SITE_URL = 'https://credmates.test';
process.env.SUPABASE_URL = 'https://abcdefghijklmnopqrst.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url'), 'sig'].join('.');
for (const k of ['PAYMENT_GATEWAY', 'VERCEL_ENV', 'TURNSTILE_SECRET_KEY', 'TURNSTILE_SITE_KEY']) delete process.env[k];

const { resetStoreForTests, getStore } = await import('../api/_lib/store.js');
const { setReportProvider } = await import('../api/_lib/bureau.js');
const { keyedHash } = await import('../api/_lib/crypto.js');
const { monthStartIST } = await import('../api/_lib/referrals.js');
const { POST: orderPOST } = await import('../api/cibil/order.js');
const { POST: statusPOST } = await import('../api/cibil/status.js');
const { GET: configGET } = await import('../api/cibil/config.js');
const { POST: referralPOST } = await import('../api/account/referral.js');
const { POST: accountOrdersPOST } = await import('../api/account/orders.js');
const { GET: reconcileGET } = await import('../api/cron/reconcile.js');
const { POST: rzWebhookPOST } = await import('../api/razorpay/webhook.js');
const { POST: deletePOST } = await import('../api/account/delete.js');

const OWNER = { id: '11111111-2222-3333-4444-555555555555', email: 'owner@example.com', user_metadata: { onboarded: true } };
const FRIEND = { id: '66666666-7777-8888-9999-000000000000', email: 'friend@example.com', user_metadata: { onboarded: true } };
const TOKENS = { 'eyJowner.token.valid_access_token_1': OWNER, 'eyJfriend.token.valid_access_token_2': FRIEND };
const AS_OWNER = { authorization: 'Bearer eyJowner.token.valid_access_token_1' };
const AS_FRIEND = { authorization: 'Bearer eyJfriend.token.valid_access_token_2' };
const CODE = 'SCK7M2QX';

let db, rz;
function reset() {
  db = { cibil_requests: [], referral_codes: [], referrals: [], referral_used: [], ledger: [], rpcCalls: [], failRpc: 0, down: false, deleted: [] };
  rz = { orders: new Map(), payments: new Map(), refunds: [], n: 0 };
}

// a tiny PostgREST: eq., in.(), gte. and or=(a.eq.x,b.eq.y), enough for the queries the server makes
function matches(row, params) {
  for (const [k, v] of params) {
    if (k === 'select' || k === 'limit' || k === 'order' || k === 'on_conflict') continue;
    if (k === 'or') {
      const parts = v.replace(/^\(|\)$/g, '').split(',').map((p) => p.split('.eq.'));
      if (!parts.some(([c, x]) => String(row[c]) === x)) return false;
    } else if (v.startsWith('eq.')) { if (String(row[k]) !== v.slice(3)) return false; }
    else if (v.startsWith('in.(')) { if (!v.slice(4, -1).split(',').includes(String(row[k]))) return false; }
    else if (v.startsWith('gte.')) { if (!(String(row[k]) >= v.slice(4))) return false; }
    else throw new Error('unsupported filter ' + k + '=' + v);
  }
  return true;
}
const balance = (uid) => db.ledger.filter((l) => l.user_id === uid).reduce((s, l) => s + l.amount, 0);
const ledgerAdd = (row) => { if (db.ledger.some((l) => l.kind === row.kind && l.order_id === row.order_id)) return false; db.ledger.push(row); return true; };
const RPC = {
  fm_wallet_balance: (a) => balance(a.p_user),
  fm_wallet_spend: (a) => balance(a.p_user) >= a.p_amount && ledgerAdd({ user_id: a.p_user, amount: -a.p_amount, kind: 'order_spend', order_id: a.p_order }),
  fm_wallet_release: (a) => {
    const s = db.ledger.find((l) => l.kind === 'order_spend' && l.order_id === a.p_order);
    if (!s) return 0;
    ledgerAdd({ user_id: s.user_id, amount: -s.amount, kind: 'order_release', order_id: a.p_order });
    return -s.amount;
  },
  fm_referral_reward: (a) => {
    const owner = db.referral_codes.find((c) => c.code === a.p_code);
    if (!owner) return 'no_code';
    const had = db.referrals.find((r) => r.order_id === a.p_order);
    if (had) return had.status;
    let status;
    if (a.p_referee && a.p_referee === owner.user_id) status = 'self';
    else if (db.referrals.some((r) => r.status === 'rewarded' && (r.referee_pan_hash === a.p_pan_hash || r.referee_phone_hash === a.p_phone_hash))
      || db.referral_used.some((r) => r.pan_hash === a.p_pan_hash || r.phone_hash === a.p_phone_hash)) status = 'duplicate';
    else status = db.referrals.filter((r) => r.referrer_id === owner.user_id && r.status === 'rewarded').length >= a.p_cap ? 'capped' : 'rewarded';
    db.referrals.push({ order_id: a.p_order, referrer_id: owner.user_id, code: a.p_code, referee_user_id: a.p_referee, referee_pan_hash: a.p_pan_hash, referee_phone_hash: a.p_phone_hash, status, created_at: new Date().toISOString() });
    if (status === 'rewarded') ledgerAdd({ user_id: owner.user_id, amount: a.p_reward, kind: 'referral_reward', order_id: a.p_order });
    return status;
  }
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const method = init.method || 'GET';
  const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
  const ok = (data, status = 200) => new Response(data === null ? null : JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (u.host === 'abcdefghijklmnopqrst.supabase.co') {
    if (u.pathname === '/auth/v1/user') { const who = TOKENS[String((init.headers || {}).authorization || '').replace(/^Bearer /, '')]; return who ? ok(who) : ok({ msg: 'invalid JWT' }, 401); }
    if (db.down) return ok({ code: 'down' }, 503);
    let m;
    if (method === 'DELETE' && (m = u.pathname.match(/^\/auth\/v1\/admin\/users\/([0-9a-f-]{36})$/))) {
      // the account goes, and with it (ON DELETE CASCADE) every cibil_requests row linked to it
      db.deleted.push(m[1]);
      db.cibil_requests = db.cibil_requests.filter((r) => r.user_id !== m[1]);
      return ok({}, 200);
    }
    if ((m = u.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/))) {
      db.rpcCalls.push({ fn: m[1], args: body });
      if (db.failRpc > 0) { db.failRpc -= 1; return ok({ code: 'timeout' }, 503); }
      return RPC[m[1]] ? ok(RPC[m[1]](body)) : ok({ code: 'PGRST202' }, 404);
    }
    const table = u.pathname.replace('/rest/v1/', '');
    if (!db[table]) return ok({ code: '42P01' }, 404);
    if (method === 'GET') return ok(db[table].filter((r) => matches(r, u.searchParams)));
    if (method === 'POST') {
      if (table === 'referral_codes' && db.referral_codes.some((c) => c.user_id === body.user_id || c.code === body.code)) return ok({ code: '23505' }, 409);
      db[table].push({ created_at: new Date().toISOString(), ...body }); return ok(null, 201);
    }
    if (method === 'PATCH') { db[table].filter((r) => matches(r, u.searchParams)).forEach((r) => Object.assign(r, body)); return ok(null, 204); }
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
  if ((m = u.pathname.match(/^\/v1\/payments\/([^/]+)\/refunds$/))) return ok({ items: rz.refunds.filter((r) => r.payment_id === m[1]) });
  if (method === 'POST' && (m = u.pathname.match(/^\/v1\/payments\/([^/]+)\/refund$/))) {
    const r = { id: 'rfnd_' + String(++rz.n).padStart(8, '0') + 'Q', payment_id: m[1], amount: body.amount, receipt: body.receipt, status: 'processed' };
    rz.refunds.push(r); return ok(r);
  }
  return ok({ error: { code: 'NOT_FOUND' } }, 404);
};

function payRz(rzpOrderId, amount) {
  const o = rz.orders.get(rzpOrderId);
  rz.payments.get(rzpOrderId).push({ id: 'pay_' + String(++rz.n).padStart(8, '0') + 'XyZ', order_id: rzpOrderId, amount: amount ?? o.amount, currency: 'INR', status: 'captured', method: 'upi', created_at: Math.floor(Date.now() / 1000) });
}
let ipN = 0, phoneN = 0, panN = 0;
function req(path, body, headers = {}) {
  return new Request('https://credmates.test' + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://credmates.test', 'x-real-ip': `10.3.0.${++ipN}`, ...headers }, body: JSON.stringify(body) });
}
function person() {
  phoneN += 1; panN += 1;
  return { phone: '97' + String(10000000 + phoneN).slice(-8), pan: 'ABCP' + 'EFGHJ'[panN % 5] + String(1000 + panN).slice(-4) + 'K' };
}
// a referral code needs a login: unless the test says who orders (or `guest`), each order with a code comes from a
// new account, so the per-account limit on code checks does not get in the way
let userN = 0;
function newAccount() {
  const id = '22222222-3333-4444-5555-' + String(++userN).padStart(12, '0');
  const token = 'eyJnew.token.valid_access_token_n' + userN;
  TOKENS[token] = { id, email: `u${userN}@example.com`, user_metadata: { onboarded: true } };
  return { id, headers: { authorization: 'Bearer ' + token } };
}
async function place(extra = {}, headers = {}, who = person()) {
  if (extra.referralCode && !headers.authorization && !extra.guest) headers = newAccount().headers;
  delete extra.guest;
  const res = await orderPOST(req('/api/cibil/order', { bureau: 'crif', name: 'Rahul Sharma', pan: who.pan, phone: who.phone, consent: true, ...extra }, headers));
  return { res, body: await res.json(), who };
}
async function status(o) {
  await getStore().del(`cm:sync:${o.orderId}`);
  return (await statusPOST(req('/api/cibil/status', { orderId: o.orderId, token: o.accessToken }))).json();
}
// the owner has had a paid report and has a code
function ownerHasCode() {
  const p = person();
  db.cibil_requests.push({ order_id: 'cm_' + 'a'.repeat(24), user_id: OWNER.id, payment_status: 'PAID', pan_hash: keyedHash('pan:' + p.pan), mobile: p.phone });
  db.referral_codes.push({ user_id: OWNER.id, code: CODE });
}

beforeEach(() => {
  resetStoreForTests();
  reset();
  process.env.REFERRALS_ENABLED = '1';
  setReportProvider(async () => ({ sample: true }));
});

test('with the switch off, a referral code is refused and the config says nothing about referrals', async () => {
  delete process.env.REFERRALS_ENABLED;
  ownerHasCode();
  const { res, body } = await place({ referralCode: CODE });
  assert.equal(res.status, 422);
  assert.ok(body.fields.referralCode);
  assert.equal(rz.orders.size, 0, 'nothing was opened at Razorpay');
  const cfg = await (await configGET(new Request('https://credmates.test/api/cibil/config'))).json();
  assert.equal('referrals' in cfg, false);
  assert.deepEqual(await (await referralPOST(req('/api/account/referral', {}, AS_OWNER))).json(), { enabled: false });
});

test('with the switch on, the config tells the page about the Rs 50 discount', async () => {
  const cfg = await (await configGET(new Request('https://credmates.test/api/cibil/config'))).json();
  assert.deepEqual(cfg.referrals, { discount: 50, walletPerOrder: 50 });
});

test('a friend with a valid code is charged Rs 50 less; the owner gets Rs 50 once the report is delivered', async () => {
  ownerHasCode();
  const { res, body: o } = await place({ referralCode: 'sck7-m2qx' }); // typed in lower case with a dash: still the same code
  assert.equal(res.status, 201);
  assert.equal(o.amount, 99);
  assert.equal(o.listAmount, 149);
  assert.equal(o.discount, 50);
  assert.equal(rz.orders.get(o.gatewayOrderId).amount, 9900, 'Razorpay is asked for exactly Rs 99');
  const row = db.cibil_requests.find((r) => r.order_id === o.orderId);
  assert.equal(row.amount, 149);
  assert.equal(row.discount, 50);
  assert.equal(row.discount_kind, 'referral');
  assert.equal(balance(OWNER.id), 0, 'no reward before payment');

  payRz(o.gatewayOrderId);
  const v = await status(o);
  assert.equal(v.state, 'READY');
  assert.equal(v.paid, 99);
  assert.equal(v.payable, 99);
  assert.equal(v.discount, 50);
  assert.equal(balance(OWNER.id), 50, 'reward after delivery');
  const call = db.rpcCalls.find((c) => c.fn === 'fm_referral_reward');
  assert.equal(call.args.p_reward, 50);
  assert.equal(call.args.p_cap, 10);
  assert.equal(call.args.p_code, CODE);
  await status(o);
  assert.equal(db.rpcCalls.filter((c) => c.fn === 'fm_referral_reward').length, 1, 'rewarded once, then settled');
  assert.equal(balance(OWNER.id), 50);
});

test('a referral code needs a login: a guest is asked to log in and nothing is opened at Razorpay', async () => {
  ownerHasCode();
  const r = await place({ referralCode: CODE, guest: true });
  assert.equal(r.res.status, 401);
  assert.equal(r.body.error, 'login_required');
  assert.match(r.body.fields.referralCode, /log in/);
  assert.equal(rz.orders.size, 0);
  assert.equal(db.cibil_requests.length, 1, 'only the owner\'s earlier report');
});

test('an unknown code, the owner\'s own code and a badly formed code are refused before any payment', async () => {
  ownerHasCode();
  let r = await place({ referralCode: 'SCZZZZZZ' });
  assert.equal(r.res.status, 422);
  assert.match(r.body.fields.referralCode, /not valid/);
  r = await place({ referralCode: CODE }, AS_OWNER);
  assert.equal(r.res.status, 422);
  assert.match(r.body.fields.referralCode, /own referral code/);
  r = await place({ referralCode: "SC' or 1=1" });
  assert.equal(r.res.status, 422);
  assert.ok(r.body.fields.referralCode);
  r = await place({ referralCode: CODE, useWallet: true }, AS_FRIEND);
  assert.equal(r.res.status, 422);
  assert.equal(rz.orders.size, 0);
});

test('a code works only for a first report: a PAN, mobile or account that already had one is refused', async () => {
  ownerHasCode();
  const first = await place({ referralCode: CODE });
  payRz(first.body.gatewayOrderId);
  assert.equal((await status(first.body)).state, 'READY');
  db.cibil_requests.find((r) => r.order_id === first.body.orderId).payment_status = 'PAID';
  // same PAN, new mobile
  let r = await place({ referralCode: CODE }, {}, { pan: first.who.pan, phone: person().phone });
  assert.equal(r.res.status, 422);
  assert.match(r.body.fields.referralCode, /cannot be used for this order/);
  // same mobile, new PAN
  r = await place({ referralCode: CODE }, {}, { pan: person().pan, phone: first.who.phone });
  assert.equal(r.res.status, 422);
  // an account that already has a paid report
  db.cibil_requests.push({ order_id: 'cm_' + 'b'.repeat(24), user_id: FRIEND.id, payment_status: 'PAID', pan_hash: 'x', mobile: 'y' });
  r = await place({ referralCode: CODE }, AS_FRIEND);
  assert.equal(r.res.status, 422);
});

test('code checks are limited per account, every refusal reads the same, and nobody can switch off someone else\'s code', async () => {
  ownerHasCode();
  const seen = person();
  db.cibil_requests.push({ order_id: 'cm_' + 'b'.repeat(24), user_id: null, payment_status: 'PAID', pan_hash: keyedHash('pan:' + seen.pan), mobile: '9000000001' });
  const prober = newAccount().headers;
  const answers = new Set();
  for (let i = 0; i < 6; i++) {
    const r = await place({ referralCode: CODE }, prober, { pan: seen.pan, phone: person().phone });
    assert.equal(r.res.status, 422);
    answers.add(r.body.fields.referralCode);
  }
  assert.equal(answers.size, 1, 'one answer for every refusal');
  const capped = await place({ referralCode: CODE }, prober);
  assert.equal(capped.res.status, 422, 'the 7th check of the day is refused, even for a real first report');
  assert.match(capped.body.fields.referralCode, /Too many/);
  // the code itself still works for everyone else
  const other = await place({ referralCode: CODE });
  assert.equal(other.res.status, 201);
  assert.equal(other.body.discount, 50);
  assert.equal((await place({}, prober)).res.status, 201, 'orders without a code are not affected');
});

test('the first-report discount cannot be put on two unpaid orders for the same PAN or mobile at once', async () => {
  ownerHasCode();
  const buyer = newAccount().headers;
  const first = await place({ referralCode: CODE }, buyer);
  assert.equal(first.res.status, 201);
  let r = await place({ referralCode: CODE }, buyer, first.who);
  assert.equal(r.res.status, 422, 'same PAN and mobile, second open order');
  r = await place({ referralCode: CODE }, newAccount().headers, { pan: first.who.pan, phone: person().phone });
  assert.equal(r.res.status, 422, 'same PAN from another account');
  // once the first order is long gone unpaid, the PAN can use a code again
  db.cibil_requests.find((x) => x.order_id === first.body.orderId).created_at = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  r = await place({ referralCode: CODE }, buyer, first.who);
  assert.equal(r.res.status, 201);
});

test('deleting an account does not make its PAN and mobile a first report again', async () => {
  ownerHasCode();
  const acct = newAccount();
  const who = person();
  db.cibil_requests.push({ order_id: 'cm_' + 'e'.repeat(24), user_id: acct.id, payment_status: 'PAID', pan_hash: keyedHash('pan:' + who.pan), mobile: who.phone });
  const del = await deletePOST(req('/api/account/delete', { confirm: 'DELETE' }, acct.headers));
  assert.equal(del.status, 200);
  assert.deepEqual(db.deleted, [acct.id]);
  assert.equal(db.cibil_requests.some((x) => x.user_id === acct.id), false, 'the rows went with the account');
  assert.deepEqual(db.referral_used.map((x) => [x.pan_hash, x.phone_hash]), [[keyedHash('pan:' + who.pan), keyedHash('phone:' + who.phone)]], 'only the keyed hashes are kept');
  const r = await place({ referralCode: CODE }, {}, who);
  assert.equal(r.res.status, 422);
  assert.match(r.body.fields.referralCode, /cannot be used for this order/);
});

test('with the referral switch off, deleting an account keeps nothing', async () => {
  delete process.env.REFERRALS_ENABLED;
  const acct = newAccount();
  db.cibil_requests.push({ order_id: 'cm_' + 'e'.repeat(24), user_id: acct.id, payment_status: 'PAID', pan_hash: keyedHash('pan:X'), mobile: '9876543210' });
  assert.equal((await deletePOST(req('/api/account/delete', { confirm: 'DELETE' }, acct.headers))).status, 200);
  assert.equal(db.referral_used.length, 0);
});

test('the cron works through more than 50 pending orders and sends orders that are not settled to the back', async () => {
  ownerHasCode();
  process.env.CRON_SECRET = 'cron-secret-for-tests';
  const store = getStore();
  const old = Date.now() - 60 * 60e3;
  // 120 old entries whose orders are gone (abandoned and expired from the store) in front of the queue
  for (let i = 0; i < 120; i++) await store.zadd('cm:pending', old + i, 'cm_' + String(i).padStart(24, '0'));
  // an unpaid order that is still open, and a paid referral order whose reward is still owed, at the back
  const open = (await place()).body;
  await store.zadd('cm:pending', old + 500, open.orderId);
  const paid = (await place({ referralCode: CODE })).body;
  payRz(paid.gatewayOrderId);
  db.failRpc = 1;
  await status(paid);
  assert.equal(balance(OWNER.id), 0);
  await store.zadd('cm:pending', old + 600, paid.orderId);
  const before = Date.now();
  const r = await reconcileGET(new Request('https://credmates.test/api/cron/reconcile', { headers: { authorization: 'Bearer cron-secret-for-tests' } }));
  const sum = await r.json();
  assert.equal(r.status, 200);
  assert.equal(balance(OWNER.id), 50, 'the reward at the back of the queue was reached');
  assert.equal(sum.left, false);
  const due = await store.zrangeByScore('cm:pending', before - 1, 1000);
  assert.deepEqual(due, [], 'nothing old is left at the front');
  const all = await store.zrangeByScore('cm:pending', Date.now() + 1, 1000);
  assert.deepEqual(all, [open.orderId], 'the open order is kept, with a new place at the back');
});

test('the full list price paid on a discounted order is not accepted as a match: it is held for review', async () => {
  ownerHasCode();
  const { body: o } = await place({ referralCode: CODE });
  payRz(o.gatewayOrderId, 14900);
  const v = await status(o);
  assert.equal(v.state, 'REVIEW');
  assert.equal(balance(OWNER.id), 0, 'no reward for an order that is not delivered');
});

test('a report that fails is refunded for what was paid (Rs 99), and no reward is given', async () => {
  ownerHasCode();
  setReportProvider(async () => { const e = new Error('bureau says no'); e.permanent = true; throw e; });
  const { body: o } = await place({ referralCode: CODE });
  payRz(o.gatewayOrderId);
  const v = await status(o);
  assert.equal(v.state, 'REFUNDED');
  assert.equal(rz.refunds[0].amount, 9900);
  assert.equal(balance(OWNER.id), 0);
  assert.equal(db.rpcCalls.filter((c) => c.fn === 'fm_referral_reward').length, 0);
});

test('if the database is down at delivery, the reward is retried until it goes through', async () => {
  ownerHasCode();
  const { body: o } = await place({ referralCode: CODE });
  payRz(o.gatewayOrderId);
  db.failRpc = 1;
  assert.equal((await status(o)).state, 'READY');
  assert.equal(balance(OWNER.id), 0);
  await status(o);
  assert.equal(balance(OWNER.id), 50);
});

test('the reward is still given by the cron when nobody opens the page again', async () => {
  ownerHasCode();
  process.env.CRON_SECRET = 'cron-secret-for-tests';
  const { body: o } = await place({ referralCode: CODE });
  payRz(o.gatewayOrderId);
  db.failRpc = 1;
  await status(o);
  const store = getStore();
  await store.zadd('cm:pending', Date.now() - 5 * 60e3, o.orderId);
  const r = await reconcileGET(new Request('https://credmates.test/api/cron/reconcile', { headers: { authorization: 'Bearer cron-secret-for-tests' } }));
  assert.equal(r.status, 200);
  assert.equal(balance(OWNER.id), 50);
});

test('the wallet pays Rs 50 of a report for a logged-in owner, and only with enough balance', async () => {
  ownerHasCode();
  let r = await place({ useWallet: true }, AS_OWNER);
  assert.equal(r.res.status, 422, 'empty wallet');
  assert.ok(r.body.fields.useWallet);
  db.ledger.push({ user_id: OWNER.id, amount: 50, kind: 'referral_reward', order_id: 'cm_' + 'c'.repeat(24) });
  r = await place({ useWallet: true }, AS_OWNER);
  assert.equal(r.res.status, 201);
  assert.equal(r.body.amount, 99);
  assert.equal(rz.orders.get(r.body.gatewayOrderId).amount, 9900);
  assert.equal(balance(OWNER.id), 0, 'taken from the wallet');
  const again = await place({ useWallet: true }, AS_OWNER);
  assert.equal(again.res.status, 422, 'the same Rs 50 cannot be used twice');
  payRz(r.body.gatewayOrderId);
  assert.equal((await status(r.body)).state, 'READY');
  assert.equal(balance(OWNER.id), 0, 'spent for good once paid');
});

test('a guest cannot use a wallet', async () => {
  const r = await place({ useWallet: true });
  assert.equal(r.res.status, 401);
});

test('wallet money used on an order that was never paid goes back to the wallet', async () => {
  ownerHasCode();
  db.ledger.push({ user_id: OWNER.id, amount: 50, kind: 'referral_reward', order_id: 'cm_' + 'd'.repeat(24) });
  const { body: o } = await place({ useWallet: true }, AS_OWNER);
  assert.equal(balance(OWNER.id), 0);
  const store = getStore();
  const saved = JSON.parse(await store.get('cm:order:' + o.orderId));
  saved.expiresAt = Date.now() - 2 * 60 * 60 * 1000;
  await store.set('cm:order:' + o.orderId, JSON.stringify(saved), 3600);
  assert.equal((await status(o)).state, 'EXPIRED');
  assert.equal(balance(OWNER.id), 50, 'given back');
  await status(o);
  assert.equal(balance(OWNER.id), 50, 'given back once');
});

test('a late payment on a wallet order whose Rs 50 already went back is refunded, so the wallet cannot be used twice', async () => {
  ownerHasCode();
  db.ledger.push({ user_id: OWNER.id, amount: 50, kind: 'referral_reward', order_id: 'cm_' + 'f'.repeat(24) });
  const { body: o } = await place({ useWallet: true }, AS_OWNER);
  const store = getStore();
  const saved = JSON.parse(await store.get('cm:order:' + o.orderId));
  saved.expiresAt = Date.now() - 2 * 60 * 60 * 1000;
  await store.set('cm:order:' + o.orderId, JSON.stringify(saved), 3600);
  assert.equal((await status(o)).state, 'EXPIRED');
  assert.equal(balance(OWNER.id), 50, 'given back');
  // the customer now pays the old Razorpay order anyway; Razorpay tells us
  payRz(o.gatewayOrderId);
  const p = rz.payments.get(o.gatewayOrderId)[0];
  const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: p.id, order_id: o.gatewayOrderId, status: 'captured' } } } });
  const sig = createHmac('sha256', 'rzp_webhook_secret').update(raw).digest('hex');
  const wh = await rzWebhookPOST(new Request('https://credmates.test/api/razorpay/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig }, body: raw }));
  assert.equal(wh.status, 200);
  const v = await status(o);
  assert.notEqual(v.state, 'READY', 'no report at the wallet price once the wallet money went back');
  assert.equal(v.state, 'REFUNDED');
  assert.deepEqual(rz.refunds.map((r) => r.amount), [9900], 'the late payment is returned in full');
  assert.equal(balance(OWNER.id), 50, 'and the wallet still has its Rs 50, once');
  const again = await place({ useWallet: true }, AS_OWNER);
  assert.equal(again.res.status, 201, 'the Rs 50 can be used on a new order');
  assert.equal(balance(OWNER.id), 0);
});

test('wallet money goes back when Razorpay cannot open the order', async () => {
  ownerHasCode();
  db.ledger.push({ user_id: OWNER.id, amount: 50, kind: 'referral_reward', order_id: 'cm_' + 'e'.repeat(24) });
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url).startsWith('https://api.razorpay.com/v1/orders') && (init.method || 'GET') === 'POST' ? new Response('{}', { status: 500 }) : saved(url, init));
  try {
    const r = await place({ useWallet: true }, AS_OWNER);
    assert.equal(r.res.status, 502);
  } finally { globalThis.fetch = saved; }
  assert.equal(balance(OWNER.id), 50);
});

test('the referral page data: code only after a paid report, own account only, with balance and month count', async () => {
  // not logged in
  assert.equal((await referralPOST(req('/api/account/referral', {}))).status, 401);
  // logged in, no paid report yet: no code
  let j = await (await referralPOST(req('/api/account/referral', {}, AS_FRIEND))).json();
  assert.equal(j.enabled, true);
  assert.equal(j.eligible, false);
  assert.equal(j.code, null);
  assert.equal(db.referral_codes.length, 0);
  // after a paid report a code is made once and kept
  db.cibil_requests.push({ order_id: 'cm_' + 'f'.repeat(24), user_id: FRIEND.id, payment_status: 'PAID', pan_hash: 'p', mobile: 'm' });
  j = await (await referralPOST(req('/api/account/referral', {}, AS_FRIEND))).json();
  assert.equal(j.eligible, true);
  assert.match(j.code, /^SC[A-HJ-NP-Z2-9]{6}$/);
  const again = await (await referralPOST(req('/api/account/referral', {}, AS_FRIEND))).json();
  assert.equal(again.code, j.code);
  assert.equal(db.referral_codes.length, 1);
  assert.equal(j.balance, 0);
  assert.equal(j.monthlyCap, 10);
  // another origin is refused
  const bad = await referralPOST(new Request('https://credmates.test/api/account/referral', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.test', ...AS_FRIEND }, body: '{}' }));
  assert.equal(bad.status, 403);
});

test('My Orders shows what was paid after a discount', async () => {
  ownerHasCode();
  const { body: o } = await place({ referralCode: CODE }, AS_FRIEND);
  assert.equal(o.amount, 99);
  const j = await (await accountOrdersPOST(req('/api/account/orders', {}, AS_FRIEND))).json();
  assert.equal(j.orders.find((x) => x.orderId === o.orderId).amount, 99);
});

test('if the database is down, a code cannot be checked and nothing is charged', async () => {
  ownerHasCode();
  db.down = true;
  const r = await place({ referralCode: CODE });
  assert.equal(r.res.status, 503);
  assert.ok(r.body.fields.referralCode);
  assert.equal(rz.orders.size, 0);
});

test('the month starts at midnight India time', () => {
  assert.equal(monthStartIST(Date.parse('2026-12-09T10:00:00Z')), '2026-11-30T18:30:00.000Z');
  assert.equal(monthStartIST(Date.parse('2026-11-30T19:00:00Z')), '2026-11-30T18:30:00.000Z');
  assert.equal(monthStartIST(Date.parse('2026-11-30T18:00:00Z')), '2026-10-31T18:30:00.000Z');
});
