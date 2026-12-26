/* Refer a friend – SafeCred. The card on the payment success screen and on My Orders: the account's referral code
   with Copy and WhatsApp, and the wallet balance. Everything shown comes from the server (/api/account/referral, own
   account only); nothing here decides a price or a reward. Shown only when the server has referrals switched on. */
(function () {
  'use strict';

  var pending = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  function token() {
    return window.RavenApp && RavenApp.authToken ? RavenApp.authToken().catch(function () { return null; }) : Promise.resolve(null);
  }

  // the account's referral details, or null (logged out, switched off, or not loaded)
  function info(fresh) {
    if (!pending || fresh) {
      pending = token().then(function (t) {
        if (!t) return null;
        return fetch('/api/account/referral', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t },
          body: '{}',
          credentials: 'same-origin',
          cache: 'no-store'
        }).then(function (r) { return r.ok ? r.json() : null; });
      }).then(function (v) { return v && v.enabled ? v : null; }, function () { return null; });
      pending.then(function (v) { if (!v) pending = null; });
    }
    return pending;
  }

  var CODE_RE = /^SC[A-HJ-NP-Z2-9]{6}$/;
  function link(code) { return location.origin + '/cibil-score.html?ref=' + encodeURIComponent(code); }
  function message(code, off) {
    return 'Check your official CIBIL credit report on SafeCred. Use my referral code ' + code + ' to get ₹' + off + ' off your first report: ' + link(code);
  }

  var STYLE = '.rf-card{margin:18px 0 0;padding:16px 18px;border:1px solid #cfe9d8;border-radius:16px;background:linear-gradient(180deg,#f2fbf5,#fff);text-align:left}' +
    '.rf-top{display:flex;gap:12px;align-items:flex-start}' +
    '.rf-ic{flex:none;display:grid;place-items:center;width:40px;height:40px;border-radius:12px;background:#e3f6ea;color:#0f7a3d}' +
    '.rf-card h3{margin:0;font-size:16px;font-weight:700;line-height:1.3;color:#0f2a5c}' +
    '.rf-card p{margin:4px 0 0;font-size:13px;line-height:1.5;color:#475569}' +
    '.rf-code{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px}' +
    '.rf-val{padding:8px 14px;border:1.5px dashed #0f7a3d;border-radius:10px;background:#fff;font:700 17px/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.12em;color:#0f2a5c}' +
    '.rf-btn{display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:0 14px;border:1px solid #d0daf0;border-radius:10px;background:#fff;color:#0f2a5c;font-family:inherit;font-size:14px;font-weight:600;line-height:1;text-decoration:none;cursor:pointer}' +
    '.rf-btn:hover{border-color:#0b2b5e}' +
    '.rf-btn.is-wa{background:#1f9d55;border-color:#1f9d55;color:#fff}.rf-btn.is-wa:hover{background:#178048}' +
    '.rf-btn:focus-visible{outline:3px solid #facc15;outline-offset:2px}' +
    '.rf-foot{margin:10px 0 0!important;font-size:12.5px!important;color:#64748b!important}' +
    '.rf-foot b{color:#0f7a3d}' +
    '#o-refer .rf-card{margin:0 0 18px}';
  function addStyle() {
    if (document.getElementById('rf-style')) return;
    var st = document.createElement('style');
    st.id = 'rf-style';
    st.textContent = STYLE;
    document.head.appendChild(st);
  }

  var GIFT = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/></svg>';
  var WA = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.21c5.46 0 9.91-4.45 9.91-9.91C21.95 6.45 17.5 2 12.04 2zm5.8 14.03c-.24.68-1.4 1.3-1.95 1.38-.5.07-1.13.1-1.82-.12-.42-.13-.96-.31-1.65-.61-2.9-1.25-4.8-4.17-4.94-4.36-.14-.19-1.18-1.57-1.18-3 0-1.42.75-2.12 1.01-2.41.27-.29.58-.36.78-.36h.56c.18 0 .42-.07.66.5.24.58.82 2.01.89 2.16.07.14.12.31.02.5-.1.19-.14.31-.29.48-.14.17-.3.37-.43.5-.14.14-.29.3-.13.58.17.29.74 1.22 1.59 1.97 1.09.97 2.01 1.27 2.3 1.41.29.14.46.12.63-.07.17-.19.72-.84.91-1.13.19-.29.38-.24.65-.14.26.1 1.68.79 1.97.94.29.14.48.21.55.33.07.12.07.7-.17 1.38z"/></svg>';

  function signedIn(el, v) {
    if (!v.eligible || !CODE_RE.test(String(v.code || ''))) {
      el.innerHTML = '<section class="rf-card"><div class="rf-top"><span class="rf-ic">' + GIFT + '</span><div><h3>Refer a friend, earn ₹' + esc(v.reward) + '</h3>' +
        '<p>Your referral code appears here after your first paid CIBIL report on this account.' + (v.balance > 0 ? ' Wallet balance: <b>₹' + esc(v.balance) + '</b>.' : '') + '</p></div></div></section>';
      return;
    }
    var code = v.code;
    var wa = 'https://wa.me/?text=' + encodeURIComponent(message(code, v.discount));
    el.innerHTML = '<section class="rf-card" aria-labelledby="rf-h"><div class="rf-top"><span class="rf-ic">' + GIFT + '</span><div>' +
      '<h3 id="rf-h">Refer a friend, earn ₹' + esc(v.reward) + '</h3>' +
      '<p>Your friend gets ₹' + esc(v.discount) + ' off their first CIBIL report. You get ₹' + esc(v.reward) + ' in your SafeCred wallet when their report is ready.</p></div></div>' +
      '<div class="rf-code"><span class="rf-val" aria-label="Your referral code">' + esc(code) + '</span>' +
      '<button type="button" class="rf-btn" data-rf-copy>Copy code</button>' +
      '<a class="rf-btn is-wa" href="' + esc(wa) + '" target="_blank" rel="noopener">' + WA + 'Share on WhatsApp</a></div>' +
      '<p class="rf-foot">Wallet balance: <b>₹' + esc(v.balance) + '</b> (up to ₹' + esc(v.walletPerOrder) + ' off each report, not withdrawable) &middot; Rewards this month: ' + esc(v.monthRewards) + ' of ' + esc(v.monthlyCap) + '</p></section>';
    var btn = el.querySelector('[data-rf-copy]');
    if (btn) btn.addEventListener('click', function () {
      var done = function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy code'; }, 1800); };
      var text = message(code, v.discount);
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
      else { fallbackCopy(text); done(); }
    });
  }

  function fallbackCopy(text) {
    var t = document.createElement('textarea');
    t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); } catch (e) { /* copying not allowed: the code is on screen */ }
    t.remove();
  }

  function guest(el, off) {
    el.innerHTML = '<section class="rf-card"><div class="rf-top"><span class="rf-ic">' + GIFT + '</span><div><h3>Refer friends, earn ₹' + esc(off) + ' each</h3>' +
      '<p>Create a free SafeCred account to join. Your own referral code appears after your first CIBIL report checked while logged in.</p></div></div>' +
      '<div class="rf-code"><a class="rf-btn" href="signup.html?next=cibil-score.html">Create free account</a></div></section>';
  }

  /* Fill `el` with the card. opts: { loggedIn, discount } (discount from the payment config, for the guest card) */
  function mount(el, opts) {
    if (!el) return;
    opts = opts || {};
    addStyle();
    if (!opts.loggedIn) { if (opts.discount) guest(el, opts.discount); return; }
    info(true).then(function (v) { if (v) signedIn(el, v); });
  }

  window.CMRefer = { info: info, mount: mount, link: link, CODE_RE: CODE_RE };
})();
