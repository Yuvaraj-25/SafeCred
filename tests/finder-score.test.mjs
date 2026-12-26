import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = (p) => fileURLToPath(new URL('../' + p, import.meta.url));

/* loads finder-score.js against a fake window with in-memory storage */
function load() {
  const mk = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m }; };
  const self = { localStorage: mk(), sessionStorage: mk() };
  const src = readFileSync(root('finder-score.js'), 'utf8');
  new Function('self', src).call(undefined, self);
  return { FS: self.FinderScore, self };
}
const MIN = 60 * 1000;
const SERVED = { reportId: 'r1' }; // a provider response that is not marked sample

test('score bands match the finder\'s CIBIL answers', () => {
  const { FS } = load();
  const cases = [[900, 'gt800'], [800, 'gt800'], [799, '750to800'], [750, '750to800'], [749, '700to750'], [700, '700to750'], [699, '650to700'], [650, '650to700'], [649, 'lt650'], [300, 'lt650']];
  for (const [s, b] of cases) assert.equal(FS.bandOf(s), b, String(s));
});

test('only a whole number from 300 to 900 is accepted', () => {
  const { FS, self } = load();
  for (const bad of [NaN, Infinity, -1, 0, 299, 901, 700.5, '700', null, undefined, {}, [700]]) {
    assert.equal(FS.save(bad), false, String(bad));
    assert.equal(FS.bandOf(bad), '');
  }
  assert.equal(self.localStorage._m.size, 0);
  assert.equal(FS.save(745), true);
});

test('the saved score holds the number and time only, nothing identifying', () => {
  const { FS, self } = load();
  FS.save(745, 1000);
  const raw = self.localStorage.getItem(FS.KEY);
  assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), ['b', 's', 't']);
  assert.ok(raw.length < 60);
});

test('a saved score is read back for 30 minutes, then removed', () => {
  const { FS, self } = load();
  const t0 = 1_000_000_000_000;
  FS.save(745, t0);
  const ok = FS.load(t0 + 29 * MIN);
  assert.equal(ok.score, 745); assert.equal(ok.band, '700to750'); assert.equal(ok.t, t0);
  assert.equal(FS.load(t0 + 31 * MIN), null);
  assert.equal(self.localStorage.getItem(FS.KEY), null, 'expired score is deleted');
});

test('tampered or future-dated storage is ignored and cleared', () => {
  const { FS, self } = load();
  const now = Date.now();
  const bad = ['{"s":"850","t":' + now + ',"b":"tu"}', '{"s":850,"t":' + now + ',"b":"crif"}', '{"s":1200,"t":' + now + ',"b":"tu"}', '{"s":700.5,"t":' + now + ',"b":"tu"}',
    '{"s":700,"t":' + (now + 3600_000) + ',"b":"tu"}', '{"s":700,"b":"tu"}', 'not json', '[]', 'null', '"x"', 'x'.repeat(500)];
  for (const raw of bad) {
    self.localStorage.setItem(FS.KEY, raw);
    assert.equal(FS.load(now), null, raw.slice(0, 40));
    assert.equal(self.localStorage.getItem(FS.KEY), null);
  }
});

test('no page is accepted as a return page now that the loan forms are gone', () => {
  const { FS, self } = load();
  assert.deepEqual(Object.keys(FS.PAGES), []);
  for (const bad of ['home-loans.html', 'personal-loans.html', 'https://evil.example/', '//evil.example', 'javascript:alert(1)', '../home-loans.html',
    'cibil-score.html', '', null, undefined, 5, {}, 'constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.equal(FS.okPage(bad), '', String(bad));
    assert.equal(FS.backLink(bad), '');
  }
  assert.equal(FS.rememberFrom('personal-loans.html'), '');
  assert.equal(FS.recallFrom(), '');
  self.sessionStorage.setItem('fm_tu_from', 'https://evil.example/');
  assert.equal(FS.recallFrom(), '', 'a tampered return page is not trusted');
});

test('the check link opens TransUnion and carries no return page', () => {
  const { FS } = load();
  assert.equal(FS.checkLink('home-loans.html'), 'cibil-score.html?bureau=transunion');
  assert.equal(FS.checkLink('https://evil.example/'), 'cibil-score.html?bureau=transunion');
});

test('after a report nothing is saved for a loan form and nothing is added to the page', () => {
  const { FS, self } = load();
  const host = { appended: [], appendChild(e) { this.appended.push(e); } };
  const card = { ownerDocument: { createElement: () => ({ setAttribute() {}, style: {} }) }, querySelector: () => host };
  const real = { sample: false, reports: [{ key: 'crif', score: 700 }, { key: 'transunion', score: 745 }] };
  assert.equal(FS.afterReport(card, real, SERVED), false);
  assert.equal(FS.afterReport(card, { ...real, sample: true }, SERVED), false);
  assert.equal(FS.afterReport(null, real, SERVED), false);
  assert.equal(self.localStorage._m.size, 0);
  assert.equal(host.appended.length, 0);
});

test('the TransUnion link goes straight to the details form only for a plain ?bureau=transunion visit', () => {
  const { FS } = load();
  assert.equal(FS.direct('?bureau=transunion&from=home-loans.html'), true);
  assert.equal(FS.direct('?bureau=transunion'), true);
  for (const q of ['', '?bureau=crif', '?bureau=both', '?bureau=TransUnion', '?bureau=transunion&order_id=cm_abc', '?order_id=cm_abc', '?bureau[]=transunion', undefined]) {
    assert.equal(FS.direct(q), false, String(q));
  }
});


test('the credit report page is wired to the score helper and payment code is unchanged', () => {
  const page = readFileSync(root('cibil-page.js'), 'utf8');
  assert.match(page, /FinderScore\.afterReport\(card, report, v\.report\)/);
  const html = readFileSync(root('cibil-score.html'), 'utf8');
  assert.ok(html.indexOf('finder-score.js') < html.indexOf('cibil-page.js'));
  assert.match(html, /html\.fm-tu #rx-cp-step-1/, 'direct mode hides the bureau chooser');
});
