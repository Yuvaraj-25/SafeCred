/* CIBIL checkout via Razorpay's checkout – SafeCred.
   The browser never decides that a payment succeeded; the server confirms it with the payment gateway. */
(function () {
  'use strict';

  var RZP_URL = 'https://checkout.razorpay.com/v1/checkout.js';
  var TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  var STORE_KEY = 'cm_pay_orders';
  var KEEP_MS = 30 * 24 * 60 * 60 * 1000;
  var FINAL = { READY: 1, EXPIRED: 1, REFUND_PENDING: 1, REFUNDED: 1, REVIEW: 1 };
  var scripts = {};
  var cfgPromise = null;
  var inflight = null;

  function fail(code, message, extra) {
    var e = new Error(message);
    e.code = code;
    if (extra) for (var k in extra) e[k] = extra[k];
    return e;
  }

  function api(path, body, token) {
    var headers = body ? { 'content-type': 'application/json' } : {};
    if (token) headers.authorization = 'Bearer ' + token;
    return fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw fail(j.error || 'http_' + r.status, j.message || 'Something went wrong. Please try again.', { status: r.status, fields: j.fields, retryAfter: Number(r.headers.get('retry-after')) || 0 });
        return j;
      });
    }, function () {
      throw fail('network', 'No internet connection. Check your network and try again.');
    });
  }


  /* A clear title and reason for every error a customer can meet in the CIBIL flow: what went wrong and whose side it
     is on (no internet, our server, the payment partner, the security check). Only plain text (shown escaped). */
  var HELP = 'email us at safecred.in@gmail.com';
  function explain(e) {
    var code = (e && e.code) || '', status = (e && e.status) || 0;
    var mins = e && e.retryAfter ? Math.max(1, Math.ceil(e.retryAfter / 60)) : 0;
    switch (code) {
      case 'network': return { title: 'You seem to be offline', text: 'We could not reach SafeCred. Check your internet connection and try again.' };
      case 'sdk': return { title: 'The payment page did not load', text: 'The secure payment page could not load. Check your internet connection, turn off any ad-blocker for this site, then try again.' };
      case 'checkout': return { title: 'The payment page did not open', text: (e.message || 'The payment page could not open.') + ' Please try again.' };
      case 'payments_unavailable': return { title: 'Online payment is paused', text: 'Online payments are switched off on our side right now. Please try again later, or ' + HELP + '.' };
      case 'gateway_error': return { title: 'Payment service not responding', text: 'Our payment partner did not respond. This is not a problem with your details. Please try again in a few minutes.' };
      case 'store_unavailable': return { title: 'Our server is busy', text: 'Our server could not handle your request right now. Please try again in a moment.' };
      case 'security_check_unavailable': return { title: 'Security check not responding', text: 'Cloudflare\u2019s security check is not responding right now. Please try again in a moment.' };
      case 'security_check_load': return { title: 'The security check did not load', text: 'The security check above the Pay button has not loaded. Wait a moment, check your internet connection or turn off any ad-blocker for this site, then reload the page.' };
      case 'security_check': case 'security_check_failed': return { title: 'Security check needed', text: 'Please complete the security check above the Pay button, then tap Pay again.' };
      case 'rate_limited': return { title: 'Too many attempts', text: 'For your safety, only a limited number of requests are allowed in a short time. Please try again' + (mins ? ' in about ' + mins + ' minute' + (mins > 1 ? 's' : '') : ' in a few minutes') + '.' };
      case 'login_required': case 'not_signed_in': return { title: 'Please log in', text: e.message || 'Please log in and try again.' };
      case 'forbidden_origin': return { title: 'Request blocked', text: 'Please open this page from www.safecred.in and try again.' };
      case 'not_found': return { title: 'Order not found', text: e.message || 'We could not find this order.' };
      case 'invalid_input': return { title: 'Please check your details', text: e.message || 'Some details were not accepted. Please check them and try again.' };
    }
    if (status >= 500 || code === 'server_error') return { title: 'Our server had a problem', text: 'Something went wrong on our server. Please try again in a few minutes. If it keeps happening, ' + HELP + '.' };
    if (status === 404 || status === 405) return { title: 'Service not available', text: 'Our order service could not be reached. Please try again later, or ' + HELP + '.' };
    return { title: 'Something went wrong', text: (e && e.message) || 'Please try again in a moment.' };
  }

  function config() {
    if (!cfgPromise) cfgPromise = api('/api/cibil/config').catch(function (e) { cfgPromise = null; throw e; });
    return cfgPromise;
  }

  function loadScript(src) {
    if (!scripts[src]) {
      scripts[src] = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = src;
        s.async = true;
        s.onload = resolve;
        s.onerror = function () { delete scripts[src]; s.remove(); reject(fail('sdk', 'Could not load the secure payment page. Check your connection and try again.')); };
        document.head.appendChild(s);
      });
    }
    return scripts[src];
  }

  function readSaved() {
    var all = {};
    try { all = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { all = {}; }
    var now = Date.now(), changed = false;
    Object.keys(all).forEach(function (id) { if (!all[id] || now - all[id].at > KEEP_MS) { delete all[id]; changed = true; } });
    if (changed) writeSaved(all);
    return all;
  }
  function writeSaved(all) { try { localStorage.setItem(STORE_KEY, JSON.stringify(all)); } catch (e) { /* storage full or blocked */ } }
  // this browser tab: an order placed as a guest may be claimed only by someone who logs in in the same tab
  function tabId() {
    var t = null;
    try { t = sessionStorage.getItem('cm_tab'); if (!t) { t = Math.random().toString(36).slice(2) + Date.now().toString(36); sessionStorage.setItem('cm_tab', t); } } catch (e) { t = null; }
    return t;
  }
  // session: { key, order } (Razorpay's public key id and Razorpay's order id)
  function remember(id, token, session, mode, meta) {
    var all = readSaved();
    all[id] = Object.assign({ token: token, session: session, mode: mode, at: Date.now(), tab: tabId() }, meta || {});
    writeSaved(all);
  }
  /* Orders saved on this device, newest first: [{ id, at, done, owner, client, bureau, amount, gatewayOrderId }] (never the token) */
  function list() {
    var all = readSaved();
    return Object.keys(all).map(function (id) {
      var e = all[id];
      var gw = e.session && typeof e.session === 'object' && typeof e.session.order === 'string' ? e.session.order : null;
      return { id: id, at: e.at, done: !!e.done, owner: e.owner || null, client: e.client || null, bureau: e.bureau || null, amount: e.amount || null, gatewayOrderId: gw };
    }).sort(function (a, b) { return b.at - a.at; });
  }
  function claim(id, owner) { var all = readSaved(), t = tabId(); if (all[id] && !all[id].owner && t && all[id].tab === t) { all[id].owner = owner; writeSaved(all); } }
  function settle(id) { var all = readSaved(); if (all[id]) { all[id].done = true; writeSaved(all); } }
  function tokenFor(id) { var e = readSaved()[id]; return e ? e.token : null; }
  // newest unfinished order placed by `owner` (null = placed while logged out); never someone else's
  function lastOpen(maxAgeMs, owner) {
    var all = readSaved(), best = null, now = Date.now();
    Object.keys(all).forEach(function (id) {
      var e = all[id];
      if (e.done || (maxAgeMs && now - e.at > maxAgeMs)) return;
      if ((e.owner || null) !== (owner || null)) return;
      if (!best || e.at > all[best].at) best = id;
    });
    return best;
  }

  /* Cloudflare Turnstile bot check (only when a site key is configured on the server) */
  function mountGuard(el) {
    if (!el) return;
    config().then(function (c) {
      if (!c.turnstileSiteKey || el.getAttribute('data-wid')) return;
      return loadScript(TURNSTILE_URL).then(function () {
        if (el.getAttribute('data-wid') || !window.turnstile) return;
        el.hidden = false;
        var wid = window.turnstile.render(el, {
          sitekey: c.turnstileSiteKey,
          action: 'cibil_order',
          callback: function (t) { el._cmToken = t; },
          'expired-callback': function () { el._cmToken = null; },
          'error-callback': function () { el._cmToken = null; }
        });
        el.setAttribute('data-wid', wid);
      });
    }).catch(function () { /* surfaced again when the user taps Pay */ });
  }
  function resetGuard(el) {
    if (el && el.getAttribute('data-wid') && window.turnstile) { window.turnstile.reset(el.getAttribute('data-wid')); el._cmToken = null; }
  }

  function status(id) {
    var token = tokenFor(id);
    if (!token) return Promise.reject(fail('not_found', 'We could not find this payment on this device.'));
    return api('/api/cibil/status', { orderId: id, token: token }).then(function (v) {
      if (FINAL[v.state]) settle(id);
      return v;
    });
  }

  // the bureau's PDF of a ready report (report i of "both"), fetched through our server as a file: Promise<Blob>
  function pdf(id, i) {
    var token = tokenFor(id);
    if (!token) return Promise.reject(fail('not_found', 'We could not find this payment on this device.'));
    return fetch('/api/cibil/status', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId: id, token: token, pdf: true, i: i === 1 ? 1 : 0 }),
      credentials: 'same-origin', cache: 'no-store'
    }).then(function (r) {
      var type = r.headers.get('content-type') || '';
      if (r.ok && type.indexOf('application/pdf') === 0) return r.blob();
      return r.json().catch(function () { return {}; }).then(function (j) { throw fail(j.error || 'http_' + r.status, j.message || 'The PDF could not be downloaded.', { status: r.status }); });
    }, function () {
      throw fail('network', 'No internet connection. Check your network and try again.');
    });
  }

  function poll(id, opts) {
    opts = opts || {};
    var started = Date.now(), maxMs = opts.maxMs || 120000;
    return new Promise(function (resolve, reject) {
      function tick(delay) {
        setTimeout(function () {
          status(id).then(function (v) {
            if (opts.onUpdate) opts.onUpdate(v);
            var unpaid = v.state === 'AWAITING_PAYMENT';
            var waited = Date.now() - started;
            if (FINAL[v.state] || (unpaid && opts.stopIfUnpaid) || waited > maxMs || (opts.until && opts.until(v))) return resolve(v);
            // a UPI payment still being confirmed by the bank is waited for (pendingWaitMs) instead of being
            // reported at once as "not paid"; without pendingWaitMs it is reported at once, as before
            if (unpaid && v.attempt === 'PENDING' && opts.pendingWaitMs) {
              if (waited > opts.pendingWaitMs) return resolve(v);
            } else if (unpaid && (v.attempt || waited > (opts.unpaidWaitMs || 20000))) return resolve(v);
            tick(v.state === 'PROCESSING' ? 2000 : (opts.every || 3000));
          }, function (e) {
            var retryable = e.code === 'network' || e.status === 429 || (e.status >= 500);
            if (retryable && Date.now() - started < maxMs) return tick(5000);
            reject(e);
          });
        }, delay);
      }
      tick(opts.firstDelay || 0);
    });
  }

  /* Razorpay opens over this page. Whatever happens there (paid, failed, closed), the customer comes back to
     cibil-score.html?order_id=… and the server reads the real result from Razorpay. */
  function openRazorpay(id, session, prefill) {
    return loadScript(RZP_URL).then(function () {
      if (typeof window.Razorpay !== 'function') throw fail('sdk', 'Could not load the secure payment page. Please try again.');
      var back = function () { location.href = 'cibil-score.html?order_id=' + encodeURIComponent(id); };
      var rz = new window.Razorpay({
        key: session.key,
        order_id: session.order,
        name: 'SafeCred',
        description: 'CIBIL credit report',
        prefill: prefill || {},
        theme: { color: '#0b2b5e' },
        handler: back,
        modal: { ondismiss: back, confirm_close: true }
      });
      if (window.CMScreen && window.CMScreen.hide) window.CMScreen.hide();
      rz.open();
      return { redirecting: true };
    });
  }

  // an older order saved on this device from before the switch to Razorpay cannot be paid again: start a new one
  function openCheckout(session, mode, id, prefill) {
    if (session && typeof session === 'object' && session.order) return openRazorpay(id, session, prefill);
    return Promise.reject(fail('not_found', 'This payment can no longer be retried. Please start again.'));
  }

  /* details: { bureau, name, phone, pan, consent }; ui: { guardEl, beforeRedirect(order) }
     Creates the order on the server, then opens Razorpay's payment page.
     The customer comes back to cibil-score.html?order_id=… when they finish. */
  function pay(details, ui) {
    ui = ui || {};
    return config().then(function (c) {
      if (!c.enabled) throw fail('payments_unavailable', 'Online payment is not available right now. Please try again later or email us at safecred.in@gmail.com.');
      var token = null;
      if (c.turnstileSiteKey) {
        token = ui.guardEl && ui.guardEl._cmToken;
        // the check never appeared (blocked, offline or still loading): say so, instead of asking to complete a check that is not there
        if (!token && (!window.turnstile || !ui.guardEl || !ui.guardEl.getAttribute('data-wid'))) throw fail('security_check_load', 'The security check has not loaded.');
        if (!token) throw fail('security_check', 'Please complete the security check, then tap Pay.');
      }
      var body = { bureau: details.bureau, phone: details.phone, pan: details.pan, consent: details.consent === true, consentFor: details.consentFor === 'client' ? 'client' : 'self', followupConsent: details.followup === true, turnstileToken: token };
      // the first name and the last name go separately: the bureau is given exactly these two
      if (typeof details.firstName === 'string' || typeof details.lastName === 'string') { body.firstName = details.firstName || ''; body.lastName = details.lastName || ''; }
      else body.name = details.name;
      if (details.gender) body.gender = details.gender;
      // refer a friend: sent only when used, so an order without them is exactly as before (the server sets the price)
      if (details.referralCode) body.referralCode = details.referralCode;
      if (details.useWallet === true) body.useWallet = true;
      // logged in: send the login token so the request is linked to the account (guests still work)
      var who = window.RavenApp && RavenApp.authToken ? RavenApp.authToken() : Promise.resolve(null);
      return who.then(function (auth) { return api('/api/cibil/order', body, auth); }).then(function (o) {
        resetGuard(ui.guardEl);
        var session = { key: o.keyId, order: o.gatewayOrderId };
        remember(o.orderId, o.accessToken, session, o.mode, { owner: details.owner || null, client: details.client || null, bureau: details.bureau, amount: o.amount });
        inflight = o.orderId;
        if (ui.beforeRedirect) ui.beforeRedirect(o);
        return openCheckout(session, o.mode, o.orderId, { name: details.name, contact: details.phone });
      }, function (e) {
        resetGuard(ui.guardEl);
        throw e;
      });
    });
  }

  /* Reopen the payment page for an order that was not paid yet (same order, no double charge). */
  function retry(id) {
    var e = readSaved()[id];
    if (!e || !e.session) return Promise.reject(fail('not_found', 'This payment can no longer be retried. Please start again.'));
    inflight = id;
    return openCheckout(e.session, e.mode, id);
  }

  function resume(id, opts) {
    inflight = id;
    return poll(id, opts);
  }

  function clear() { inflight = null; }
  function forget(id) { settle(id); if (inflight === id) inflight = null; }

  window.CMPay = { explain: explain, pay: pay, retry: retry, resume: resume, status: status, poll: poll, config: config, mountGuard: mountGuard, lastOpen: lastOpen, clear: clear, forget: forget, list: list, claim: claim, pdf: pdf, hasToken: function (id) { return !!tokenFor(id); } };
})();
