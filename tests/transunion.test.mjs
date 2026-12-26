// TransUnion CIBIL report and "both" (CRIF + TransUnion) from the bureau provider. The provider is faked:
// no real request leaves the machine and nothing is billed.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.DATA_ENC_KEY = randomBytes(32).toString('base64');

const { fetchTransunionReport, transunionBody, fetchBothReports, TRANSUNION_URL_DEFAULT } = await import('../api/_lib/transunion.js');
const { CRIF_URL_DEFAULT } = await import('../api/_lib/crif.js');
const { fetchReport, setReportProvider } = await import('../api/_lib/bureau.js');
const { encrypt, decrypt } = await import('../api/_lib/crypto.js');
const { publicView } = await import('../api/_lib/orders.js');

const INPUT = { bureau: 'transunion', name: 'Naman Sharma', pan: 'SMJPS1234F', phone: '8445559086', gender: 'Male', live: true }; // paid in Razorpay's live mode
const TU_LINK = 'https://reports.example.test/tu/xyz.pdf', CRIF_LINK = 'https://reports.example.test/crif/abc.pdf';
const realFetch = globalThis.fetch, realLog = console.log, realErr = console.error;
let calls, replies, logs;
const respond = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (link, score) => respond(200, { data: { client_id: 'credit_report_cibil_pdf_x', id_number: 'SMJPS1234F', id_type: 'PAN', mobile: '8445559086', name: 'NAMAN SHARMA', credit_score: score, credit_report_link: link }, status_code: 200, success: true, message: 'Success', message_code: 'success' });
const notFound = () => respond(422, { data: null, status_code: 422, success: false, message: 'Consumer Not Found In Bureau.', message_code: 'verification_error' });

beforeEach(() => {
  for (const k of ['TRANSUNION_API_KEY', 'TRANSUNION_API_SECRET', 'TRANSUNION_API_URL', 'CRIF_API_URL']) delete process.env[k];
  process.env.CRIF_API_KEY = 'shared_key_1'; process.env.CRIF_API_SECRET = 'shared_secret_2';
  calls = []; logs = [];
  replies = { [TRANSUNION_URL_DEFAULT]: () => ok(TU_LINK, '788'), [CRIF_URL_DEFAULT]: () => ok(CRIF_LINK, '709') };
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return replies[String(url)](); };
  console.log = (l) => logs.push(String(l)); console.error = (l) => logs.push(String(l));
  setReportProvider(null);
  process.env.VERCEL_ENV = 'production'; // the production site (INPUT is a live payment)
});
afterEach(() => { globalThis.fetch = realFetch; console.log = realLog; console.error = realErr; delete process.env.VERCEL_ENV; });
async function fails(fn) { try { await fn(); } catch (e) { return e; } assert.fail('expected an error'); }

test('request: POST to the TransUnion endpoint with the documented body (name, pan, mobile, gender, consent)', async () => {
  const r = await fetchTransunionReport(INPUT);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, TRANSUNION_URL_DEFAULT);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['X-API-KEY'], 'shared_key_1', 'falls back to the CRIF keys (same provider)');
  assert.equal(init.headers['X-API-SECRET'], 'shared_secret_2');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.headers.Accept, 'application/json');
  assert.deepEqual(JSON.parse(init.body), { name: 'Naman Sharma', pan: 'SMJPS1234F', mobile: '8445559086', gender: 'male', consent: 'Y' });
  assert.equal(r.bureau, 'transunion');
  assert.equal(r.score, 788);
  assert.equal(decrypt(r.linkEnc), TU_LINK);
});

test('separate TransUnion keys are used when both are set; a half pair is refused, never mixed', async () => {
  process.env.TRANSUNION_API_KEY = 'tu_key'; process.env.TRANSUNION_API_SECRET = 'tu_secret';
  await fetchTransunionReport(INPUT);
  assert.equal(calls[0].init.headers['X-API-KEY'], 'tu_key');
  assert.equal(calls[0].init.headers['X-API-SECRET'], 'tu_secret');
  delete process.env.TRANSUNION_API_SECRET;
  const e = await fails(() => fetchTransunionReport(INPUT));
  assert.equal(e.code, 'not_configured');
  assert.equal(calls.length, 1, 'no call with a mixed key pair');
});

test('bad details stop before any call: name, mobile, PAN and gender', async () => {
  for (const bad of [{ name: '1' }, { phone: '1234567890' }, { pan: 'SMJP1234F' }, { gender: 'other' }, { gender: null }]) {
    const e = await fails(() => fetchTransunionReport({ ...INPUT, ...bad }));
    assert.ok(e.permanent, JSON.stringify(bad));
  }
  assert.equal(transunionBody({ ...INPUT, phone: '+91 84455 59086', pan: 'smjps1234f' }).mobile, '8445559086');
  assert.equal(calls.length, 0);
});

test('outcomes follow the same rules as CRIF: 422 and 400 final, 401/5xx retried', async () => {
  replies[TRANSUNION_URL_DEFAULT] = notFound;
  let e = await fails(() => fetchTransunionReport(INPUT));
  assert.deepEqual([e.code, e.permanent, e.detail], ['not_found', true, 'transunion']);
  replies[TRANSUNION_URL_DEFAULT] = () => respond(400, { data: null, status_code: 400, success: false, message: 'PAN Number Invalid', message_code: 'invalid_pan' });
  e = await fails(() => fetchTransunionReport(INPUT));
  assert.deepEqual([e.code, e.permanent, e.detail], ['invalid_input', true, 'invalid_pan']);
  for (const st of [401, 403, 500]) {
    replies[TRANSUNION_URL_DEFAULT] = () => respond(st, { success: false });
    e = await fails(() => fetchTransunionReport(INPUT));
    assert.equal(e.permanent, false, String(st));
  }
});

test('routing: TransUnion and both go to the provider once keys are set', async () => {
  const tu = await fetchReport(INPUT);
  assert.equal(tu.bureau, 'transunion');
  const both = await fetchReport({ ...INPUT, bureau: 'both' });
  assert.equal(both.bureau, 'both');
  assert.deepEqual(both.reports.map((r) => [r.bureau, r.score]), [['crif', 709], ['transunion', 788]]);
  assert.deepEqual(calls.map((c) => c.url), [TRANSUNION_URL_DEFAULT, CRIF_URL_DEFAULT, TRANSUNION_URL_DEFAULT]);
});

test('both: CRIF not found stops before the TransUnion call; TransUnion failure fails the whole order', async () => {
  replies[CRIF_URL_DEFAULT] = notFound;
  let e = await fails(() => fetchBothReports({ ...INPUT, bureau: 'both' }));
  assert.deepEqual([e.code, e.detail], ['not_found', 'crif']);
  assert.deepEqual(calls.map((c) => c.url), [CRIF_URL_DEFAULT], 'TransUnion not called (and not billed)');
  calls.length = 0;
  replies[CRIF_URL_DEFAULT] = () => ok(CRIF_LINK, '709');
  replies[TRANSUNION_URL_DEFAULT] = notFound;
  e = await fails(() => fetchBothReports({ ...INPUT, bureau: 'both' }));
  assert.deepEqual([e.code, e.detail], ['not_found', 'transunion']);
  calls.length = 0;
  e = await fails(() => fetchBothReports({ ...INPUT, bureau: 'both', gender: '' }));
  assert.equal(calls.length, 0, 'bad TransUnion details stop before paying for CRIF');
});

test('the order view decrypts both links of a "both" report', () => {
  const o = { id: 'cm_' + 'b'.repeat(24), v: 1, bureau: 'both', amount: 299, gender: 'male', currency: 'INR', status: 'PAID', fulfil: 'DONE', attempt: 'SUCCESS', tokenHash: 'x', nameEnc: encrypt('Naman Sharma'), panEnc: encrypt('SMJPS1234F'), phoneEnc: encrypt('8445559086'), panMasked: 'SMJPS****F', phoneMasked: '84******86', consentAt: 1, createdAt: 1, expiresAt: 2, payment: { id: 'p', method: 'UPI', paidAt: 'x' },
    report: { sample: false, bureau: 'both', reports: [{ sample: false, bureau: 'crif', score: 709, linkEnc: encrypt(CRIF_LINK), fetchedAt: new Date().toISOString() }, { sample: false, bureau: 'transunion', score: 788, linkEnc: encrypt(TU_LINK), fetchedAt: new Date().toISOString() }] } };
  const v = publicView(o);
  assert.deepEqual(v.report.reports.map((r) => r.link), [CRIF_LINK, TU_LINK]);
  assert.ok(v.report.reports.every((r) => !('linkEnc' in r)));
});

test('logs never contain the name, PAN, mobile, links or keys', async () => {
  await fetchReport({ ...INPUT, bureau: 'both' });
  replies[TRANSUNION_URL_DEFAULT] = notFound;
  await fails(() => fetchTransunionReport(INPUT));
  const all = logs.join('\n');
  assert.ok(logs.length >= 3);
  for (const secret of ['SMJPS1234F', '8445559086', 'Naman', 'NAMAN', 'example.test', 'shared_key_1', 'shared_secret_2']) assert.ok(!all.includes(secret), 'log leaked ' + secret);
});

test('first and last name from the form: TransUnion gets "first last" as typed; a bad part stops before any call', async () => {
  assert.equal(transunionBody({ ...INPUT, name: 'Naman Kumar Sharma', firstName: ' Naman ', lastName: 'Sharma' }).name, 'Naman Sharma');
  for (const bad of [{ firstName: 'Naman', lastName: '' }, { firstName: '1Naman', lastName: 'Sharma' }]) {
    assert.throws(() => transunionBody({ ...INPUT, ...bad }), (e) => e.code === 'invalid_input' && e.permanent === true, JSON.stringify(bad));
  }
});
