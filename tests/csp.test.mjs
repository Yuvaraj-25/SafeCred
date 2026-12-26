// Guards the Content-Security-Policy in vercel.json. Its script-src allows the site's own files, three named outside
// hosts (Razorpay, Cloudflare Turnstile, Google Tag Manager) and each inline <script> by its SHA-256 hash.
// Editing an inline script changes its hash: this test then fails and names the page, so the new hash can be added
// instead of the script silently stopping on the live site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const ROOT = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8');
const vercel = JSON.parse(read('vercel.json'));
const csp = vercel.headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy').value;
const directive = (name) => (csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(name + ' ')) || '').split(/\s+/).slice(1);
const pages = readdirSync(ROOT).filter((f) => f.endsWith('.html'));
const scripts = readdirSync(ROOT).filter((f) => f.endsWith('.js') && !f.endsWith('.min.js'));

test('script-src is an allow-list with no unsafe-inline or unsafe-eval', () => {
  const src = directive('script-src');
  assert.ok(src.includes("'self'"));
  assert.ok(!src.includes("'unsafe-inline'") && !src.includes("'unsafe-eval'") && !src.includes('*') && !src.includes('https:'));
  assert.deepEqual(directive('object-src'), ["'none'"]);
  assert.deepEqual(directive('base-uri'), ["'self'"]);
  assert.deepEqual(directive('frame-ancestors'), ["'self'"]);
});

test('every inline script on every page is allowed by its hash', () => {
  const src = directive('script-src');
  for (const page of pages) {
    for (const m of read(page).matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
      if (/\ssrc=/.test(m[1] || '')) continue;
      if (/type=["']application\/ld\+json["']/.test(m[1] || '')) continue; // search-engine data, never executed: checked by the next test
      const h = "'sha256-" + createHash('sha256').update(m[2], 'utf8').digest('base64') + "'";
      assert.ok(src.includes(h), `${page}: an inline script changed or was added; add ${h} to script-src in vercel.json`);
    }
  }
});

test('no inline event handlers or javascript: links (the policy blocks them)', () => {
  const handler = /\son(click|load|error|change|submit|input|focus|blur|key\w+|mouse\w+)\s*=\s*\\?["']/;
  for (const f of pages.concat(scripts)) {
    const s = read(f);
    assert.ok(!handler.test(s), `${f} has an inline on…= handler`);
    assert.ok(!/href=\\?["']javascript:/i.test(s), `${f} has a javascript: link`);
  }
});

test('outside scripts the site loads are on the allow-list', () => {
  const src = directive('script-src');
  const allowed = (url) => src.some((s) => {
    if (!s.startsWith('https://')) return false;
    const host = new URL(url).hostname, pat = s.slice(8);
    return pat.startsWith('*.') ? host.endsWith(pat.slice(1)) : host === pat;
  });
  const urls = ['https://checkout.razorpay.com/v1/checkout.js', 'https://challenges.cloudflare.com/turnstile/v0/api.js', 'https://www.googletagmanager.com/gtag/js'];
  for (const u of urls) assert.ok(allowed(u), u);
  assert.ok(!allowed('https://sdk.cashfree.com/js/v3/cashfree.js'), 'Cashfree is no longer allowed to run scripts');
  assert.ok(!read('cibil-pay.js').includes('cashfree.com'), 'the site no longer loads Cashfree');
  assert.ok(read('cibil-pay.js').includes('https://checkout.razorpay.com/v1/checkout.js'));
  assert.ok(read('cibil-pay.js').includes('https://challenges.cloudflare.com/turnstile/v0/api.js'));
  assert.ok(read('analytics.js').includes('https://www.googletagmanager.com/gtag/js'));
});

test('animations the site can load use no expressions (Lottie would need eval, which the policy blocks)', () => {
  const code = pages.concat(scripts).map(read).join('\n');
  const files = readdirSync(new URL('animations/', ROOT)).filter((f) => f.endsWith('.json'));
  let checked = 0;
  for (const f of files) {
    const stem = f.slice(0, -5);
    const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp('(?<![\\w-])' + esc + '(?![\\w-])').test(code)) continue; // never referenced by exact name: not loaded
    checked++;
    assert.ok(!/"x":"[^"]*\$bm_rt/.test(read('animations/' + f)), `animations/${f} uses expressions`);
  }
  assert.ok(checked > 5, 'expected to find the animations the site uses');
});

test('structured-data blocks (application/ld+json) are valid JSON and contain no script code', () => {
  let found = 0;
  for (const page of pages) {
    for (const m of read(page).matchAll(/<script(\s[^>]*type=["']application\/ld\+json["'][^>]*)>([\s\S]*?)<\/script>/g)) {
      found++;
      assert.doesNotThrow(() => JSON.parse(m[2]), `${page}: structured data is not valid JSON`);
      assert.ok(!/<\/?script/i.test(m[2]), `${page}: structured data contains a script tag`);
    }
  }
  assert.ok(found >= 1, 'expected the home page to carry structured data');
});
