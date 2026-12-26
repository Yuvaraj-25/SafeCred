/* My orders (orders.html): credit reports, each with a progress tracker. Credit report status comes
   from the payment server.
   Credit reports ordered while logged in are also read from the account (/api/account/orders, own orders only), so
   they show on any device and after the bureau's PDF link has expired: order details and score, never the PDF. */
(function () {
  var App = window.RavenApp, UI = window.RavenUI, Pay = window.CMPay;
  var me = App && App.guard();
  if (!me || !UI) return;
  var esc = App.esc, ic = UI.icon, $ = function (id) { return document.getElementById(id); };
  var isAgent = me.role === 'agent';
  var name = App.displayName(me);
  var RETRY_WINDOW_MS = 25 * 60 * 1000;
  var LABEL = { crif: 'CRIF credit report', transunion: 'TransUnion CIBIL report', both: 'CRIF + TransUnion reports' };
  var filter = { type: 'all', status: 'all', q: '' };
  var reports = {}; // order id -> { view, error, loading }
  var saved = {}; // order id -> order saved in the account (database), from /api/account/orders
  var savedNote = ''; // shown when the saved orders could not be loaded

  /* ---------- shell ---------- */
  $('o-area').textContent = isAgent ? 'Agent dashboard' : 'My Account';
  $('o-area').setAttribute('href', isAgent ? 'dashboard.html' : 'account.html');
  $('o-sub').textContent = isAgent ? 'CIBIL reports you ordered for yourself and your clients – and where each one stands.' : 'Your CIBIL credit reports – and where each one stands.';
  UI.hydrate();
  // refer a friend: this account's code and wallet (only when the server has referrals switched on)
  if (window.CMRefer && $('o-refer')) CMRefer.mount($('o-refer'), { loggedIn: true });

  if (!isAgent) $('o-newwrap').innerHTML = '<a class="rx-btn rx-btn-y" href="cibil-score.html">' + ic('plus', 18) + 'New CIBIL check</a>';
  if (isAgent) {
    var clients = App.clients();
    $('o-newwrap').innerHTML = clients.length ? '<label class="ord-pick"><span>Check a client’s CIBIL</span><select id="o-client"><option value="">Choose a client…</option>' +
      clients.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + (c.mobile ? ' · ' + esc(c.mobile) : '') + '</option>'; }).join('') + '</select></label>' : '';
    var sel = $('o-client');
    if (sel) sel.addEventListener('change', function () { if (sel.value) location.href = 'cibil-score.html?client=' + encodeURIComponent(sel.value); });
  }

  /* ---------- helpers ---------- */
  function when(t) {
    var d = new Date(t);
    return isNaN(d) ? '' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  }
  function rupee(n) { return '₹' + (Number(n) % 1 ? Number(n).toFixed(2) : App.inr(n)); } // ₹104.30 for a discounted amount
  function steps(list) {
    // list: [[label, state]] where state is done | now | warn | fail | todo
    return '<ol class="ord-steps">' + list.map(function (s) {
      var mark = s[1] === 'done' ? ic('check', 14) : s[1] === 'fail' ? ic('x', 14) : s[1] === 'warn' ? '!' : '';
      return '<li class="is-' + s[1] + '"><span class="ord-dot">' + mark + '</span><span class="ord-sl">' + esc(s[0]) + '</span></li>';
    }).join('') + '</ol>';
  }
  function btn(label, attrs, primary, icon) {
    var tag = /href=/.test(attrs) ? 'a' : 'button';
    return '<' + tag + ' class="ap-btn is-sm' + (primary ? ' is-primary' : '') + '" ' + (tag === 'button' ? 'type="button" ' : '') + attrs + '>' + (icon ? ic(icon, 16) : '') + esc(label) + '</' + tag + '>';
  }

  /* ---------- credit reports ---------- */
  function myReports() {
    if (!Pay) return [];
    // a guest order placed in this same tab just before logging in becomes yours; anyone else's stays hidden
    Pay.list().forEach(function (e) { if (!e.owner) Pay.claim(e.id, me.id); });
    return Pay.list().filter(function (e) { return e.owner === me.id; });
  }

  function reportItem(e) {
    var r = reports[e.id] || { loading: true }, v = r.view;
    var title = LABEL[(v && v.bureau) || e.bureau] || 'Credit report';
    var amount = (v && (v.payable || v.amount)) || e.amount; // what is charged, after any referral or wallet discount
    var client = e.client ? App.getClient(e.client) : null;
    var who = v && v.customer && v.customer.name ? v.customer.name : client ? client.name : '';
    var it = { kind: 'report', id: e.id, at: e.at, title: title, icon: 'file', tone: 'info', pill: 'Checking…', bucket: 'active',
      meta: ['Order ' + ((v && v.gatewayOrderId) || e.gatewayOrderId || e.id), when(e.at)].concat(amount ? [rupee(amount)] : []).concat(isAgent && who ? ['For ' + who] : []),
      search: [title, (v && v.gatewayOrderId) || e.gatewayOrderId || e.id, who, v && v.payment ? v.payment.id : ''].join(' ') };
    var recent = Date.now() - e.at < RETRY_WINDOW_MS;
    if (r.loading && !v) { it.steps = steps([['Order placed', 'done'], ['Payment', 'todo'], ['Report', 'todo']]); it.note = 'Checking the latest status…'; it.loading = true; return it; }
    if (r.error === 'gone') {
      Object.assign(it, { tone: 'mute', pill: 'Not available', bucket: 'closed', note: 'This order is no longer on record. Orders are kept for 30 days.', steps: steps([['Order placed', 'done'], ['Payment', 'todo'], ['Report', 'todo']]) });
      return it;
    }
    if (r.error && !v) {
      Object.assign(it, { tone: 'warn', pill: 'Status unavailable', note: r.error, actions: btn('Try again', 'data-refresh="' + esc(e.id) + '"', false, 'clock'), steps: steps([['Order placed', 'done'], ['Payment', 'todo'], ['Report', 'todo']]) });
      return it;
    }
    var pay = v.payment;
    switch (v.state) {
      case 'READY':
        var rd = window.CMReport ? reportData(v) : null;
        if (!rd || rd.pending) { // no bureau report yet (TransUnion, Both): our team sends it
          Object.assign(it, { tone: 'info', pill: 'Report on its way', bucket: 'active',
            note: 'Paid ' + rupee(v.paid || v.amount) + ' via ' + pay.method + ' · Payment ID ' + pay.id + '. Our team will send this report to you.',
            steps: steps([['Order placed', 'done'], ['Paid', 'done'], ['Report on its way', 'now']]),
            actions: btn('Contact us', 'href="contact.html"', false, 'chat') });
          break;
        }
        var pdfLeft = rd.reports.filter(function (x) { return x.link; }).map(function (x) { return x.expiresAt; });
        var pdfLine = pdfLeft.length ? ' · PDF available for ' + Math.max(1, Math.ceil((Math.min.apply(null, pdfLeft) - Date.now()) / 60000)) + ' more min – download it now'
          : rd.reports.some(function (x) { return x.expired; }) ? ' · PDF link expired, score saved' : '';
        Object.assign(it, { tone: 'ok', pill: 'Report ready', bucket: 'done', pdfAt: pdfLeft.length ? Math.min.apply(null, pdfLeft) : 0,
          note: 'Paid ' + rupee(v.paid || v.amount) + ' via ' + pay.method + ' · Payment ID ' + pay.id + pdfLine,
          steps: steps([['Order placed', 'done'], ['Paid', 'done'], ['Report ready', 'done']]),
          actions: btn('View report', 'data-view="' + esc(e.id) + '"', true, 'eye') + (rd.link ? btn('Download PDF', 'data-dl="' + esc(e.id) + '"', false, 'download') : '') });
        break;
      case 'PROCESSING':
        Object.assign(it, { tone: 'info', pill: 'Preparing report', note: 'Payment received (ID ' + (pay ? pay.id : '') + '). Your report is being prepared.',
          steps: steps([['Order placed', 'done'], ['Paid', 'done'], ['Preparing report', 'now']]), actions: btn('Refresh', 'data-refresh="' + esc(e.id) + '"', false, 'clock') });
        break;
      case 'PENDING':
        Object.assign(it, { tone: 'info', pill: 'Confirming payment', note: 'The bank is still confirming this payment. Please don’t pay again.',
          steps: steps([['Order placed', 'done'], ['Confirming payment', 'now'], ['Report', 'todo']]), actions: btn('Refresh', 'data-refresh="' + esc(e.id) + '"', false, 'clock') });
        break;
      case 'AWAITING_PAYMENT':
        Object.assign(it, { tone: 'warn', pill: v.attempt === 'FAILED' ? 'Payment failed' : 'Payment not completed', bucket: recent ? 'action' : 'active',
          note: (v.attempt === 'FAILED' ? 'The payment didn’t go through. If money was debited, your bank returns it in 5–7 working days.' : 'You haven’t been charged.') + (recent ? ' You can still complete this payment.' : ''),
          steps: steps([['Order placed', 'done'], [v.attempt === 'FAILED' ? 'Payment failed' : 'Awaiting payment', 'warn'], ['Report', 'todo']]),
          actions: recent ? btn('Complete payment', 'data-pay="' + esc(e.id) + '"', true, 'wallet') : btn('Start a new check', 'href="cibil-score.html' + (e.client ? '?client=' + encodeURIComponent(e.client) : '') + '"', false, 'plus') });
        break;
      case 'EXPIRED':
        Object.assign(it, { tone: 'mute', pill: 'Expired', bucket: 'closed', note: 'This payment session timed out. You were not charged.',
          steps: steps([['Order placed', 'done'], ['Not paid', 'fail'], ['Report', 'todo']]),
          actions: btn('Start a new check', 'href="cibil-score.html' + (e.client ? '?client=' + encodeURIComponent(e.client) : '') + '"', false, 'plus') });
        break;
      case 'REFUND_PENDING':
      case 'REFUNDED':
        var doneRefund = v.state === 'REFUNDED';
        var why = window.CMReport ? CMReport.failInfo(v.fail, v.bureau) : null;
        Object.assign(it, { tone: doneRefund ? 'mute' : 'info', pill: doneRefund ? 'Refunded' : 'Refund in progress', bucket: doneRefund ? 'closed' : 'active',
          note: (why ? why.title + ': ' + why.text + ' ' : '') + (doneRefund ? rupee((v.refund && v.refund.amount) || v.amount) + ' has been refunded to your original payment method.' : 'A full refund of ' + rupee((v.refund && v.refund.amount) || v.amount) + ' is on its way (5–7 working days).'),
          steps: steps([['Order placed', 'done'], ['Paid', 'done'], [doneRefund ? 'Refunded' : 'Refund in progress', doneRefund ? 'done' : 'now']]) });
        break;
      default:
        Object.assign(it, { tone: 'warn', pill: 'Being verified', bucket: 'action', note: 'Payment received; it needs a quick manual check before the report can be made. Your money is safe: you get the report or a full refund. Email safecred.in@gmail.com with the Order ID.',
          steps: steps([['Order placed', 'done'], ['Payment check', 'warn'], ['Report', 'todo']]), actions: btn('Contact us', 'href="contact.html"', true, 'chat') });
    }
    if (client) it.actions = (it.actions || '') + btn('Client file', 'href="dashboard.html#c-' + encodeURIComponent(client.id) + '"', false, 'user');
    return it;
  }

  function loadReport(id) {
    reports[id] = Object.assign(reports[id] || {}, { loading: true });
    return Pay.status(id).then(function (v) {
      if (v && typeof v === 'object') v._loadedAt = Date.now(); // the PDF countdown starts from when the view arrived
      reports[id] = { view: v };
    }, function (err) {
      var why = Pay.explain ? Pay.explain(err) : null;
      reports[id] = { view: reports[id].view, error: err && (err.code === 'not_found' || err.status === 404) ? 'gone' : why ? why.title + ': ' + why.text : (err && err.message) || 'Could not load the status.' };
    });
  }

  function loadAll(ids) {
    var queue = ids.slice(), running = 0;
    return new Promise(function (resolve) {
      function next() {
        if (!queue.length && !running) return resolve();
        while (running < 3 && queue.length) {
          running++;
          loadReport(queue.shift()).then(function () { running--; render(); next(); });
        }
      }
      next();
    });
  }

  /* ---------- credit reports saved in the account (other devices, older than this browser's list) ---------- */
  function loadSaved() {
    if (!App.authToken) return Promise.resolve();
    return App.authToken().then(function (t) {
      if (!t) return;
      return fetch('/api/account/orders', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t }, body: '{}', credentials: 'same-origin', cache: 'no-store' })
        .then(function (r) { return r.json().catch(function () { return null; }).then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          if (!res.ok || !res.j || !Array.isArray(res.j.orders)) { savedNote = (res.j && res.j.message) || 'Your saved orders could not be loaded right now.'; return; }
          var next = {};
          res.j.orders.forEach(function (o) { if (o && typeof o.orderId === 'string' && /^cm_[a-f0-9]{24}$/.test(o.orderId)) next[o.orderId] = o; });
          saved = next; savedNote = '';
        });
    }).catch(function () { savedNote = 'Your saved orders could not be loaded right now.'; });
  }

  function scoreLine(o) {
    if (!o.scores) return '';
    return Object.keys(o.scores).filter(function (k) { return LABEL[k]; }).map(function (k) {
      var n = o.scores[k];
      return (k === 'crif' ? 'CRIF' : 'TransUnion') + ' score ' + (typeof n === 'number' ? n : 'not available');
    }).join(' · ');
  }

  function savedItem(o) {
    var at = Date.parse(o.createdAt) || 0;
    var title = LABEL[o.bureau] || 'Credit report';
    var who = o.customer && o.customer.name ? o.customer.name : '';
    var it = { kind: 'report', id: o.orderId, at: at, title: title, icon: 'file', tone: 'info', pill: 'Saved', bucket: 'active',
      meta: ['Order ' + (o.gatewayOrderId || o.orderId), when(at)].concat(o.amount ? [rupee(o.amount)] : []).concat(isAgent && who && o.consentFor === 'client' ? ['For ' + who] : []),
      search: [title, o.gatewayOrderId || o.orderId, who, scoreLine(o)].join(' ') };
    var fresh = o.reportAt && Date.now() - Date.parse(o.reportAt) < 10 * 60 * 1000;
    var details = btn('View details', 'data-saved="' + esc(o.orderId) + '"', true, 'eye');
    if (o.status === 'PAID' && o.reportReady) {
      Object.assign(it, { tone: 'ok', pill: 'Report ready', bucket: 'done',
        note: (scoreLine(o) ? scoreLine(o) + ' · ' : '') + (fresh ? 'The PDF can be downloaded only on the screen where you paid, within 10 minutes of the report.' : 'Saved in your account. The bureau’s PDF link has expired.'),
        steps: steps([['Order placed', 'done'], ['Paid', 'done'], ['Report ready', 'done']]), actions: details });
    } else if (o.status === 'PAID') {
      Object.assign(it, { tone: 'info', pill: 'Preparing report', note: 'Payment received. Your report is being prepared.',
        steps: steps([['Order placed', 'done'], ['Paid', 'done'], ['Preparing report', 'now']]), actions: details });
    } else if (o.status === 'CREATED') {
      var open = Date.now() - at < RETRY_WINDOW_MS;
      Object.assign(it, { tone: open ? 'warn' : 'mute', pill: open ? 'Payment not completed' : 'Expired', bucket: open ? 'active' : 'closed',
        note: open ? 'You haven’t been charged. You can finish this payment on the device where you started it.' : 'This order was not paid. You were not charged.',
        steps: steps([['Order placed', 'done'], [open ? 'Awaiting payment' : 'Not paid', open ? 'warn' : 'fail'], ['Report', 'todo']]) });
    } else if (o.status === 'EXPIRED' || o.status === 'CREATE_FAILED') {
      Object.assign(it, { tone: 'mute', pill: 'Expired', bucket: 'closed', note: 'This payment session timed out. You were not charged.',
        steps: steps([['Order placed', 'done'], ['Not paid', 'fail'], ['Report', 'todo']]) });
    } else if (o.status === 'REFUND_PENDING' || o.status === 'REFUNDED') {
      var doneRefund = o.status === 'REFUNDED';
      Object.assign(it, { tone: doneRefund ? 'mute' : 'info', pill: doneRefund ? 'Refunded' : 'Refund in progress', bucket: doneRefund ? 'closed' : 'active',
        note: doneRefund ? rupee(o.amount) + ' has been refunded to your original payment method.' : 'The report could not be made. A full refund of ' + rupee(o.amount) + ' is on its way (5–7 working days).',
        steps: steps([['Order placed', 'done'], ['Paid', 'done'], [doneRefund ? 'Refunded' : 'Refund in progress', doneRefund ? 'done' : 'now']]) });
    } else {
      Object.assign(it, { tone: 'warn', pill: 'Being verified', bucket: 'action', note: 'Payment received; it needs a quick manual check before the report can be made. Your money is safe: you get the report or a full refund. Email safecred.in@gmail.com with the Order ID.',
        steps: steps([['Order placed', 'done'], ['Payment check', 'warn'], ['Report', 'todo']]), actions: btn('Contact us', 'href="contact.html"', true, 'chat') });
    }
    return it;
  }

  /* ---------- render ---------- */
  var TYPES = [['all', 'All'], ['report', 'Credit reports']];
  var STATUS = [['all', 'Any status'], ['action', 'Needs action'], ['active', 'In progress'], ['done', 'Completed'], ['closed', 'Closed']];
  var TONE_PILL = { ok: 'st-disbursed', info: 'st-submitted', warn: 'st-docs', bad: 'ord-bad', mute: 'st-closed' };

  function items() {
    // this browser's orders first (live status, PDF while it lasts); then orders saved in the account that this
    // browser does not know, or no longer has on record (kept 30 days here, 2 years in the account)
    var local = myReports(), known = {};
    var list = local.filter(function (e) {
      known[e.id] = true;
      return !(saved[e.id] && reports[e.id] && reports[e.id].error === 'gone');
    }).map(reportItem);
    list = list.concat(Object.keys(saved).filter(function (id) {
      return !known[id] || (reports[id] && reports[id].error === 'gone');
    }).map(function (id) { return savedItem(saved[id]); }));
    return list.sort(function (a, b) { return (b.bucket === 'action') - (a.bucket === 'action') || b.at - a.at; });
  }

  // unpaid or expired credit reports get a red stamp, like a finished report gets a green one
  var RED_STAMP = { 'Expired': 'Expired', 'Payment failed': 'Payment failed', 'Payment not completed': 'Not paid' };
  function card(it, i) {
    var ready = it.kind === 'report' && it.pill === 'Report ready';
    var red = it.kind === 'report' && Object.prototype.hasOwnProperty.call(RED_STAMP, it.pill) ? RED_STAMP[it.pill] : '';
    return '<article class="ox-card is-' + it.tone + (ready ? ' is-ready' : '') + (red ? ' is-red' : '') + '" style="--i:' + Math.min(i, 8) + '" data-kind="' + it.kind + '">' +
      '<div class="ox-top"><span class="ox-ic">' + ic(it.icon, 20) + '</span>' +
      '<div class="ox-t"><h3>' + esc(it.title) + '</h3><p>' + it.meta.map(esc).join('<i aria-hidden="true">·</i>') + '</p></div>' +
      (ready ? '<span class="ox-stamp">Report ready</span>' : red ? '<span class="ox-stamp is-red">' + esc(red) + '</span>' : '<span class="ox-st is-' + it.tone + (it.loading ? ' is-loading' : '') + '">' + esc(it.pill) + '</span>') + '</div>' +
      it.steps + (it.note ? '<p class="ox-note">' + esc(it.note) + '</p>' : '') +
      (it.actions ? '<div class="ox-act">' + it.actions + '</div>' : '') + '</article>';
  }

  /* ---------- filters: one icon opens a sheet with order type and status ---------- */
  function typeLabel(v) { return (TYPES.filter(function (t) { return t[0] === v; })[0] || [v, v])[1]; }
  function statusLabel(v) { return (STATUS.filter(function (t) { return t[0] === v; })[0] || [v, v])[1]; }
  function filterCount(f) { return (f.type !== 'all' ? 1 : 0) + (f.status !== 'all' ? 1 : 0); }
  function renderFilterUi() {
    var n = filterCount(filter), badge = $('o-fbadge');
    badge.hidden = !n; badge.textContent = n;
    $('o-filter').classList.toggle('is-on', n > 0);
    $('o-filter').setAttribute('aria-label', n ? 'Filter orders, ' + n + ' applied' : 'Filter orders');
    var tags = [];
    if (filter.type !== 'all') tags.push(['type', typeLabel(filter.type)]);
    if (filter.status !== 'all') tags.push(['status', statusLabel(filter.status)]);
    $('o-active').innerHTML = tags.map(function (t) {
      return '<button type="button" class="ox-tag" data-rmf="' + t[0] + '" aria-label="Remove filter ' + esc(t[1]) + '">' + esc(t[1]) + '<span aria-hidden="true">&times;</span></button>';
    }).join('') + (tags.length > 1 ? '<button type="button" class="ox-tag-clear" data-rmf="*">Clear all</button>' : '');
  }
  function openFilters() {
    var all = items(), draft = { type: filter.type, status: filter.status };
    function group(title, key, list, countOf) {
      return '<fieldset class="ox-fg"><legend>' + title + '</legend><div class="ox-chips" role="radiogroup" aria-label="' + title + '">' + list.map(function (o) {
        var on = draft[key] === o[0], n = countOf(o[0]);
        return '<button type="button" role="radio" aria-checked="' + on + '" class="ox-chip' + (on ? ' is-on' : '') + '" data-fk="' + key + '" data-fv="' + o[0] + '">' + esc(o[1]) + (n == null ? '' : ' <b>' + n + '</b>') + '</button>';
      }).join('') + '</div></fieldset>';
    }
    var dr = UI.openDrawer({
      title: 'Filter orders', focus: '.ox-chip.is-on',
      body: '<div class="ox-fsheet">' +
        group('Order type', 'type', TYPES, function (v) { return v === 'all' ? all.length : all.filter(function (x) { return x.kind === v; }).length; }) +
        group('Status', 'status', STATUS, function (v) { return v === 'all' ? null : all.filter(function (x) { return x.bucket === v; }).length; }) + '</div>',
      foot: '<button type="button" class="ox-btn is-line" data-fclear>Clear</button><button type="button" class="ox-btn is-ink" data-fapply></button>'
    });
    var apply = dr.querySelector('[data-fapply]'), clear = dr.querySelector('[data-fclear]');
    function sync() {
      var n = filterCount(draft);
      apply.textContent = n ? 'Show orders (' + n + ' filter' + (n === 1 ? '' : 's') + ')' : 'Show all orders';
      clear.disabled = !n;
      [].forEach.call(dr.querySelectorAll('.ox-chip'), function (c) {
        var on = draft[c.getAttribute('data-fk')] === c.getAttribute('data-fv');
        c.classList.toggle('is-on', on); c.setAttribute('aria-checked', String(on));
      });
    }
    dr.querySelector('.ox-fsheet').addEventListener('click', function (e) {
      var c = e.target.closest('.ox-chip'); if (!c) return;
      draft[c.getAttribute('data-fk')] = c.getAttribute('data-fv'); sync();
    });
    clear.addEventListener('click', function () { draft.type = 'all'; draft.status = 'all'; sync(); });
    apply.addEventListener('click', function () { filter.type = draft.type; filter.status = draft.status; UI.closeDrawer(); render(true); });
    sync();
  }

  function render(anim) {
    var all = items();
    $('o-list').classList.toggle('is-anim', !!anim);
    var count = function (fn) { return all.filter(fn).length; };
    var KPI = [
      ['all', 'Total orders', all.length, 'Across everything you ordered', '', 'listcheck'],
      ['action', 'Needs your action', count(function (x) { return x.bucket === 'action'; }), 'Pay or follow up', 'is-warn', 'bell'],
      ['active', 'In progress', count(function (x) { return x.bucket === 'active'; }), 'Being processed now', 'is-info', 'clock'],
      ['done', 'Completed', count(function (x) { return x.bucket === 'done'; }), 'Reports ready', 'is-ok', 'check']
    ];
    $('o-kpis').innerHTML = KPI.map(function (k) {
      var on = filter.status === k[0];
      return '<button type="button" class="ox-kpi ' + k[4] + (on ? ' is-on' : '') + '" data-kpi="' + k[0] + '" aria-pressed="' + on + '"><span class="ox-kpi-ic">' + ic(k[5], 20) + '</span><span class="ox-kpi-tx"><span class="ox-kpi-l">' + k[1] + '</span>' +
        '<b class="ox-kpi-v">' + k[2] + '</b><span class="ox-kpi-h">' + k[3] + '</span></span></button>';
    }).join('');
    renderFilterUi();
    var q = filter.q.toLowerCase();
    var shown = all.filter(function (x) {
      return (filter.type === 'all' || x.kind === filter.type) && (filter.status === 'all' || x.bucket === filter.status) && (!q || x.search.toLowerCase().indexOf(q) !== -1);
    });
    $('o-list').innerHTML = shown.length ? shown.map(card).join('') : '<div class="ox-empty"><span class="ox-empty-art">' + ic('listcheck', 26) + '</span><h2>' +
      (all.length ? 'No orders match' : 'No orders yet') + '</h2><p>' + (all.length ? 'Try another filter or clear the search.' : isAgent ? 'Check a client’s CIBIL score – your orders show up here.' : 'Check your CIBIL score – your orders will show up here.') + '</p>' +
      (all.length ? '<button type="button" class="ox-btn is-line" data-kpi="all" data-clear>Clear filters</button>' : '<a class="ox-btn is-ink" href="cibil-score.html">' + ic('plus', 18) + 'Check CIBIL score</a>') + '</div>';
    $('o-foot').textContent = savedNote ? savedNote + ' Orders from this device are still shown.'
      : all.some(function (x) { return x.kind === 'report'; }) ? 'Credit reports you order while logged in are saved in your account with their score. The bureau’s PDF can only be downloaded for about 10 minutes after the report is made. Statuses update automatically.' : '';
    // when a report's PDF link runs out, draw the list again so its Download button goes away
    clearTimeout(pdfTimer);
    var next = all.filter(function (x) { return x.pdfAt; }).map(function (x) { return x.pdfAt; });
    if (next.length) pdfTimer = setTimeout(function () { render(); }, Math.min(Math.max(1000, Math.min.apply(null, next) - Date.now() + 500), 60000));
  }
  var pdfTimer = null;

  /* ---------- actions ---------- */
  function reportData(v) {
    return CMReport.build({ pdfId: v.orderId, bureau: v.bureau, name: v.customer.name, pan: v.customer.pan, phone: v.customer.phone, orderId: v.gatewayOrderId || v.orderId,
      refId: v.payment.id, amount: v.paid || v.amount, method: v.payment.method, paidAt: new Date(v.payment.paidAt), served: v.report,
      loadedAt: v._loadedAt, loggedIn: true });
  }
  var REPORT_ACTIONS = '<div class="cmr-actions"><div class="cmr-act-row"><button type="button" class="cmr-btn is-primary" data-cmr="view" aria-expanded="false">' + ic('eye', 18) + '<span data-cmr-label>View report</span></button><button type="button" class="cmr-btn" data-cmr="download">' + ic('download', 18) + '<span>Download PDF</span></button></div>' +
    '<div class="cmr-share"><span>Share</span><a class="cmr-link is-wa" data-cmr="wa" href="#" target="_blank" rel="noopener">WhatsApp</a><a class="cmr-link is-mail" data-cmr="mail" href="#">Email</a></div><div class="cmr-panel" data-cmr="panel" hidden></div></div>';

  document.addEventListener('click', function (e) {
    var t;
    if ((t = e.target.closest('[data-kpi]'))) { filter.status = t.hasAttribute('data-clear') ? 'all' : t.getAttribute('data-kpi'); if (t.hasAttribute('data-clear')) filter.type = 'all'; render(true); return; }
    if ((t = e.target.closest('#o-filter'))) { openFilters(); return; }
    if ((t = e.target.closest('[data-rmf]'))) { var rk = t.getAttribute('data-rmf'); if (rk === '*') { filter.type = 'all'; filter.status = 'all'; } else filter[rk] = 'all'; render(true); return; }
    if ((t = e.target.closest('[data-refresh]'))) { loadReport(t.getAttribute('data-refresh')).then(render); render(); return; }
    if ((t = e.target.closest('[data-dl]'))) { var v1 = reports[t.getAttribute('data-dl')].view; if (v1 && window.CMReport) CMReport.download(reportData(v1), undefined, t); return; }
    if ((t = e.target.closest('[data-view]'))) {
      var v = reports[t.getAttribute('data-view')].view;
      if (!v || !window.CMReport) return;
      var dr = UI.openDrawer({
        title: LABEL[v.bureau] || 'Credit report',
        body: '<dl class="ord-kv"><dt>Name</dt><dd>' + esc(v.customer.name) + '</dd><dt>Payment ID</dt><dd>' + esc(v.payment.id) + '</dd><dt>Order ID</dt><dd>' + esc(v.gatewayOrderId || v.orderId) + '</dd><dt>Paid on</dt><dd>' + esc(when(v.payment.paidAt)) + '</dd><dt>Amount</dt><dd>' + rupee(v.paid || v.amount) + ' via ' + esc(v.payment.method) + '</dd></dl>' + REPORT_ACTIONS
      });
      CMReport.mount(dr, reportData(v));
      return;
    }
    if ((t = e.target.closest('[data-saved]'))) {
      var so = saved[t.getAttribute('data-saved')];
      if (!so || !window.CMReport) return;
      UI.openDrawer({
        title: LABEL[so.bureau] || 'Credit report',
        body: '<dl class="ord-kv"><dt>Name</dt><dd>' + esc(so.customer.name) + '</dd>' + (so.customer.pan ? '<dt>PAN</dt><dd>' + esc(so.customer.pan) + '</dd>' : '') +
          (so.customer.phone ? '<dt>Mobile</dt><dd>' + esc(so.customer.phone) + '</dd>' : '') + '<dt>Order ID</dt><dd>' + esc(so.gatewayOrderId || so.orderId) + '</dd><dt>Ordered on</dt><dd>' + esc(when(so.createdAt)) + '</dd>' +
          (so.amount ? '<dt>Amount</dt><dd>' + rupee(so.amount) + '</dd>' : '') + (so.reportAt ? '<dt>Report made</dt><dd>' + esc(when(so.reportAt)) + '</dd>' : '') + '</dl>' +
          (so.status === 'PAID' && so.reportReady ? CMReport.savedHtml(so) : '')
      });
      return;
    }
    if ((t = e.target.closest('[data-pay]'))) {
      t.disabled = true;
      t.textContent = 'Opening payment…';
      Pay.retry(t.getAttribute('data-pay')).catch(function (err) {
        UI.toast((err && err.message) || 'Could not open the payment. Please start a new check.');
        render();
      });
    }
  });
  $('o-search').addEventListener('input', function () { filter.q = this.value.trim(); render(); });
  $('o-refresh').addEventListener('click', function () { refresh(true); });

  function refresh(all) {
    var ids = myReports().filter(function (e) {
      var v = reports[e.id] && reports[e.id].view;
      return all || !v || ['PENDING', 'PROCESSING', 'AWAITING_PAYMENT', 'REFUND_PENDING'].indexOf(v.state) !== -1;
    }).map(function (e) { return e.id; });
    if (all) UI.toast('Refreshing statuses…');
    return (all ? Promise.all([loadAll(ids), loadSaved()]) : loadAll(ids)).then(function () { render(); });
  }

  render(true);
  refresh(false);
  loadSaved().then(function () { render(); });
  setInterval(function () { if (!document.hidden) refresh(false); }, 20000);
})();
