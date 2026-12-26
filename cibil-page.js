/* CIBIL Score Dedicated Page Script – FinMatrix */
(function () {
  'use strict';

  var step1 = document.getElementById('rx-cp-step-1');
  var step2 = document.getElementById('rx-cp-step-2');

  var ind1 = document.getElementById('rx-cp-ind-1');
  var ind2 = document.getElementById('rx-cp-ind-2');
  var ind3 = document.getElementById('rx-cp-ind-3');
  var ind4 = document.getElementById('rx-cp-ind-4');
  var line1 = document.getElementById('rx-cp-line-1');
  var line2 = document.getElementById('rx-cp-line-2');
  var line3 = document.getElementById('rx-cp-line-3');
  var stepsBar = document.getElementById('rx-cp-steps');

  var bureauCards = document.querySelectorAll('.rx-cp-bureau-card');
  var bureauInput = document.getElementById('rx-cp-bureau-input');
  var selectedBureauName = document.getElementById('rx-cp-selected-name');
  var formHeading = document.getElementById('rx-cp-form-heading');

  var backBtn = document.getElementById('rx-cp-back-btn');
  var changeLink = document.getElementById('rx-cp-change-link');

  var form = document.getElementById('rx-cp-form');
  var submitBtn = document.getElementById('rx-cp-submit');
  var submitText = document.getElementById('rx-cp-submit-text');
  var guardEl = step2 ? step2.querySelector('[data-cm-guard]') : null;
  var testBadge = step2 ? step2.querySelector('[data-cm-test]') : null;

  var firstInp = document.getElementById('rx-cp-first');
  var lastInp = document.getElementById('rx-cp-last');
  var panInp = document.getElementById('rx-cp-pan');
  var phoneInp = document.getElementById('rx-cp-phone');
  var consentInp = document.getElementById('rx-cp-consent');
  // refer a friend (shown only when the server turns it on; the server decides the real price)
  var refField = document.getElementById('field-cp-ref');
  var refInp = document.getElementById('rx-cp-ref');
  var refHint = document.getElementById('rx-ref-hint');
  var walletLbl = document.getElementById('rx-ref-wallet');
  var walletInp = document.getElementById('rx-cp-wallet');

  if (!step1 || !form) return;

  var BUREAU_MAP = {
    crif: 'CRIF CIBIL',
    transunion: 'TransUnion CIBIL',
    both: 'Both Reports (CRIF + TransUnion)'
  };

  // shown struck through beside the price (display only: nothing here changes what the customer is charged)
  var LIST_PRICES = { crif: 199, transunion: 249, both: 348 };
  var BUREAU_PRICES = {
    crif: 149,
    transunion: 199,
    both: 299
  };

  var DRAFT_KEY = 'cm_cibil_draft';
  // one name box (first name or last name), as the server checks it (api/_lib/validate.ts NAME_PART_RE)
  var NAME_PART_RE = /^[A-Za-z](?:[A-Za-z .'-]{0,37}[A-Za-z.])?$/;
  var RESUME_WINDOW_MS = 35 * 60 * 1000;
  var currentBureau = 'both';
  var currentPrice = 299;
  var retryPrice = 0; // what an unpaid order reopened from its link still costs (after any discount)
  var REF_KEY = 'cm_ref';
  var REF_RE = /^SC[A-HJ-NP-Z2-9]{6}$/;
  var refCfg = null; // { discount, walletPerOrder } once the server says referrals are on
  // a friend's link (cibil-score.html?ref=CODE): keep the code for this visit and tidy the address bar
  (function () {
    try {
      var u = new URL(location.href), c = (u.searchParams.get('ref') || '').replace(/[\s-]+/g, '').toUpperCase();
      if (!u.searchParams.has('ref')) return;
      if (REF_RE.test(c)) sessionStorage.setItem(REF_KEY, c);
      u.searchParams.delete('ref');
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    } catch (e) { /* old browser or storage blocked: the code can still be typed */ }
  })();
  function refValue() { return refInp ? refInp.value.replace(/[\s-]+/g, '').toUpperCase() : ''; }
  function walletOn() { return !!(refCfg && walletInp && walletLbl && !walletLbl.hidden && walletInp.checked); }
  // the discount the server is expected to give (display only; the server checks the code and charges the real price)
  function discountNow() {
    if (!refCfg) return { amount: 0, kind: null };
    if (walletOn()) return { amount: refCfg.walletPerOrder, kind: 'wallet' };
    if (REF_RE.test(refValue())) return { amount: refCfg.discount, kind: 'referral' };
    return { amount: 0, kind: null };
  }
  function payable() { return Math.max(1, currentPrice - discountNow().amount); }
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var Screen = window.CMScreen;
  var Pay = window.CMPay;
  var Acct = window.RavenApp;
  var me = Acct && Acct.current();
  if (me && !me.onboarded) me = null;
  // an agent can open this page from a client's file (?client=…) to check that client's score
  var forClient = me && me.role === 'agent' ? Acct.getClient(Acct.param('client')) : null;
  // the "good to know" note and the note above Pay tell guests that nothing is saved to an account; a logged-in buyer
  // is told the order is kept in My Orders instead
  (function () {
    var acct = document.querySelector('[data-cp-note-acct]'), guest = document.querySelector('[data-cp-note-guest]'), payNote = document.getElementById('rx-cp-guestnote');
    if (acct) acct.hidden = !me;
    if (guest) guest.hidden = !!me;
    if (payNote) payNote.hidden = !!me;
  })();

  function updateSubmit() {
    if (submitText) submitText.textContent = 'Pay ₹' + payable() + ' securely';
    var d = discountNow();
    var discRow = document.querySelector('[data-cp-sum-disc]'), totRow = document.querySelector('[data-cp-sum-total]');
    if (discRow) {
      discRow.hidden = !d.amount;
      var lbl = discRow.querySelector('[data-cp-sum-disc-label]'), amt = discRow.querySelector('[data-cp-sum-disc-amt]');
      if (lbl) lbl.textContent = d.kind === 'wallet' ? 'From your wallet' : 'Referral discount';
      if (amt) amt.textContent = '−₹' + d.amount;
    }
    if (totRow) {
      totRow.hidden = !d.amount;
      var ta = totRow.querySelector('[data-cp-sum-total-amt]');
      if (ta) ta.textContent = '₹' + payable();
    }
    if (refHint && refCfg) {
      var typed = refValue();
      refHint.classList.toggle('is-on', d.kind === 'referral');
      refHint.textContent = d.kind === 'referral' ? (me ? 'Code ' + typed + ': ₹' + d.amount + ' off your first report. We check it when you pay.' : 'Log in to use code ' + typed + ' and get ₹' + d.amount + ' off your first report.')
        : walletOn() ? 'You are using your wallet for this report, so a referral code cannot be added.'
          : 'Got a code from a friend? ' + (me ? 'Get' : 'Log in to get') + ' ₹' + refCfg.discount + ' off your first CIBIL report.';
    }
  }

  // turn on the code box (and the wallet for a logged-in buyer with enough balance) when the server allows it
  function enableReferrals(cfg) {
    if (!cfg || !refField || !refInp) return;
    refCfg = { discount: Number(cfg.discount) || 0, walletPerOrder: Number(cfg.walletPerOrder) || 0 };
    refField.hidden = false;
    if (!refInp.value) { try { refInp.value = sessionStorage.getItem(REF_KEY) || ''; } catch (e) { /* ignore */ } }
    refInp.addEventListener('input', function () {
      var e = document.getElementById('rx-cp-err-ref');
      if (e) e.textContent = '';
      refField.classList.remove('has-error');
      if (walletInp) walletInp.disabled = !!refValue();
      try { if (REF_RE.test(refValue())) sessionStorage.setItem(REF_KEY, refValue()); else if (!refValue()) sessionStorage.removeItem(REF_KEY); } catch (x) { /* ignore */ }
      updateSubmit();
    });
    if (walletInp) walletInp.addEventListener('change', function () {
      refInp.disabled = walletInp.checked;
      updateSubmit();
    });
    if (me && window.CMRefer) CMRefer.info().then(function (v) {
      if (!v || !walletLbl || !(v.balance >= refCfg.walletPerOrder) || !(refCfg.walletPerOrder > 0)) return;
      var bal = document.getElementById('rx-ref-bal');
      if (bal) bal.textContent = '₹' + v.balance;
      walletLbl.hidden = false;
      if (walletInp) walletInp.disabled = !!refValue();
      updateSubmit();
    });
    updateSubmit();
  }

  function setBureau(bureau) {
    currentBureau = BUREAU_PRICES[bureau] ? bureau : 'both';
    currentPrice = BUREAU_PRICES[currentBureau];
    if (bureauInput) bureauInput.value = currentBureau;
    var label = BUREAU_MAP[currentBureau];
    if (selectedBureauName) selectedBureauName.textContent = label;  // the price is shown once, on the Pay button
    if (formHeading) formHeading.textContent = 'Your details for ' + label;
    // desktop "Your order" panel beside the form
    var sumName = document.querySelector('[data-cp-sum-name]'), sumPrice = document.querySelector('[data-cp-sum-price]');
    if (sumName) sumName.textContent = label;
    if (sumPrice) sumPrice.textContent = '₹' + currentPrice;
    // display-only "was" price: what is charged is always currentPrice above
    var was = LIST_PRICES[currentBureau], off = Math.round((1 - currentPrice / was) * 100);
    var sumWas = document.querySelector('[data-cp-sum-was]'), sumOff = document.querySelector('[data-cp-sum-off]'), sumSave = document.querySelector('[data-cp-sum-save]');
    if (sumWas) sumWas.textContent = '₹' + was;
    if (sumOff) sumOff.textContent = off + '% off';
    if (sumSave) sumSave.textContent = 'You save ₹' + (was - currentPrice);
    var gf = document.getElementById('field-cp-gender');
    if (gf) gf.hidden = !(currentBureau === 'transunion' || currentBureau === 'both');
    updateSubmit();
  }

  /* ---------- who the report is for: the buyer, or a DSA/connector's customer ---------- */
  var SELF_TEXT = 'I hereby authorize SafeCred to retrieve my credit information report from CRIF High Mark and/or TransUnion CIBIL. I understand that this soft check will not affect my credit score.';
  var CLIENT_TEXT = 'I confirm that my customer has given me consent to retrieve their credit information report from CRIF High Mark and/or TransUnion CIBIL, and that I will use it only for their loan or credit application.';
  function forValue() {
    var c = form && form.querySelector('input[name="consentFor"]:checked');
    return c && c.value === 'client' ? 'client' : 'self';
  }
  function syncFor() {
    var t = document.getElementById('rx-cp-consent-text');
    if (t) t.textContent = forValue() === 'client' ? CLIENT_TEXT : SELF_TEXT;
    var e = document.getElementById('rx-cp-err-for');
    if (e) e.textContent = '';
  }
  if (form) {
    // agents ordering from a client file start on "My customer"
    if (forClient || (me && me.role === 'agent')) { var cr = form.querySelector('input[name="consentFor"][value="client"]'); if (cr) cr.checked = true; }
    [].forEach.call(form.querySelectorAll('input[name="consentFor"]'), function (r) { r.addEventListener('change', syncFor); });
    syncFor();
  }

  function genderValue() {
    var r = form.querySelector('input[name="gender"]:checked');
    return r ? r.value : '';
  }

  /* Keep the step bar in view without jumping the page when it is already visible */
  // desktop shows the steps beside the card, so the card is what must be in view there
  function bringIntoView() {
    var wideLayout = window.matchMedia && window.matchMedia('(min-width:1024px)').matches;
    var anchor = wideLayout ? document.querySelector('.rx-cp-card') : stepsBar;
    if (!anchor) return;
    var header = document.querySelector('.rx-header');
    var offset = (header && getComputedStyle(header).position === 'sticky' ? header.offsetHeight : 0) + 12;
    var top = anchor.getBoundingClientRect().top;
    if (wideLayout) {
      // the whole card should be on screen: scroll down just enough (the site header may leave the view on short screens)
      var bottom = anchor.getBoundingClientRect().bottom, need = bottom - window.innerHeight + 16;
      if (need > 0 || top < offset) {
        var by = top < offset ? top - offset : Math.min(need, top - offset);
        if (by) window.scrollTo({ top: Math.max(0, window.pageYOffset + by), behavior: reduce ? 'auto' : 'smooth' });
      }
      return;
    }
    if (top < offset || top > window.innerHeight * 0.45) {
      window.scrollTo({ top: Math.max(0, window.pageYOffset + top - offset), behavior: reduce ? 'auto' : 'smooth' });
    }
  }

  /* Step switcher. The fade-in plays only when the customer moves between steps, not on the page's first draw
     (the form is already on screen then, and restarting its fade made the whole form blink out and back in). */
  var initializing = true;
  function goToStep(num, skipHash) {
    var wrapEl = document.querySelector('.rx-cp-wrap');
    if (wrapEl) wrapEl.classList.toggle('is-step-2', num === 2);
    var show = num === 2 ? step2 : step1;
    var hide = num === 2 ? step1 : step2;
    if (hide) hide.style.display = 'none';
    if (show) {
      show.style.display = '';
      if (!initializing) {
        show.classList.remove('is-enter');
        void show.offsetWidth;
        show.classList.add('is-enter');
      }
    }

    [ind1, ind2, ind3, ind4].forEach(function (el) { if (el) el.className = 'rx-cp-step-item'; });
    [line1, line2, line3].forEach(function (el) { if (el) el.className = 'rx-cp-step-line'; });
    if (num === 2) {
      if (ind1) ind1.classList.add('is-done');
      if (line1) line1.classList.add('is-done');
      if (ind2) ind2.classList.add('is-active');
      if (!skipHash) history.pushState(null, '', '#step2');
      // put the cursor in the first-name box once the form is on screen, unless the customer has already clicked into a field
      if (firstInp && !firstInp.value) setTimeout(function () { if (!firstInp.value && !(form && form.contains(document.activeElement))) firstInp.focus({ preventScroll: true }); }, 380);
    } else {
      if (ind1) ind1.classList.add('is-active');
      if (!skipHash) history.replaceState(null, '', location.pathname);
    }
    // not on the page's first draw: the "good to know" note above the steps must stay in view when the page opens
    if (!initializing) bringIntoView();
  }

  window.addEventListener('popstate', function () {
    if (Screen && Screen.isOpen()) return;
    goToStep(location.hash === '#step2' ? 2 : 1, true);
  });

  if (panInp) {
    panInp.addEventListener('input', function () {
      this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    });
  }
  if (phoneInp) {
    phoneInp.addEventListener('input', function () {
      this.value = this.value.replace(/[^0-9]/g, '');
    });
  }

  /* Select bureau */
  bureauCards.forEach(function (card) {
    card.addEventListener('click', function () {
      setBureau(card.getAttribute('data-bureau') || 'both');
      clearErrors();
      card.classList.add('is-picked');
      setTimeout(function () { card.classList.remove('is-picked'); goToStep(2); }, reduce ? 0 : 140);
    });
  });

  if (backBtn) backBtn.addEventListener('click', function () { goToStep(1); });
  if (changeLink) changeLink.addEventListener('click', function () { goToStep(1); });
  var sumChange = document.querySelector('[data-cp-change]');
  if (sumChange) sumChange.addEventListener('click', function () { goToStep(1); });
  // the empty 300-900 dial beside the title: the result screen fills the same dial with the real score
  var heroDial = document.querySelector('[data-cp-dial]');
  if (heroDial && window.CMReport && CMReport.dial) heroDial.innerHTML = CMReport.dial(null, null, { question: true });

  function clearErrors() {
    document.querySelectorAll('.rx-cp-err').forEach(function (el) { el.textContent = ''; });
    document.querySelectorAll('.rx-cp-field').forEach(function (el) { el.classList.remove('has-error'); });
  }

  function setError(fieldId, errId, msg) {
    var field = document.getElementById(fieldId);
    var err = document.getElementById(errId);
    if (field) field.classList.add('has-error');
    if (err) err.textContent = msg;
  }

  function saveDraft(d) {
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ bureau: d.bureau, firstName: d.firstName, lastName: d.lastName, phone: d.phone, gender: d.gender || '' })); } catch (e) { /* storage blocked */ }
    try { if (d.referralCode) sessionStorage.setItem(REF_KEY, d.referralCode); } catch (e) { /* storage blocked */ }
  }
  function restoreDraft() {
    var d = null;
    try { d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null'); } catch (e) { d = null; }
    if (!d) return false;
    setBureau(d.bureau);
    // a draft saved before the form had two name boxes has one full name: its first and last word
    var nm = typeof d.firstName === 'string' || typeof d.lastName === 'string' ? { first: d.firstName || '', last: d.lastName || '' } : splitFullName(d.name);
    if (firstInp && nm.first) firstInp.value = nm.first;
    if (lastInp && nm.last) lastInp.value = nm.last;
    if (phoneInp && d.phone) phoneInp.value = d.phone;
    if (d.gender) { var gr = form.querySelector('input[name="gender"][value="' + d.gender + '"]'); if (gr) gr.checked = true; }
    return true;
  }

  // one full name (an older draft, or a customer file from the dashboard) -> its first word and its last word, for the
  // two name boxes; a middle name is left out, as the form asks. The customer sees both boxes and can correct them.
  function splitFullName(full) {
    var p = String(full || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    return { first: p[0] || '', last: p.length > 1 ? p[p.length - 1] : '' };
  }

  function setBusy(busy) {
    if (!submitBtn) return;
    submitBtn.disabled = busy;
    if (busy && submitText) submitText.textContent = 'Opening secure payment…';
    if (!busy) updateSubmit();
  }

  /* ---------- Full-screen pages ---------- */
  var esc = Screen ? Screen.esc : function (s) { return String(s); };

  function startOver(toForm) {
    if (Pay) Pay.clear();
    Screen.hide();
    setBusy(false);
    if (toForm && restoreDraft()) goToStep(2); else goToStep(1);
  }

  function showLoading(title, text) {
    Screen.show({ kind: 'loading', title: title, text: text, dots: true, noFocus: true });
  }

  // payment could not start: say exactly why (offline, our server, the payment partner, security check), never a bare "failed"
  function showError(err, retry) {
    var why = Pay && Pay.explain ? Pay.explain(err) : { title: 'We couldn\u2019t open the payment', text: (err && err.message) || 'Something went wrong. Please try again.' };
    var login = err && err.code === 'login_required';
    var reload = err && err.code === 'security_check_load';
    Screen.show({
      kind: 'error',
      title: why.title,
      text: why.text,
      actions: [
        login ? { label: 'Log in', primary: true, href: 'signup.html?mode=login&next=cibil-score.html' }
          : reload ? { label: 'Reload page', primary: true, onClick: function () { location.reload(); } }
            : { label: 'Try again', primary: true, onClick: retry },
        { label: 'Edit my details', onClick: function () { Screen.hide(); setBusy(false); goToStep(2); } }
      ],
      note: 'You have not been charged.'
    });
  }

  // ₹104.30 rather than ₹104.3 for a discounted amount; whole rupees stay as they are
  function money(n) { n = Number(n); return n % 1 ? n.toFixed(2) : String(n); }

  function rows(list) {
    return '<div class="cms-rows">' + list.map(function (r) {
      return '<div class="cms-row"><span>' + esc(r[0]) + '</span><b' + (r[2] ? ' class="' + r[2] + '"' : '') + '>' + esc(r[1]) + '</b></div>';
    }).join('') + '</div>';
  }

  var REPORT_ACTIONS = '<div class="cmr-actions"><div class="cmr-act-row"><button type="button" class="cmr-btn is-primary" data-cmr="view" aria-expanded="false"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg><span data-cmr-label>View report</span></button><button type="button" class="cmr-btn" data-cmr="download"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 11l5 5 5-5M5 21h14"/></svg><span>Download PDF</span></button></div>' +
    '<div class="cmr-share"><span>Share</span><a class="cmr-link is-wa" data-cmr="wa" href="#" target="_blank" rel="noopener"><svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>WhatsApp</a><a class="cmr-link is-mail" data-cmr="mail" href="#"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>Email</a></div><div class="cmr-panel" data-cmr="panel" hidden></div></div>';

  function showSuccess(v) {
    var paidAt = new Date(v.payment.paidAt);
    var when = window.CMReport ? CMReport.fmtDateTime(paidAt) : paidAt.toLocaleString('en-IN');
    try { sessionStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
    // the order is saved to an account only when it was placed while logged in (the PDF note says which)
    var entry = Pay ? Pay.list().filter(function (x) { return x.id === v.orderId; })[0] : null;
    var report = window.CMReport ? CMReport.build({
      pdfId: v.orderId, bureau: v.bureau, name: v.customer.name, pan: v.customer.pan, phone: v.customer.phone, orderId: v.gatewayOrderId || v.orderId,
      refId: v.payment.id, amount: v.paid || v.amount, method: v.payment.method, paidAt: paidAt, served: v.report,
      loadedAt: Date.now(), loggedIn: !!(entry && entry.owner)
    }) : null;
    var wideView = !!(window.matchMedia && window.matchMedia('(min-width:1000px)').matches);
    Screen.show({
      kind: 'success',
      title: 'Payment successful',
      text: 'Thank you, ' + v.customer.name + (report && report.pending ? '. Our team will send your credit report to you.' : '. Your credit report is ready.'),
      wide: true,
      // on a wide screen the report beside it drops its own name/PAN strip, so they are listed here instead
      aside: rows((wideView ? [['Name', v.customer.name], ['PAN', v.customer.pan]] : []).concat([
        ['Payment status', '✓ Paid', 'is-ok'],
        ['Payment ID', v.payment.id],
        ['Order ID', v.gatewayOrderId || v.orderId]
      ].concat([
        ['Paid on', when],
        ['Report', v.bureauLabel],
        ['Amount paid', '₹' + money(v.paid || v.amount) + ' via ' + v.payment.method],
        ['Mobile', '+91 ' + v.customer.phone.slice(0, 2) + '•••• ••' + v.customer.phone.slice(8)]
      ]))),
      html: REPORT_ACTIONS + '<div data-rf-slot></div>',
      actions: [
        { label: 'Check another score', onClick: function () { form.reset(); clearErrors(); startOver(false); } },
        me ? { label: 'See all my orders', href: 'orders.html' } : { label: 'Back to home', href: 'index.html' }
      ],
      noFocus: true,
      onRender: function (card) {
        if (!report) return;
        CMReport.mount(card, report, { open: wideView });
        if (window.FinderScore) FinderScore.afterReport(card, report, v.report); // loan forms pick up the paid TransUnion score
        // refer a friend: the buyer's own code (logged in) or an invitation to create an account
        var slot = card.querySelector('[data-rf-slot]');
        if (slot && window.CMRefer && Pay) Pay.config().then(function (c) { if (c && c.referrals) CMRefer.mount(slot, { loggedIn: !!me, discount: c.referrals.discount }); }, function () {});
      }
    });
  }

  function retryPayment(id) {
    showLoading('Opening secure payment', 'Opening the secure payment page to finish paying ₹' + (retryPrice || currentPrice) + '.');
    Pay.retry(id).catch(function (e) {
      Screen.show({
        kind: 'warning', title: 'Let’s start a fresh payment', text: e.message,
        actions: [{ label: 'Start again', primary: true, onClick: function () { Pay.forget(id); startOver(true); } }]
      });
    });
  }

  function contactAction() { return { label: 'Contact us', href: 'contact.html' }; }

  function onView(v) {
    var id = v.orderId;
    // the ids a customer may need to quote: Razorpay's order number (searchable in the Razorpay dashboard; for older
    // orders placed before Razorpay, our own id) and the payment id
    var ref = 'Order ID ' + (v.gatewayOrderId || id) + (v.payment && v.payment.id ? ' · Payment ID ' + v.payment.id : '');
    currentPrice = v.amount;
    retryPrice = v.payable || v.amount;
    switch (v.state) {
      case 'READY':
        return showSuccess(v);
      case 'PENDING':
      case 'PROCESSING':
        return Screen.show({
          kind: 'pending',
          title: v.state === 'PROCESSING' ? 'Preparing your report' : 'Confirming your payment',
          text: v.state === 'PROCESSING'
            ? 'Payment received (ID ' + (v.payment ? v.payment.id : '') + '). Your report is being prepared – this can take a minute.' +
              (v.fail ? (v.fail.code === 'auth' || v.fail.code === 'not_configured'
                ? ' We are having trouble connecting to the credit bureau (a problem on our side, not with your details). We are trying again automatically; if it does not work, you get a full refund.'
                : ' The credit bureau is not responding right now, so we are trying again automatically. If it still does not work, you get a full refund.') : '')
            : 'Your bank is still confirming the payment. Please don’t pay again – this page updates when it’s done.',
          actions: [{ label: 'Check again', primary: true, onClick: function () { checkOrder(id, 30000); } }, { label: 'Back to home', href: 'index.html' }],
          note: ref
        });
      case 'AWAITING_PAYMENT':
        // the UPI app (PhonePe, Google Pay...) has the payment but the bank has not confirmed it yet: never ask to pay again
        if (v.attempt === 'PENDING') return showWaiting(id, ref);
        if (v.attempt === 'FAILED') {
          return Screen.show({
            kind: 'error', title: 'Payment failed',
            text: 'Your payment didn’t go through. If money was debited, your bank returns it automatically within 5–7 working days.',
            actions: [{ label: 'Try again', primary: true, onClick: function () { retryPayment(id); } }, { label: 'Change details', onClick: function () { Pay.forget(id); startOver(true); } }],
            note: ref
          });
        }
        return Screen.show({
          kind: 'warning', title: 'Payment not completed',
          text: 'You left the payment page before paying. You have not been charged.',
          actions: [{ label: 'Complete payment', primary: true, onClick: function () { retryPayment(id); } }, { label: 'Change details', onClick: function () { Pay.forget(id); startOver(true); } }],
          note: ref
        });
      case 'EXPIRED':
        return Screen.show({
          kind: 'warning', title: 'Payment session expired',
          text: 'This payment link has timed out. You have not been charged. Start again to get your report.',
          actions: [{ label: 'Start again', primary: true, onClick: function () { Pay.forget(id); startOver(true); } }, { label: 'Back to home', href: 'index.html' }]
        });
      case 'REFUND_PENDING':
      case 'REFUNDED':
        // the reason comes first, then the refund
        var why = window.CMReport ? CMReport.failInfo(v.fail, v.bureau) : null;
        var refundAmt = (v.refund && v.refund.amount) || v.paid || v.amount;
        var refundLine = v.state === 'REFUNDED'
          ? 'Refund completed: ₹' + money(refundAmt) + ' has been refunded to your account.'
          : 'Full refund started: ₹' + money(refundAmt) + ' reaches your account in 5–7 working days.';
        return Screen.show({
          kind: 'refund',
          title: why ? why.title : (v.state === 'REFUNDED' ? 'Refund completed' : 'Refund on its way'),
          text: why ? why.text : refundLine,
          html: why ? CMReport.failHtml(why, refundLine) : '',
          actions: [{ label: 'Try again', primary: true, onClick: function () { Pay.forget(id); startOver(true); } }, contactAction()],
          note: ref
        });
      default:
        return Screen.show({
          kind: 'warning', title: 'We’re verifying your payment',
          text: 'Your payment was received, but it needs a quick manual check by our team before the report can be made. Your money is safe: you will get your report or a full refund. Please email us at safecred.in@gmail.com with your Order ID.',
          actions: [{ label: 'Email safecred.in@gmail.com', primary: true, href: 'mailto:safecred.in@gmail.com' }, contactAction(), { label: 'Back to home', href: 'index.html' }],
          note: ref
        });
    }
  }

  // the order id a customer sees: Razorpay's order number when this browser has it, otherwise ours
  function shownId(id) {
    var e = Pay ? Pay.list().filter(function (x) { return x.id === id; })[0] : null;
    return (e && e.gatewayOrderId) || id;
  }

  /* A payment started in a UPI app that the bank has not confirmed yet. The customer may still be in PhonePe or
     Google Pay, or may have paid a moment ago: this screen says not to pay again and keeps checking by itself for a
     few minutes. If the payment never finishes, Razorpay marks it failed, and only then is "Try again" offered. */
  var viewSeq = 0;
  function showWaiting(id, ref) {
    var seq = ++viewSeq;
    Screen.show({
      kind: 'pending',
      title: 'Waiting for your payment to be confirmed',
      text: 'If you paid in PhonePe, Google Pay or another UPI app, please don’t pay again. Your bank is confirming the payment and this page updates by itself. If you did not finish paying, the payment cancels itself in a few minutes and you have not been charged.',
      actions: [{ label: 'Check again', primary: true, onClick: function () { checkOrder(id, 30000); } }, { label: 'Back to home', href: 'index.html' }],
      note: ref
    });
    Pay.poll(id, {
      firstDelay: 5000, every: 5000, maxMs: 10 * 60 * 1000, pendingWaitMs: 10 * 60 * 1000, unpaidWaitMs: 6000,
      // stop as soon as the customer moves on, or the money has arrived
      until: function (v) { return seq !== viewSeq || v.state !== 'AWAITING_PAYMENT'; }
    }).then(function (v) {
      if (seq !== viewSeq || !Screen.isOpen()) return; // the customer moved on (Check again, or another screen)
      if (v.state === 'AWAITING_PAYMENT' && v.attempt === 'PENDING') return; // still waiting after 10 minutes: leave this screen
      if (v.state === 'AWAITING_PAYMENT') return onView(v); // the bank turned it down: "Payment failed, Try again"
      checkOrder(id); // paid: follow it through to the report, as when coming straight back from the payment page
    }, function () { /* the screen stays; "Check again" tries once more */ });
  }

  function checkOrder(id, maxMs) {
    viewSeq++;
    showLoading('Confirming your payment', 'Please wait while we confirm your payment with our payment partner.');
    Pay.resume(id, { maxMs: maxMs || 90000, unpaidWaitMs: 6000, pendingWaitMs: 20000 }).then(onView, function (e) {
      if (e && e.code === 'not_found') {
        Pay.forget(id);
        return Screen.show({
          kind: 'warning', title: 'We couldn’t find this payment',
          text: 'Open this page on the same phone or browser you paid from, or contact us with your payment details.',
          actions: [{ label: 'Start a new check', primary: true, onClick: function () { startOver(false); } }, contactAction()]
        });
      }
      var why = Pay.explain ? Pay.explain(e) : { title: 'Couldn\u2019t check your payment', text: (e && e.message) || 'Please try again in a moment.' };
      Screen.show({
        kind: 'error', title: 'Couldn\u2019t check your payment', text: why.title + ': ' + why.text,
        actions: [{ label: 'Try again', primary: true, onClick: function () { checkOrder(id, maxMs); } }, contactAction()],
        note: 'If you already paid, your money is safe: the report or a full refund still comes through. Order ID ' + shownId(id)
      });
    });
  }

  /* ---------- Details form: validate, then go straight to the payment page ---------- */
  function startPayment(details) {
    if (!Pay || !Screen) return;
    setBusy(true);
    showLoading('Opening secure payment', 'Opening the secure payment page to pay ₹' + payable() + '. Please don’t close this page.');
    Pay.pay(details, { guardEl: guardEl }).catch(function (e) {
      setBusy(false);
      if (e && e.fields) {
        Screen.hide();
        var map = { firstName: ['field-cp-first', 'rx-cp-err-first'], lastName: ['field-cp-last', 'rx-cp-err-last'], name: ['field-cp-first', 'rx-cp-err-first'], pan: ['field-cp-pan', 'rx-cp-err-pan'], phone: ['field-cp-phone', 'rx-cp-err-phone'], gender: ['field-cp-gender', 'rx-cp-err-gender'], referralCode: ['field-cp-ref', 'rx-cp-err-ref'], useWallet: ['field-cp-ref', 'rx-cp-err-ref'] };
        var other = [];
        Object.keys(e.fields).forEach(function (k) {
          var msg = String(e.fields[k] || '');
          if (map[k]) setError(map[k][0], map[k][1], msg);
          else if (k === 'consent') { var ec = document.getElementById('rx-cp-err-consent'); if (ec) ec.textContent = msg; else other.push(msg); }
          else other.push(msg); // e.g. the bureau: never leave the customer on the form with no message
        });
        if (other.length) showError({ code: 'invalid_input', message: other.join(' ') }, function () { Screen.hide(); goToStep(e.fields.bureau ? 1 : 2); });
        return;
      }
      if (e && (e.code === 'security_check' || e.code === 'security_check_failed')) {
        Screen.hide();
        var errConsent = document.getElementById('rx-cp-err-consent');
        if (errConsent) errConsent.textContent = e.message;
        return;
      }
      showError(e, function () { startPayment(details); });
    });
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    clearErrors();

    var valid = true;
    var firstVal = (firstInp.value || '').replace(/\s+/g, ' ').trim();
    var lastVal = (lastInp.value || '').replace(/\s+/g, ' ').trim();
    var panVal = (panInp.value || '').trim().toUpperCase();
    var phoneVal = (phoneInp.value || '').trim();

    // the same rule as the server: letters, spaces and . ' - only, starting with a letter (1 to 39 characters)
    if (!firstVal) {
      setError('field-cp-first', 'rx-cp-err-first', 'Please enter your first name as per PAN card');
      valid = false;
    } else if (!NAME_PART_RE.test(firstVal)) {
      setError('field-cp-first', 'rx-cp-err-first', 'Please use only letters in your first name, as per PAN card');
      valid = false;
    }
    if (!lastVal) {
      setError('field-cp-last', 'rx-cp-err-last', 'Please enter your last name (surname) as per PAN card');
      valid = false;
    } else if (!NAME_PART_RE.test(lastVal)) {
      setError('field-cp-last', 'rx-cp-err-last', 'Please use only letters in your last name, as per PAN card');
      valid = false;
    }
    if (!/^[A-Z]{3}P[A-Z][0-9]{4}[A-Z]$/.test(panVal)) {
      setError('field-cp-pan', 'rx-cp-err-pan', 'Please enter a valid individual PAN (e.g. ABCPE1234F)');
      valid = false;
    }
    if (!/^[6-9][0-9]{9}$/.test(phoneVal)) {
      setError('field-cp-phone', 'rx-cp-err-phone', 'Please enter a valid 10-digit mobile number starting with 6, 7, 8, or 9');
      valid = false;
    }
    var needsGender = currentBureau === 'transunion' || currentBureau === 'both';
    var genderVal = needsGender ? genderValue() : '';
    if (needsGender && !genderVal) {
      setError('field-cp-gender', 'rx-cp-err-gender', 'Please select your gender');
      valid = false;
    }
    var forVal = forValue();
    if (forVal === 'client' && !me) {
      var errFor = document.getElementById('rx-cp-err-for');
      if (errFor) errFor.innerHTML = 'Please <a href="signup.html?mode=login&next=cibil-score.html">log in</a> to order a report for your customer.';
      valid = false;
    }
    if (consentInp && !consentInp.checked) {
      var errConsent = document.getElementById('rx-cp-err-consent');
      if (errConsent) errConsent.textContent = forVal === 'client' ? 'Please confirm you have your customer\u2019s consent' : 'Please accept the authorization to fetch your credit report';
      valid = false;
    }
    var disc = discountNow();
    if (refCfg && !walletOn() && refValue() && disc.kind !== 'referral') {
      setError('field-cp-ref', 'rx-cp-err-ref', 'This referral code is not valid. Check it, or remove it to pay the full price.');
      valid = false;
    } else if (disc.kind === 'referral' && !me) {
      // a referral code needs a login (the server refuses it otherwise); the code is kept for this visit (cm_ref)
      setError('field-cp-ref', 'rx-cp-err-ref', '');
      var errRef = document.getElementById('rx-cp-err-ref');
      if (errRef) errRef.innerHTML = 'Please <a href="signup.html?mode=login&next=cibil-score.html">log in</a> to use a referral code, or remove it to pay the full price.';
      valid = false;
    }
    if (!valid) {
      var firstBad = form.querySelector('.has-error input[type="text"],.has-error input[type="tel"],.has-error input[type="radio"]');
      if (firstBad) firstBad.focus();
      return;
    }

    var followInp = document.getElementById('rx-cp-followup');
    var details = { bureau: currentBureau, firstName: firstVal, lastName: lastVal, name: firstVal + ' ' + lastVal, phone: phoneVal, pan: panVal, gender: needsGender ? genderVal : null, consent: true, consentFor: forVal, followup: !!(followInp && followInp.checked), owner: me ? me.id : null, client: forClient ? forClient.id : null, referralCode: disc.kind === 'referral' ? refValue() : null, useWallet: disc.kind === 'wallet' };
    saveDraft(details);
    startPayment(details);
  });

  if (forClient) {
    var cn = splitFullName(forClient.name);
    if (firstInp && !firstInp.value && cn.first) firstInp.value = cn.first;
    if (lastInp && !lastInp.value && cn.last) lastInp.value = cn.last;
    var mob = String(forClient.mobile || '').replace(/\D/g, '').slice(-10);
    if (phoneInp && !phoneInp.value && /^[6-9]\d{9}$/.test(mob)) phoneInp.value = mob;
  }

  if (Pay) {
    Pay.config().then(function (c) {
      if (testBadge) testBadge.hidden = c.mode !== 'sandbox' || !c.enabled;
      if (c.enabled && c.referrals) enableReferrals(c.referrals);
    }, function () {});
    Pay.mountGuard(guardEl);
  }
  if (Screen) Screen.preload();

  /* ---------- Coming back from the payment page ---------- */
  // A plain visit never opens a status screen by itself. An earlier order is checked quietly and
  // only surfaced if money is involved (paid, being confirmed or refunded); unpaid ones are dropped.
  function quietCheck(id) {
    Pay.status(id).then(function (v) {
      // a payment still being confirmed (the phone may have reloaded this page while the customer was in the UPI
      // app): show the waiting screen instead of an empty form that invites a second payment
      if (v.state === 'AWAITING_PAYMENT' && v.attempt === 'PENDING') { if (!Screen.isOpen()) onView(v); return; }
      if (v.state === 'AWAITING_PAYMENT' || v.state === 'EXPIRED') { Pay.forget(id); return; }
      if (!Screen.isOpen()) onView(v);
    }, function (e) {
      if (e && e.code === 'not_found') Pay.forget(id);
    });
  }

  // a paid order saved on this browser reopens from its link only for the account that placed it; an order placed
  // while logged out stays open to this browser, as before (same rule as Pay.lastOpen)
  function mayOpen(id) {
    var e = Pay.list().filter(function (x) { return x.id === id; })[0];
    return !!e && (!e.owner || !!(me && e.owner === me.id));
  }

  function boot() {
    if (!Pay || !Screen) return false;
    var params = new URLSearchParams(location.search);
    var q = params.get('order_id');
    if (params.has('order_id')) history.replaceState(null, '', location.pathname);
    if (q && Pay.hasToken(q) && mayOpen(q)) {
      restoreDraft();
      checkOrder(q);
      return true;
    }
    var open = Pay.lastOpen(RESUME_WINDOW_MS, me ? me.id : null);
    if (open) quietCheck(open);
    return false;
  }

  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    setBusy(false);
    if (Screen) Screen.hide();
    boot();
  });

  var formShown = false;
  if (!boot()) {
    if (location.hash === '#step2' && restoreDraft()) goToStep(2, true);
    else goToStep(1, true);
    formShown = true;
  }
  /* "Good to know before you pay": a popup with an X, shown once per browser tab when the form opens (not when a paid
     order is being reopened), and from the small link any time. Esc, the X, the backdrop and "Got it" close it. */
  (function () {
    var pop = document.getElementById('rx-cp-note'), openBtn = document.getElementById('rx-cp-note-open');
    if (!pop) return;
    var card = pop.querySelector('.rx-cp-pop-card'), SEEN = 'cm_cibil_note_seen', last = null, prevOverflow = '';
    function focusables() { return [].slice.call(card.querySelectorAll('a[href],button:not([disabled])')).filter(function (e) { return e.offsetParent !== null; }); }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      var f = focusables(); if (!f.length) return;
      var first = f[0], lastEl = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === card)) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); first.focus(); }
    }
    function open() {
      if (!pop.hidden) return;
      last = document.activeElement;
      pop.hidden = false;
      prevOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
      document.addEventListener('keydown', onKey);
      var ok = pop.querySelector('.rx-cp-pop-ok'); (ok || card).focus({ preventScroll: true });
    }
    function close() {
      if (pop.hidden) return;
      pop.hidden = true;
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKey);
      try { sessionStorage.setItem(SEEN, '1'); } catch (e) { /* storage blocked */ }
      if (last && last.focus) { try { last.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    }
    pop.addEventListener('click', function (e) { if (e.target.closest('[data-cp-pop-close]')) close(); });
    if (openBtn) openBtn.addEventListener('click', open);
    window.addEventListener('pageshow', function () { if (!pop.hidden) close(); });
    // after the form shows: wait until the terms / cookie popups and any full-screen payment page are gone, then show once
    window.__cmShowNote = function () {
      var seen = false; try { seen = sessionStorage.getItem(SEEN) === '1'; } catch (e) { /* ignore */ }
      if (seen) return;
      var tries = 0, t = setInterval(function () {
        tries++;
        var busy = document.querySelector('.rv-consent') || (Screen && Screen.isOpen && Screen.isOpen());
        if (!busy) { clearInterval(t); open(); } else if (tries > 120) clearInterval(t);
      }, 500);
    };
  })();

  if (formShown && window.__cmShowNote) window.__cmShowNote();
  initializing = false;
})();
