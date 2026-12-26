/* SafeCred cookie choice + Google Analytics (GA4).
   - Google Analytics loads ONLY after the visitor allows analytics cookies. Until then no request goes to Google.
   - Essential browser storage (login, terms acceptance, this choice) needs no consent and is not affected.
   - Page addresses are sent without their ?query and #part, and other sites are reduced to their domain, so search
     words, order IDs or tracking tokens never reach Google. No advertising features: Google signals and ad
     personalisation are off, ad storage is denied.
   - The choice can be changed or withdrawn any time from "Cookie settings" in the footer or on the privacy page;
     withdrawing deletes the Google Analytics cookies and stops the script.
   - Waits for the Terms gate (consent.js) to close before showing the banner, and does not change it. */
(function () {
  'use strict';
  var GA_ID = 'G-DEPXP982GQ';
  var KEY = 'cp_cookie_choice_v1';
  var MAX_AGE = 395 * 24 * 60 * 60; // analytics cookies last about 13 months

  if (window.__cpCookies || !/^G-[A-Z0-9]{6,12}$/.test(GA_ID) || /[?&]embed=1/.test(location.search)) return;
  window.__cpCookies = true;

  function read() {
    try { var c = JSON.parse(localStorage.getItem(KEY) || 'null'); return c && typeof c.analytics === 'boolean' ? c : null; } catch (e) { return null; }
  }
  function save(analytics) {
    try { localStorage.setItem(KEY, JSON.stringify({ v: 1, analytics: analytics === true, at: new Date().toISOString() })); } catch (e) {}
  }
  function cleanUrl(u) {
    try { var x = new URL(u, location.href); return x.origin + x.pathname; } catch (e) { return location.origin + location.pathname; }
  }
  function cleanRef(r) {
    if (!r) return '';
    try { var x = new URL(r); return x.origin === location.origin ? x.origin + x.pathname : x.origin + '/'; } catch (e) { return ''; }
  }

  /* ---------- Google Analytics ---------- */
  var loaded = false;
  function load() {
    if (loaded) return;
    loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    var loc = cleanUrl(location.href), ref = cleanRef(document.referrer);
    window.gtag('consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'granted' });
    window.gtag('js', new Date());
    window.gtag('set', { page_location: loc, page_referrer: ref });
    window.gtag('config', GA_ID, {
      page_location: loc, page_referrer: ref,
      allow_google_signals: false, allow_ad_personalization_signals: false,
      cookie_expires: MAX_AGE, cookie_flags: 'SameSite=Lax;Secure'
    });
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(GA_ID);
    document.head.appendChild(s);
  }
  function dropCookies() {
    var names = document.cookie.split(';').map(function (c) { return c.split('=')[0].trim(); })
      .filter(function (n) { return n === '_ga' || n.indexOf('_ga_') === 0 || n === '_gid' || n === '_gat'; });
    var parts = location.hostname.split('.'), domains = ['', location.hostname, '.' + location.hostname];
    for (var i = 1; i < parts.length - 1; i++) domains.push('.' + parts.slice(i).join('.'));
    names.forEach(function (n) {
      domains.forEach(function (d) { document.cookie = n + '=; Max-Age=0; path=/' + (d ? '; domain=' + d : ''); });
    });
  }
  function apply(analytics) {
    save(analytics);
    if (analytics) { load(); return; }
    dropCookies();
    if (loaded) { window.gtag('consent', 'update', { analytics_storage: 'denied' }); location.reload(); }
  }

  /* ---------- banner ---------- */
  var css = '' +
    '.cpk{position:fixed;left:16px;bottom:16px;z-index:900;width:min(440px,calc(100vw - 32px));box-sizing:border-box;padding:18px 18px 16px;border-radius:16px;background:#fff;color:#101828;border:1px solid #e2e8f0;box-shadow:0 24px 48px -16px rgba(11,43,94,.35);font:14px/1.55 Poppins,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
    '.cpk h2{margin:0 0 6px;font-size:16px;font-weight:700;letter-spacing:0;color:#0b2b5e}' +
    '.cpk p{margin:0;color:#475569;font-size:13.5px}' +
    '.cpk a{color:#1d4ed8;text-decoration:underline}' +
    '.cpk-acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}' +
    '.cpk-b{flex:1 1 auto;min-height:42px;padding:0 14px;border-radius:10px;border:1px solid #d3def0;background:#fff;color:#0b2b5e;font:600 13.5px Poppins,system-ui,sans-serif;cursor:pointer}' +
    '.cpk-b:hover{background:#f1f5fb}' +
    '.cpk-b.is-p{border-color:#1d4ed8;background:#1d4ed8;color:#fff}' +
    '.cpk-b.is-p:hover{background:#1e40af}' +
    '.cpk-b:focus-visible,.cpk-x:focus-visible,.cpk-row input:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}' +
    '.cpk-x{position:absolute;top:8px;right:8px;width:32px;height:32px;border:0;border-radius:8px;background:transparent;color:#64748b;font-size:20px;line-height:1;cursor:pointer}' +
    '.cpk-rows{display:grid;gap:8px;margin-top:12px}' +
    '.cpk-row{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:12px;background:#f8fafc;cursor:pointer}' +
    '.cpk-row input{flex:none;width:18px;height:18px;margin:2px 0 0;accent-color:#1d4ed8}' +
    '.cpk-row b{display:block;font-size:13.5px;color:#0b2b5e}' +
    '.cpk-row small{display:block;font-size:12.5px;line-height:1.45;color:#64748b}' +
    '@media(max-width:639px){.cpk{left:10px;right:10px;bottom:10px;width:auto;padding:16px 14px 14px}.cpk-b{flex:1 1 calc(50% - 4px)}.cpk-b.is-p{flex-basis:100%}}' +
    '@media print{.cpk{display:none}}';

  var box = null;
  function close() { if (box) { box.remove(); box = null; } }
  function open(custom, focus) {
    close();
    if (!document.getElementById('cpk-css')) {
      var st = document.createElement('style'); st.id = 'cpk-css'; st.textContent = css; document.head.appendChild(st);
    }
    var cur = read();
    box = document.createElement('div');
    box.className = 'cpk';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'false');
    box.setAttribute('aria-labelledby', 'cpk-t');
    box.innerHTML = (cur ? '<button type="button" class="cpk-x" data-cpk="close" aria-label="Close cookie settings">&times;</button>' : '') +
      '<h2 id="cpk-t">' + (custom ? 'Cookie settings' : 'Cookies on SafeCred') + '</h2>' +
      '<p>We use essential storage to run the site (login and your settings). With your OK we also use Google Analytics cookies to see which pages help visitors. No advertising cookies. <a href="privacy.html#cookies">Learn more</a></p>' +
      (custom
        ? '<div class="cpk-rows">' +
            '<label class="cpk-row"><input type="checkbox" checked disabled><span><b>Essential</b><small>Login, security and your choices. Always on.</small></span></label>' +
            '<label class="cpk-row"><input type="checkbox" id="cpk-an"' + (cur && cur.analytics ? ' checked' : '') + '><span><b>Analytics</b><small>Google Analytics: pages visited, time on site, device and approximate location. Off unless you turn it on.</small></span></label>' +
          '</div>' +
          '<div class="cpk-acts"><button type="button" class="cpk-b is-p" data-cpk="save">Save choices</button><button type="button" class="cpk-b" data-cpk="all">Accept all</button></div>'
        : '<div class="cpk-acts"><button type="button" class="cpk-b is-p" data-cpk="all">Accept all</button><button type="button" class="cpk-b" data-cpk="none">Reject non-essential</button><button type="button" class="cpk-b" data-cpk="custom">Customize</button></div>');
    document.body.appendChild(box);
    box.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-cpk]');
      if (!b) return;
      var act = b.getAttribute('data-cpk');
      if (act === 'custom') { open(true, true); return; }
      if (act === 'close') { close(); return; }
      var an = act === 'all' ? true : act === 'none' ? false : !!(document.getElementById('cpk-an') || {}).checked;
      close();
      apply(an);
    });
    box.addEventListener('keydown', function (e) { if (e.key === 'Escape' && read()) close(); });
    if (focus) { var f = box.querySelector('.cpk-b'); if (f) f.focus(); }
  }

  // "Cookie settings" links: one added to the footer's quick links, plus any [data-cookie-settings] on the page
  function addFooterLink() {
    var nav = document.querySelector('nav[aria-label="Quick links"]');
    if (!nav || nav.querySelector('[data-cookie-settings]')) return;
    var a = document.createElement('a');
    a.href = '#cookie-settings';
    a.setAttribute('data-cookie-settings', '');
    a.textContent = 'Cookie settings';
    nav.appendChild(a);
  }
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-cookie-settings]');
    if (!t) return;
    e.preventDefault();
    open(true, true);
  });

  // show the banner once the Terms gate (if any) has closed
  function whenGateClosed(fn) {
    if (!document.querySelector('.rv-consent')) { fn(); return; }
    var mo = new MutationObserver(function () {
      if (!document.querySelector('.rv-consent')) { mo.disconnect(); fn(); }
    });
    mo.observe(document.body, { childList: true });
  }

  function start() {
    addFooterLink();
    var c = read();
    if (c) { if (c.analytics) load(); return; }
    whenGateClosed(function () { if (!read()) open(false, false); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
