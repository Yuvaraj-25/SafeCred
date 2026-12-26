// CRIF credit report provider: request shape, every documented response, routing and log hygiene.
// The provider is faked: no real request leaves the machine and nothing is billed.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.DATA_ENC_KEY = randomBytes(32).toString('base64');

const { fetchCrifReport, crifBody, splitName, CRIF_URL_DEFAULT, BureauError } = await import('../api/_lib/crif.js');
const { fetchReport, setReportProvider } = await import('../api/_lib/bureau.js');
const { encrypt, decrypt } = await import('../api/_lib/crypto.js');
const { publicView } = await import('../api/_lib/orders.js');
const { validateOrderInput } = await import('../api/_lib/validate.js');

const INPUT = { bureau: 'crif', name: 'Raj Kumar Sharma', pan: 'ABCPS1234F', phone: '9876543210', gender: null, live: true }; // paid in Razorpay's live mode
const LINK = 'https://reports.example.test/crif/abc123.pdf';
const realFetch = globalThis.fetch;
let calls, reply, logs;
const realLog = console.log, realErr = console.error;

function respond(status, body) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); }
const OK = { data: { client_id: 'credit_report_crif_pdf_xyz', id_number: 'ABCPS1234F', id_type: 'PAN', mobile: '9876543210', name: 'RAJ SHARMA', credit_score: '777', credit_report: '', credit_report_link: LINK }, status_code: 200, success: true, message: 'Success', message_code: 'success' };

beforeEach(() => {
  process.env.CRIF_API_KEY = 'test_key_123';
  process.env.CRIF_API_SECRET = 'test_secret_456';
  delete process.env.CRIF_API_URL;
  calls = []; logs = [];
  reply = () => respond(200, OK);
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return reply(); };
  console.log = (l) => logs.push(String(l)); console.error = (l) => logs.push(String(l));
  setReportProvider(null);
  process.env.VERCEL_ENV = 'production'; // the production site (INPUT is a live payment)
});
afterEach(() => { globalThis.fetch = realFetch; console.log = realLog; console.error = realErr; delete process.env.VERCEL_ENV; });

async function fails(fn) {
  try { await fn(); } catch (e) { return e; }
  assert.fail('expected an error');
}

test('request: POST to the documented endpoint with both keys, JSON headers and the exact body', async () => {
  await fetchCrifReport(INPUT);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, CRIF_URL_DEFAULT);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['X-API-KEY'], 'test_key_123');
  assert.equal(init.headers['X-API-SECRET'], 'test_secret_456');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.headers.Accept, 'application/json');
  assert.deepEqual(JSON.parse(init.body), { first_name: 'RAJ', last_name: 'KUMAR SHARMA', mobile: '9876543210', pan: 'ABCPS1234F', consent: 'Y' });
});

test('input: names split, mobile prefixes removed, PAN upper-cased; bad details never reach the provider', async () => {
  assert.deepEqual(splitName('  priya   kulkarni '), { first: 'PRIYA', last: 'KULKARNI' });
  assert.equal(crifBody({ ...INPUT, phone: '+91 98765 43210', pan: 'abcps1234f' }).mobile, '9876543210');
  assert.equal(crifBody({ ...INPUT, pan: 'abcps1234f' }).pan, 'ABCPS1234F');
  for (const bad of [{ name: 'Raj' }, { phone: '5876543210' }, { pan: 'ABC1234' }]) {
    const e = await fails(() => fetchCrifReport({ ...INPUT, ...bad }));
    assert.ok(e instanceof BureauError && e.permanent, JSON.stringify(bad));
  }
  assert.equal(calls.length, 0, 'no request (and no charge) for details the provider would reject');
});

test('200: score and report link saved, link encrypted at rest', async () => {
  const r = await fetchCrifReport(INPUT);
  assert.equal(r.sample, false);
  assert.equal(r.bureau, 'crif');
  assert.equal(r.score, 777);
  assert.equal(r.clientId, 'credit_report_crif_pdf_xyz');
  assert.ok(r.linkEnc && !r.linkEnc.includes('example.test'), 'link is not stored in plain text');
  assert.equal(decrypt(r.linkEnc), LINK);
  assert.ok(!('link' in r));
});

test('200 without a score (thin file) still delivers the PDF; a reply with neither is retried', async () => {
  reply = () => respond(200, { ...OK, data: { ...OK.data, credit_score: '-1' } });
  const r = await fetchCrifReport(INPUT);
  assert.equal(r.score, null);
  assert.equal(decrypt(r.linkEnc), LINK);
  reply = () => respond(200, { ...OK, data: { ...OK.data, credit_score: '', credit_report_link: 'http://insecure.test/x.pdf' } });
  const e = await fails(() => fetchCrifReport(INPUT));
  assert.equal(e.code, 'bad_reply');
  assert.equal(e.permanent, false);
});

test('422 consumer not found and 400 validation are final (refund, no retry)', async () => {
  reply = () => respond(422, { data: null, status_code: 422, success: false, message: 'Consumer Not Found In Bureau.', message_code: 'verification_error' });
  let e = await fails(() => fetchCrifReport(INPUT));
  assert.deepEqual([e.code, e.permanent, e.status], ['not_found', true, 422]);
  reply = () => respond(400, { data: null, status_code: 400, success: false, message: 'PAN Number Invalid PAN Number', message_code: 'invalid_pan' });
  e = await fails(() => fetchCrifReport(INPUT));
  assert.deepEqual([e.code, e.permanent, e.status], ['invalid_input', true, 400]);
});

test('401/403, 429, 500, network failure and timeout are retried (none of them is billed)', async () => {
  for (const [status, code] of [[401, 'auth'], [403, 'auth'], [429, 'rate_limited'], [500, 'provider_error'], [502, 'provider_error']]) {
    reply = () => respond(status, { data: null, status_code: status, success: false, message: 'x', message_code: 'x' });
    const e = await fails(() => fetchCrifReport(INPUT));
    assert.deepEqual([e.code, e.permanent], [code, false], String(status));
  }
  reply = () => { throw new TypeError('fetch failed'); };
  let e = await fails(() => fetchCrifReport(INPUT));
  assert.deepEqual([e.code, e.permanent], ['unreachable', false]);
  reply = () => { const x = new Error('timed out'); x.name = 'TimeoutError'; throw x; };
  e = await fails(() => fetchCrifReport(INPUT));
  assert.deepEqual([e.code, e.permanent], ['timeout', false]);
  reply = () => new Response('<html>gateway</html>', { status: 200 });
  e = await fails(() => fetchCrifReport(INPUT));
  assert.equal(e.permanent, false, 'a non-JSON reply is retried');
});

test('a sandbox URL can be set; anything that is not https is ignored', async () => {
  process.env.CRIF_API_URL = 'https://sandbox.example.test/crif';
  await fetchCrifReport(INPUT);
  assert.equal(calls[0].url, 'https://sandbox.example.test/crif');
  process.env.CRIF_API_URL = 'http://plain.example.test/crif';
  await fetchCrifReport(INPUT);
  assert.equal(calls[1].url, CRIF_URL_DEFAULT);
});

test('routing: CRIF uses the provider only when both keys are set', async () => {
  const r = await fetchReport(INPUT);
  assert.equal(r.sample, false);
  assert.equal(calls[0].url, CRIF_URL_DEFAULT);
  delete process.env.CRIF_API_SECRET;
  assert.deepEqual(await fetchReport(INPUT), { sample: true });
  assert.deepEqual(await fetchReport({ ...INPUT, bureau: 'transunion', gender: 'male' }), { sample: true }, 'no keys at all: sample');
  assert.equal(calls.length, 1, 'only the configured order called the provider');
});

test('safety rule: the paid bureau call runs only for a live payment on the production site', async () => {
  const cases = [
    ['live payment, production site', { VERCEL_ENV: 'production' }, true, true],
    ['test payment, production site', { VERCEL_ENV: 'production' }, false, false],
    ['older order without the live mark, production site', { VERCEL_ENV: 'production' }, undefined, false],
    ['live payment, preview deployment', { VERCEL_ENV: 'preview' }, true, false],
    ['live payment, no environment (local)', {}, true, false],
    ['nothing set', {}, undefined, false]
  ];
  for (const bureau of ['crif', 'transunion', 'both']) {
    for (const [name, env, live, allowed] of cases) {
      delete process.env.VERCEL_ENV;
      Object.assign(process.env, env);
      calls.length = 0;
      const r = await fetchReport({ ...INPUT, bureau, gender: 'male', live });
      assert.equal(calls.length > 0, allowed, bureau + ' / ' + name + ': provider called');
      if (!allowed) assert.deepEqual(r, { sample: true }, bureau + ' / ' + name + ': our team sends the report');
    }
  }
  assert.ok(logs.some((l) => /bureau_not_live/.test(l)), 'a blocked call is logged');
  assert.ok(!logs.join(' ').includes('ABCPS1234F') && !logs.join(' ').includes('9876543210'), 'the log holds no personal data');
});

test('logs never contain the name, PAN, mobile, link or keys', async () => {
  await fetchCrifReport(INPUT);
  reply = () => respond(400, { data: null, status_code: 400, success: false, message: 'PAN Number Invalid ABCPS1234F', message_code: 'invalid_pan' });
  await fails(() => fetchCrifReport(INPUT));
  reply = () => respond(401, { data: null, status_code: 401, success: false, message: 'bad key test_key_123', message_code: 'unauthorized' });
  await fails(() => fetchCrifReport(INPUT));
  const all = logs.join('\n');
  assert.ok(logs.length >= 3, 'each outcome is logged');
  for (const secret of ['ABCPS1234F', '9876543210', 'Sharma', 'SHARMA', 'example.test', 'test_key_123', 'test_secret_456']) assert.ok(!all.includes(secret), 'log leaked ' + secret);
});

test('the order view decrypts the link for a ready report only', () => {
  const base = { id: 'cm_' + 'a'.repeat(24), v: 1, bureau: 'crif', amount: 149, gender: null, currency: 'INR', attempt: 'SUCCESS', tokenHash: 'x', nameEnc: encrypt('Raj Sharma'), panEnc: encrypt('ABCPS1234F'), phoneEnc: encrypt('9876543210'), panMasked: 'ABCPS****F', phoneMasked: '98******10', consentAt: 1, createdAt: 1, expiresAt: 2, payment: { id: 'p1', method: 'UPI', paidAt: '2026-11-28T10:00:00Z' }, report: { sample: false, bureau: 'crif', score: 777, linkEnc: encrypt(LINK), clientId: 'c1', fetchedAt: new Date().toISOString() } };
  const ready = publicView({ ...base, status: 'PAID', fulfil: 'DONE' });
  assert.equal(ready.state, 'READY');
  assert.equal(ready.report.link, LINK);
  assert.equal(ready.report.score, 777);
  assert.ok(!('linkEnc' in ready.report));
  assert.equal(publicView({ ...base, status: 'PAID', fulfil: 'IN_PROGRESS' }).report, null, 'no report before delivery');
  assert.deepEqual(publicView({ ...base, status: 'PAID', fulfil: 'DONE', report: { sample: true } }).report, { sample: true }, 'sample unchanged');
});

test('the PDF link is sent for 10 minutes after the bureau answered, then only the score stays', () => {
  const at = (msAgo) => ({ id: 'cm_' + 'b'.repeat(24), v: 1, bureau: 'crif', amount: 149, gender: null, currency: 'INR', attempt: 'SUCCESS', tokenHash: 'x', nameEnc: encrypt('Raj Sharma'), panEnc: encrypt('ABCPS1234F'), phoneEnc: encrypt('9876543210'), panMasked: 'ABCPS****F', phoneMasked: '98******10', consentAt: 1, createdAt: 1, expiresAt: 2, status: 'PAID', fulfil: 'DONE', payment: { id: 'p1', method: 'UPI', paidAt: '2026-11-28T10:00:00Z' }, report: { sample: false, bureau: 'crif', score: 777, linkEnc: encrypt(LINK), clientId: 'c1', fetchedAt: new Date(Date.now() - msAgo).toISOString() } });
  const fresh = publicView(at(60e3)).report;
  assert.equal(fresh.link, LINK);
  assert.equal(fresh.linkExpired, false);
  assert.ok(fresh.linkExpiresIn > 500 && fresh.linkExpiresIn <= 520, 'about 8 min 40 s left after 1 minute (10 min minus a 20 s margin)');
  const nearEnd = publicView(at(9 * 60e3 + 45e3)).report;
  assert.equal(nearEnd.link, null, 'hidden a little early so a click never opens a link that dies while loading');
  assert.equal(nearEnd.linkExpired, true);
  const old = publicView(at(3 * 3600e3)).report;
  assert.equal(old.link, null);
  assert.equal(old.linkExpired, true);
  assert.equal(old.linkExpiresIn, 0);
  assert.equal(old.score, 777, 'the score is still shown after the link expires');
  assert.ok(!('linkEnc' in old));
  const future = publicView(at(-3600e3)).report;
  assert.ok(future.linkExpiresIn <= 580, 'a clock skew can never give more than the window');
  const bad = publicView({ ...at(0), report: { ...at(0).report, fetchedAt: 'not a date' } }).report;
  assert.equal(bad.link, null, 'an unknown report time is treated as expired');
});

test('order form: CRIF and both need a first and last name; TransUnion alone does not', () => {
  const body = { bureau: 'crif', name: 'Raj', pan: 'ABCPS1234F', phone: '9876543210', consent: true };
  assert.throws(() => validateOrderInput(body), (e) => Boolean(e.extra && /first and last name/.test(e.extra.fields.name)));
  assert.throws(() => validateOrderInput({ ...body, bureau: 'both', gender: 'male' }), (e) => Boolean(e.extra && e.extra.fields.name));
  assert.equal(validateOrderInput({ ...body, bureau: 'transunion', gender: 'male' }).name, 'Raj');
  assert.equal(validateOrderInput({ ...body, name: 'Raj Sharma' }).name, 'Raj Sharma');
});

test('first and last name from the form go to CRIF exactly as typed (in capitals), never split', async () => {
  await fetchCrifReport({ ...INPUT, name: 'Sai Kumar Reddy', firstName: ' Sai  Kumar', lastName: 'Reddy ' });
  assert.deepEqual(JSON.parse(calls[0].init.body), { first_name: 'SAI KUMAR', last_name: 'REDDY', mobile: '9876543210', pan: 'ABCPS1234F', consent: 'Y' });
  assert.ok(!logs.some((l) => /SAI|Reddy/i.test(l)), 'the name is never logged');
  // a missing or bad part stops before the paid call, as a final error (the order is refunded, never charged)
  for (const bad of [{ firstName: '', lastName: 'Sharma' }, { firstName: 'Rahul', lastName: null }, { firstName: 'R<b>', lastName: 'Sharma' }, { firstName: 'Rahul', lastName: 'S'.repeat(40) }]) {
    const e = await fails(() => fetchCrifReport({ ...INPUT, ...bad }));
    assert.ok(e instanceof BureauError && e.permanent, JSON.stringify(bad));
  }
  assert.equal(calls.length, 1, 'no call for bad names');
});

test('order form: two name boxes, each checked on its own; the full name is "first last"', () => {
  const body = { bureau: 'crif', firstName: ' Rahul ', lastName: 'Sharma', pan: 'ABCPS1234F', phone: '9876543210', consent: true };
  const ok = validateOrderInput(body);
  assert.deepEqual([ok.firstName, ok.lastName, ok.name], ['Rahul', 'Sharma', 'Rahul Sharma']);
  assert.equal(validateOrderInput({ ...body, name: 'Someone Else' }).name, 'Rahul Sharma', 'the boxes win over a full name');
  assert.equal(validateOrderInput({ ...body, firstName: 'R'.repeat(39) }).firstName.length, 39);
  assert.throws(() => validateOrderInput({ ...body, firstName: 'R'.repeat(40) }), (e) => Boolean(e.extra && e.extra.fields.firstName));
  assert.throws(() => validateOrderInput({ ...body, lastName: 'Sharma1' }), (e) => Boolean(e.extra && e.extra.fields.lastName && !e.extra.fields.firstName));
  // an older page that sends one full name: accepted as before, no parts
  const old = validateOrderInput({ bureau: 'crif', name: 'Raj Kumar Sharma', pan: 'ABCPS1234F', phone: '9876543210', consent: true });
  assert.deepEqual([old.name, old.firstName, old.lastName], ['Raj Kumar Sharma', null, null]);
});
