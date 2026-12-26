// /api/cibil/status with { pdf: true }: the bureau's PDF sent from our own site as a file, only with the order's token and only while the
// report's link window is open. The bureau's PDF host is faked: no real request leaves the machine.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.CM_STORE = 'memory';
process.env.DATA_ENC_KEY = randomBytes(32).toString('base64');
process.env.SITE_URL = 'https://credmates.test';
delete process.env.VERCEL_ENV;

const { resetStoreForTests, getStore } = await import('../api/_lib/store.js');
const { encrypt, sha256 } = await import('../api/_lib/crypto.js');
const { saveOrder } = await import('../api/_lib/orders.js');
const { POST: statusPOST } = await import('../api/cibil/status.js');
const { PDF_MAX_BYTES } = await import('../api/_lib/pdf.js');
const pdfPOST = (r) => statusPOST(r);

const ORIGIN = 'https://credmates.test';
const CRIF_LINK = 'https://reports.example.test/crif/abc.pdf', TU_LINK = 'https://reports.example.test/tu/xyz.pdf';
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(2000)]);
const TOKEN = 'tok_' + 'a'.repeat(40);
const realFetch = globalThis.fetch, realErr = console.error;
let fetched, hosts;

let n = 0;
function order(report, extra = {}) {
  const id = 'cm_' + (++n).toString(16).padStart(24, '0');
  return { id, v: 1, bureau: report.bureau, amount: 149, gender: null, currency: 'INR', attempt: 'SUCCESS', tokenHash: sha256(TOKEN), nameEnc: encrypt('Raj Sharma'), panEnc: encrypt('ABCPS1234F'), phoneEnc: encrypt('9876543210'), panMasked: 'ABCPS****F', phoneMasked: '98******10', consentAt: 1, createdAt: 1, expiresAt: 2, status: 'PAID', fulfil: 'DONE', payment: { id: 'p1', method: 'UPI', paidAt: '2026-11-28T10:00:00Z' }, report, ...extra };
}
const one = (bureau, link, msAgo = 60e3) => ({ sample: false, bureau, score: 777, linkEnc: encrypt(link), clientId: 'c1', fetchedAt: new Date(Date.now() - msAgo).toISOString() });
async function saved(o) { await saveOrder(getStore(), o); return o; }
let ip = 0;
function req(body, { origin = ORIGIN } = {}) {
  return new Request('https://credmates.test/api/cibil/status', { method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), 'x-real-ip': `10.1.0.${++ip}` }, body: JSON.stringify({ pdf: true, ...body }) });
}

beforeEach(() => {
  resetStoreForTests();
  fetched = [];
  hosts = { [CRIF_LINK]: () => new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } }), [TU_LINK]: () => new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } }) };
  globalThis.fetch = async (url) => { fetched.push(String(url)); const h = hosts[String(url)]; if (!h) throw new Error('unexpected ' + url); return h(); };
  console.error = () => {};
});
afterEach(() => { globalThis.fetch = realFetch; console.error = realErr; });

test('a ready report: the PDF comes back as a file download from our own site', async () => {
  const o = await saved(order(one('crif', CRIF_LINK)));
  const res = await pdfPOST(req({ orderId: o.id, token: TOKEN }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="SafeCred-CRIF-CIBIL-Report\.pdf"$/);
  assert.equal(res.headers.get('cache-control'), 'no-store, max-age=0');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), PDF);
  assert.deepEqual(fetched, [CRIF_LINK]);
});

test('"both": i picks the CRIF (0) or TransUnion (1) report', async () => {
  const o = await saved(order({ sample: false, bureau: 'both', reports: [one('crif', CRIF_LINK), one('transunion', TU_LINK)] }));
  const tu = await pdfPOST(req({ orderId: o.id, token: TOKEN, i: 1 }));
  assert.equal(tu.status, 200);
  assert.match(tu.headers.get('content-disposition'), /TransUnion/);
  const crif = await pdfPOST(req({ orderId: o.id, token: TOKEN, i: 0 }));
  assert.match(crif.headers.get('content-disposition'), /CRIF/);
  assert.deepEqual(fetched, [TU_LINK, CRIF_LINK]);
});

test('wrong token, unknown order, another site or no origin: refused, the bureau is never asked', async () => {
  const o = await saved(order(one('crif', CRIF_LINK)));
  assert.equal((await pdfPOST(req({ orderId: o.id, token: 'tok_wrong' }))).status, 404);
  assert.equal((await pdfPOST(req({ orderId: o.id }))).status, 404);
  assert.equal((await pdfPOST(req({ orderId: 'cm_' + 'f'.repeat(24), token: TOKEN }))).status, 404);
  assert.equal((await pdfPOST(req({ orderId: o.id, token: TOKEN }, { origin: 'https://evil.test' }))).status, 403);
  assert.equal((await pdfPOST(req({ orderId: o.id, token: TOKEN }, { origin: null }))).status, 403);
  assert.equal(fetched.length, 0);
});

test('after the 10-minute window, or before the report is ready, there is no PDF (410), as on screen', async () => {
  const old = await saved(order(one('crif', CRIF_LINK, 9 * 60e3 + 45e3)));
  const r1 = await pdfPOST(req({ orderId: old.id, token: TOKEN }));
  assert.equal(r1.status, 410);
  assert.equal((await r1.json()).error, 'link_expired');
  const notDone = await saved(order(one('crif', CRIF_LINK), { fulfil: 'PENDING' }));
  assert.equal((await pdfPOST(req({ orderId: notDone.id, token: TOKEN }))).status, 410);
  const single = await saved(order(one('crif', CRIF_LINK)));
  assert.equal((await pdfPOST(req({ orderId: single.id, token: TOKEN, i: 1 }))).status, 410, 'no second report on a single order');
  assert.equal(fetched.length, 0);
});

test('the bureau failing, sending something that is not a PDF, or a PDF too large to send: a clear error', async () => {
  const o = await saved(order(one('crif', CRIF_LINK)));
  hosts[CRIF_LINK] = () => new Response('gone', { status: 403 });
  assert.equal((await pdfPOST(req({ orderId: o.id, token: TOKEN }))).status, 502);
  hosts[CRIF_LINK] = () => new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  assert.equal((await pdfPOST(req({ orderId: o.id, token: TOKEN }))).status, 502);
  hosts[CRIF_LINK] = () => { throw new TypeError('fetch failed'); };
  assert.equal((await pdfPOST(req({ orderId: o.id, token: TOKEN }))).status, 502);
  const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(PDF_MAX_BYTES)]);
  hosts[CRIF_LINK] = () => new Response(big, { status: 200 }); // no length header: counted while reading
  const r = await pdfPOST(req({ orderId: o.id, token: TOKEN }));
  assert.equal(r.status, 413);
  assert.equal((await r.json()).error, 'pdf_too_large');
});

test('a status call without pdf:true still returns the order view as JSON, never the file', async () => {
  const o = await saved(order(one('crif', CRIF_LINK)));
  const res = await statusPOST(new Request('https://credmates.test/api/cibil/status', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-real-ip': '10.2.0.1' }, body: JSON.stringify({ orderId: o.id, token: TOKEN }) }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  const v = await res.json();
  assert.equal(v.state, 'READY');
  assert.equal(v.report.link, CRIF_LINK);
  assert.equal(fetched.filter((u) => u === CRIF_LINK).length, 0, 'the PDF is not downloaded for a normal status call');
});
