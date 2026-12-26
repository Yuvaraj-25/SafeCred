/* SafeCred full-page "Ask a question" chat: ready answers about credit scores and EMIs only (no backend).
   Layout: avatar above each message, assistant messages carry Retry / Like / Dislike / Copy / Share actions. */
(function () {
  var body = document.getElementById('ask-body');
  var chips = document.getElementById('ask-chips');
  var form = document.getElementById('ask-form');
  var input = document.getElementById('ask-input');

  var AVATAR = { user: 'images/avatar-amit.svg', bot: 'images/logo-mark.svg?v=5' };
  var NAME = { user: 'You', bot: 'SafeCred Assistant' };
  /* The assistant only covers credit scores (CIBIL, CRIF, TransUnion) and EMIs. Ready answers by topic, first match wins. */
  var TOPICS = [
    [/lower|reduce|impact|affect|hurt|drop/i, /score|cibil|credit|check/i, 'No. Checking your own credit score is a soft enquiry, so it never lowers your score. Only a lender or card issuer checking it for a credit application counts as a hard enquiry.'],
    [/improve|increase|better|boost|raise|fix/i, null, 'To improve your credit score: pay every EMI and credit card bill on time, keep card use below about 30% of your limit, avoid applying for credit many times in a short time, and check your report for mistakes. If you find an error, raise a dispute with the bureau.'],
    [/refund|payment|paid|money|order|cm_/i, null, 'If your payment went through but the report could not be made, a full refund is sent to your original payment method (usually in 5–7 working days). You can see every order in My Orders. For help with a payment, please contact our team with your order ID (it starts with cm_).'],
    [/emi|interest|tenure|instal|calculat|loan/i, null, 'EMI = P × r × (1 + r)^n ÷ ((1 + r)^n − 1), where P is the loan amount, r is the monthly interest rate (yearly rate ÷ 12 ÷ 100) and n is the number of months. Use the free EMI Calculator on our home page to see your monthly EMI, total interest and total payable. The final EMI depends on the lender’s rate and charges.'],
    [/cibil|score|credit|crif|transunion|experian|equifax|bureau|report|pan/i, null, 'You can check your official credit score on our Check CIBIL Score page: CRIF High Mark ₹149, TransUnion CIBIL ₹199, or both for ₹299. Enter your name as on PAN, your PAN and mobile number, pay online, and see your score in minutes with the full report as a PDF. A score of 750 or more usually gets the best loan rates.'],
    [/expert|human|call|talk|contact|agent|person/i, null, 'You can email our team at safecred.in@gmail.com (we reply Monday to Saturday, 10 AM to 7 PM). Add your Order ID if your question is about an order.']
  ];
  var OFF_TOPIC = 'Sorry, I can only help with credit scores (CIBIL, CRIF and TransUnion) and EMI calculations. For anything else, please contact our team from the Contact Us page.';
  function answer(q) {
    for (var i = 0; i < TOPICS.length; i++) {
      var t = TOPICS[i];
      if (t[0].test(q) && (!t[1] || t[1].test(q))) return t[2];
    }
    return OFF_TOPIC;
  }
  var lastQuestion = '';

  function ico(path) {
    return '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';
  }
  var ACTIONS = [
    { id: 'retry', label: 'Retry', svg: ico('<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/>') },
    { id: 'like', label: 'Like', svg: ico('<path d="M7 10v11"/><path d="M15 5.9 14 10h5.8a2 2 0 0 1 1.9 2.5l-1.7 7A2 2 0 0 1 18.1 21H7V10l4-8a2.4 2.4 0 0 1 4 3.9z"/><path d="M3 10h4v11H3z"/>') },
    { id: 'dislike', label: 'Dislike', svg: ico('<path d="M17 14V3"/><path d="M9 18.1 10 14H4.2a2 2 0 0 1-1.9-2.5l1.7-7A2 2 0 0 1 5.9 3H17v11l-4 8a2.4 2.4 0 0 1-4-3.9z"/><path d="M21 14h-4V3h4z"/>') },
    { id: 'copy', label: 'Copy', svg: ico('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>') },
    { id: 'share', label: 'Share', svg: ico('<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/>') }
  ];

  function flash(btn, text) {
    var old = btn.getAttribute('data-label');
    btn.setAttribute('data-label', text);
    setTimeout(function () { btn.setAttribute('data-label', old); }, 1400);
  }

  function copyText(t, btn) {
    function done() { flash(btn, 'Copied'); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(done, done);
    } else {
      var ta = document.createElement('textarea');
      ta.value = t; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e) {}
      ta.remove(); done();
    }
  }

  function onAction(id, btn, row, text) {
    if (id === 'like' || id === 'dislike') {
      var on = !btn.classList.contains('is-on');
      Array.prototype.forEach.call(row.querySelectorAll('[data-act=like],[data-act=dislike]'), function (b) { b.classList.remove('is-on'); });
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    } else if (id === 'copy') {
      copyText(text, btn);
    } else if (id === 'share') {
      if (navigator.share) { navigator.share({ title: 'SafeCred', text: text, url: location.href }).catch(function () {}); }
      else { copyText(text, btn); flash(btn, 'Copied'); }
    } else if (id === 'retry') {
      row.remove();
      reply();
    }
  }

  function add(text, who) {
    var row = document.createElement('div');
    row.className = 'ask-row ' + who;
    var img = document.createElement('img');
    img.className = 'ask-ava';
    img.src = AVATAR[who]; img.alt = NAME[who]; img.width = 32; img.height = 32;
    var msg = document.createElement('div');
    msg.className = 'ask-msg ' + who;
    msg.textContent = text;
    row.appendChild(img);
    row.appendChild(msg);
    if (who === 'bot') {
      var bar = document.createElement('div');
      bar.className = 'ask-actions';
      ACTIONS.forEach(function (a) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'ask-act';
        b.setAttribute('data-act', a.id);
        b.setAttribute('data-label', a.label);
        b.setAttribute('aria-label', a.label);
        b.innerHTML = a.svg;
        b.addEventListener('click', function () { onAction(a.id, b, row, text); });
        bar.appendChild(b);
      });
      row.appendChild(bar);
    }
    body.appendChild(row);
    body.scrollTop = body.scrollHeight;
    return row;
  }

  function reply() {
    setTimeout(function () { add(answer(lastQuestion), 'bot'); }, 600);
  }

  function ask(q) {
    chips.innerHTML = '';
    lastQuestion = q;
    add(q, 'user');
    reply();
  }

  add("Hi! I'm the SafeCred assistant. Ask me about your credit score or an EMI.", 'bot');
  ['How do I check my CIBIL score?', 'Does checking lower my score?', 'How is EMI calculated?', 'How can I improve my score?'].forEach(function (t) {
    var c = document.createElement('button');
    c.type = 'button';
    c.className = 'ask-chip';
    c.textContent = t;
    c.addEventListener('click', function () { ask(t); });
    chips.appendChild(c);
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var q = input.value.trim();
    if (!q) return;
    input.value = '';
    ask(q);
  });

  var fromSearch = new URLSearchParams(location.search).get('q');
  if (fromSearch && fromSearch.trim()) ask(fromSearch.trim().slice(0, 300));

  /* Phones: size the chat to the visible area so the on-screen keyboard never covers the input. */
  var vv = window.visualViewport;
  var phone = window.matchMedia('(max-width:899px)');
  function fit() {
    var root = document.documentElement;
    if (!vv || !phone.matches || root.classList.contains('embed')) {
      root.style.removeProperty('--vvh');
      root.style.removeProperty('--vvt');
      return;
    }
    root.style.setProperty('--vvh', vv.height + 'px');
    root.style.setProperty('--vvt', vv.offsetTop + 'px');
    body.scrollTop = body.scrollHeight;
  }
  if (vv) {
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
  }
  window.addEventListener('orientationchange', fit);
  input.addEventListener('focus', function () { setTimeout(function () { window.scrollTo(0, 0); fit(); }, 250); });
  fit();
  if (!phone.matches) input.focus();
})();
