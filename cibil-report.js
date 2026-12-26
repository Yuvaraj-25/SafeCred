/* SafeCred credit report: on-screen view, download and share links (used by cibil-score.html and orders.html).
   Only real bureau data is shown: the score of each report (CRIF, TransUnion, or both), and "Download PDF" opens the
   bureau's own PDF (one button per report). An order without a bureau report (keys not set) shows that our team will
   send the report. failInfo() turns the reason a report could not be made into plain words for the customer.
   The bureau's PDF link only works for about 10 minutes: the server sends it with the seconds left (linkExpiresIn,
   counted on the server), the screen shows a countdown and removes the Download buttons when the time is up.
   "Download PDF" fetches the PDF through our own server (/api/cibil/status with pdf:true, the order's token on this device) and
   saves it as a file; WhatsApp and Email share the PDF file itself where the device can (phones), otherwise they open
   as before and the PDF is saved so it can be attached. If our server cannot send it, the bureau's link opens. */
(function () {
  'use strict';

  var BUREAUS = {
    crif: { name: 'CRIF High Mark', label: 'CRIF CIBIL' },
    transunion: { name: 'TransUnion CIBIL', label: 'TransUnion CIBIL' },
    both: { name: 'CRIF + TransUnion', label: 'CRIF and TransUnion CIBIL' }
  };
  var BANDS = [
    { min: 750, label: 'Excellent', color: '#16a34a', bg: '#e6f7ec' },
    { min: 650, label: 'Good', color: '#65a30d', bg: '#f0f9e0' },
    { min: 550, label: 'Fair', color: '#ea580c', bg: '#fff0e6' },
    { min: 0, label: 'Poor', color: '#dc2626', bg: '#fee2e2' }
  ];
  var HELP_EMAIL = 'safecred.in@gmail.com';

  function bandOf(score) { for (var i = 0; i < BANDS.length; i++) if (score >= BANDS[i].min) return BANDS[i]; return BANDS[3]; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtDate(d) { return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function fmtDateTime(d) { return fmtDate(d) + ', ' + d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }); }
  function maskPan(p) { p = String(p || ''); return p.length === 10 ? p.slice(0, 5) + '****' + p.slice(9) : p; }
  function maskPhone(p) { p = String(p || ''); return p.length === 10 ? '+91 ' + p.slice(0, 2) + '••••••' + p.slice(8) : p; }
  function safeLink(s) { return typeof s === 'string' && /^https:\/\/[^\s"'<>]+$/.test(s) ? s : null; }

  var LINK_FALLBACK_S = 580; // an older server that does not say how long the link has left

  function one(r, loadedAt) {
    if (!r || typeof r !== 'object' || r.sample !== false || (r.bureau !== 'crif' && r.bureau !== 'transunion')) return null;
    var score = typeof r.score === 'number' && r.score >= 300 && r.score <= 900 ? Math.round(r.score) : null;
    var link = safeLink(r.link), left = typeof r.linkExpiresIn === 'number' && r.linkExpiresIn > 0 ? Math.min(r.linkExpiresIn, 600) : LINK_FALLBACK_S;
    var expiresAt = link ? loadedAt + left * 1000 : 0;
    if (link && Date.now() >= expiresAt) link = null;
    return { key: r.bureau, label: BUREAUS[r.bureau].label, score: score, band: score === null ? null : bandOf(score), link: link, expiresAt: link ? expiresAt : 0,
      expired: !link && (r.linkExpired === true || expiresAt > 0) };
  }
  // the report a paid order can show: real bureau report(s), or "pending" (our team sends it)
  // o.loadedAt: when the order view arrived from the server (the countdown starts from there); o.loggedIn: whether the
  // order belongs to a logged-in account (its details are then saved in My Orders)
  function build(o) {
    var base = { pdfId: typeof o.pdfId === 'string' ? o.pdfId : '', reportId: 'CMR-' + (/^\d+$/.test(String(o.refId)) ? String(o.refId) : String(o.refId).replace(/^pay_/, '').replace(/[^A-Za-z0-9]/g, '')), refId: o.refId, orderId: o.orderId || '', name: o.name, pan: o.pan, phone: o.phone,
      amount: o.amount, method: o.method, paidAt: o.paidAt, bureau: o.bureau, label: (BUREAUS[o.bureau] || BUREAUS.crif).label, loggedIn: o.loggedIn === true };
    var s = o.served, reports = null, loadedAt = typeof o.loadedAt === 'number' ? o.loadedAt : Date.now();
    if (s && typeof s === 'object' && s.sample === false) {
      if (o.bureau === 'both' && s.bureau === 'both' && Array.isArray(s.reports)) {
        reports = s.reports.map(function (r) { return one(r, loadedAt); }).filter(Boolean);
        if (reports.length !== 2) reports = null;
      } else if (s.bureau === o.bureau) {
        var r = one(s, loadedAt);
        reports = r ? [r] : null;
      }
    }
    if (!reports) return Object.assign(base, { pending: true });
    return Object.assign(base, { real: true, reports: reports, link: reports.length === 1 ? reports[0].link : null });
  }

  /* ---------- why a report could not be made (code from the server, never shown raw) ---------- */
  function failInfo(fail, bureau) {
    var code = fail && typeof fail.code === 'string' ? fail.code : '';
    var detail = fail && typeof fail.detail === 'string' ? fail.detail.toLowerCase() : '';
    if (code === 'not_found') {
      var who = detail === 'transunion' ? 'TransUnion CIBIL' : detail === 'crif' ? 'CRIF' : bureau === 'transunion' ? 'TransUnion CIBIL' : bureau === 'crif' ? 'CRIF' : 'The credit bureau';
      return { title: 'No credit record found', text: who + ' has no credit record that matches these details.',
        tips: ['This is normal if you have never had a loan or a credit card.', 'Check that the name is exactly as on your PAN card, including any middle name.', 'Use the mobile number linked to your bank account or loans.'] };
    }
    if (code === 'invalid_input' || code === 'invalid_pan' || code === 'invalid_mobile' || code === 'name_incomplete') {
      var what = code === 'invalid_pan' || /pan/.test(detail) ? 'the PAN number'
        : code === 'invalid_mobile' || /mobile|phone/.test(detail) ? 'the mobile number'
          : code === 'name_incomplete' || /name/.test(detail) ? 'the name'
            : /gender/.test(detail) ? 'the gender' : 'the details entered';
      return { title: 'Details not accepted', text: 'The credit bureau did not accept ' + what + '.',
        tips: ['Check the name (as on your PAN card), PAN, mobile number and gender, then try again.'] };
    }
    if (code === 'auth' || code === 'not_configured') {
      return { title: 'Credit bureau connection problem', text: 'We could not connect to the credit bureau. This is a problem on our side, not with your details.',
        tips: ['Please try again a little later.'] };
    }
    if (code) {
      return { title: 'Credit bureau not responding', text: 'The credit bureau did not respond, even after several tries.',
        tips: ['Please try again a little later.'] };
    }
    return { title: 'We couldn’t generate your report', text: 'The credit bureau could not return your report.', tips: [] };
  }
  // "what you can do" for a failure, then the refund status line
  function failHtml(info, refundLine) {
    return (info.tips && info.tips.length ? '<div class="cmr-alert" role="note"><b>What you can do</b><ul>' + info.tips.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul></div>' : '') +
      (refundLine ? '<p class="cmr-refund">' + esc(refundLine) + '</p>' : '');
  }

  /* ---------- the 300-900 score dial (also shown empty, with a "?", before the customer buys) ---------- */
  var ARCS = [[0, 0.4167, '#e5484d', '#fbe1e1'], [0.4167, 0.5833, '#f08c2e', '#fdeadb'], [0.5833, 0.75, '#9bc53d', '#eef6dd'], [0.75, 1, '#12a150', '#dcf3e6']];
  function pt(t) { return (100 - 80 * Math.cos(Math.PI * t)).toFixed(2) + ' ' + (100 - 80 * Math.sin(Math.PI * t)).toFixed(2); }
  function dialHtml(score, band, opts) {
    opts = opts || {};
    var has = typeof score === 'number';
    var arcs = ARCS.map(function (a, i) {
      var t1 = a[0] + (i ? 0.006 : 0), t2 = a[1] - (i < 3 ? 0.006 : 0);
      return '<path d="M ' + pt(t1) + ' A 80 80 0 0 1 ' + pt(t2) + '" stroke="' + (has || opts.question ? a[2] : '#e2e8f0') + '"' + (opts.question ? ' stroke-opacity=".35"' : '') + '/>';
    }).join('');
    var t = has ? Math.max(0, Math.min(1, (score - 300) / 600)) : 0;
    var mark = has ? '<circle cx="' + pt(t).split(' ')[0] + '" cy="' + pt(t).split(' ')[1] + '" r="9" fill="#fff" stroke="#0a1f44" stroke-width="4"/>' : '';
    var num = has ? '<b style="color:' + band.color + '">' + score + '</b><span>out of 900</span>'
      : opts.question ? '<b class="is-q">?</b><span>300 to 900</span>' : '<b class="is-none">&ndash;</b><span>no score</span>';
    return '<div class="cmr-dial' + (opts.small ? ' is-small' : '') + '"><svg viewBox="0 0 200 112" aria-hidden="true" focusable="false"><g fill="none" stroke-width="14" stroke-linecap="butt">' + arcs + '</g>' + mark + '</svg>' +
      '<div class="cmr-dial-num">' + num + '</div><span class="cmr-dial-lo">300</span><span class="cmr-dial-hi">900</span></div>';
  }

  /* ---------- on-screen report ---------- */
  function sectionHtml(r, many) {
    var has = r.score !== null && r.score !== undefined;
    return '<section class="cmr-sec">' + dialHtml(has ? r.score : null, r.band) +
      '<div class="cmr-secinfo"><header><h4>' + esc(r.label) + '</h4>' + (has ? '<span class="cmr-band" style="color:' + r.band.color + ';background:' + r.band.bg + '">' + r.band.label + '</span>' : '') + '</header>' +
      (has ? '' : '<p class="cmr-enq">The bureau did not return a score for this PAN. This usually means there is not enough credit history yet.</p>') +
      '<p class="cmr-enq cmr-pdfhint">' + (r.link ? 'Use <b>' + (many ? 'Download ' + esc(r.key === 'crif' ? 'CRIF' : 'TransUnion') + ' PDF' : 'Download PDF') + '</b> above for your full report from the bureau. Download it now and save it on your device: the bureau’s link closes about 10 minutes after the report is made.'
        : r.expired ? 'The bureau’s PDF link for this report has expired. The score above stays saved with your order. For a copy of the full report, email us at ' + HELP_EMAIL + ' with your Order ID.'
          : 'Your full report PDF is not available from the bureau yet. Please contact us with your Order ID.') + '</p>' +
      '</div></section>';
  }
  function renderHTML(d) {
    var many = d.reports.length > 1;
    return '<div class="cmr">' +
      '<div class="cmr-top"><h3>Credit report</h3><span>Report ID ' + esc(d.reportId) + '</span><span>' + fmtDate(d.paidAt) + '</span></div>' +
      '<dl class="cmr-id"><div><dt>Name</dt><dd>' + esc(d.name) + '</dd></div><div><dt>PAN</dt><dd>' + esc(maskPan(d.pan)) + '</dd></div>' +
      '<div><dt>Mobile</dt><dd>' + esc(maskPhone(d.phone)) + '</dd></div><div><dt>Payment ID</dt><dd>' + esc(d.refId) + '</dd></div></dl>' +
      '<div class="cmr-secs' + (many ? ' is-many' : '') + '">' + d.reports.map(function (r) { return sectionHtml(r, many); }).join('') + '</div>' +
      '<p class="cmr-note">Scores range from 300 to 900. A higher score means a stronger credit profile. Check-ups like this one are soft enquiries and do not affect your score.</p></div>';
  }
  function pendingHtml(d) {
    return '<div class="cmr-wait" role="status"><b>Your ' + esc(d.label) + ' report is on its way</b>' +
      '<span>Our team is preparing your report and will send it to you. For any question, email us at <a href="mailto:' + HELP_EMAIL + '">' + HELP_EMAIL + '</a> with your Payment ID ' + esc(d.refId) + '.</span></div>';
  }

  /* ---------- the PDF as a file: fetched once through our server, kept in memory while the page is open ---------- */
  var files = {}, ready = {}, direct = {};
  function fileKey(d, i) { return d.pdfId + ':' + i; }
  function fileName(r) { return 'SafeCred-' + (r.key === 'transunion' ? 'TransUnion' : 'CRIF') + '-CIBIL-Report.pdf'; }
  function canFetch(d) { return !!(d.pdfId && window.CMPay && typeof window.CMPay.pdf === 'function' && window.URL && URL.createObjectURL); }
  function getFile(d, i) {
    var k = fileKey(d, i);
    if (ready[k]) return Promise.resolve(ready[k]);
    if (!files[k]) {
      files[k] = window.CMPay.pdf(d.pdfId, i).then(function (b) {
        if (!b || !b.size) throw new Error('empty');
        ready[k] = b; return b;
      }, function (e) { delete files[k]; throw e; });
    }
    return files[k];
  }
  function saveFile(blob, name) {
    var url = URL.createObjectURL(blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' }));
    var a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.parentNode.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  function openLink(link) {
    var w = window.open(link, '_blank');
    if (w) { try { w.opener = null; } catch (e) { /* ignore */ } }
    return !!w;
  }
  // the button shows "Preparing PDF…" while the file comes
  function busy(btn, on) {
    if (!btn) return;
    var t = btn.querySelector('span');
    if (on) { btn._cmrWas = t ? t.textContent : btn.innerHTML; if (t) t.textContent = 'Preparing PDF…'; else btn.textContent = 'Preparing PDF…'; btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
    else { if (btn._cmrWas != null) { if (t) t.textContent = btn._cmrWas; else btn.innerHTML = btn._cmrWas; } btn.disabled = false; btn.removeAttribute('aria-busy'); }
  }

  // saves the bureau's PDF on the device (report i, default the first one that has a link); false when there is none.
  // If our server cannot send the file, the bureau's link opens as before.
  function download(d, i, btn) {
    if (!d || !d.real) return false;
    if (typeof i !== 'number') { i = -1; d.reports.some(function (x, j) { if (x.link) { i = j; return true; } return false; }); }
    var r = d.reports[i];
    if (!r || !r.link || Date.now() >= r.expiresAt) return false;
    if (!canFetch(d) || direct[fileKey(d, i)]) { openLink(r.link); return true; }
    if (btn && btn.disabled) return true;
    busy(btn, true);
    getFile(d, i).then(function (b) { busy(btn, false); saveFile(b, fileName(r)); }, function () {
      busy(btn, false);
      direct[fileKey(d, i)] = true; // from now on this report's button opens the bureau's link straight away
      if (Date.now() < r.expiresAt) openLink(r.link);
    });
    return true;
  }
  // the device can share a PDF file (most phones): WhatsApp and Email then send the file itself
  function canShareFiles() {
    try { return !!(navigator.share && navigator.canShare && window.File && navigator.canShare({ files: [new File(['%PDF-'], 'report.pdf', { type: 'application/pdf' })] })); } catch (e) { return false; }
  }

  /* ---------- share (score only, never the report link) ---------- */
  function summary(d) {
    return ['SafeCred credit report', 'Report ID: ' + d.reportId].concat(d.reports.map(function (r) {
      return r.label + ' score: ' + (r.score === null ? 'not available' : r.score + ' (' + r.band.label + ')');
    }), ['Payment ID: ' + d.refId + ' - Paid Rs.' + d.amount]).join('\n');
  }

  /* ---------- a report saved in the account (My Orders): the score only, the PDF link is never stored ---------- */
  function savedHtml(o) {
    var keys = o.bureau === 'both' ? ['crif', 'transunion'] : [o.bureau];
    var has = o.scores && typeof o.scores === 'object';
    var rs = keys.filter(function (k) { return BUREAUS[k] && k !== 'both'; }).map(function (k) {
      var n = has ? o.scores[k] : null;
      var sc = typeof n === 'number' && n >= 300 && n <= 900 ? Math.round(n) : null;
      return { key: k, label: BUREAUS[k].label, score: sc, band: sc === null ? null : bandOf(sc), link: null, expired: true };
    });
    var head = '<div class="cmr-pdf is-done" role="note"><b>The PDF link has expired</b><span>The bureau’s PDF can only be downloaded for about 10 minutes after the report is made. For a copy of the full report, email us at <a href="mailto:' + HELP_EMAIL + '">' + HELP_EMAIL + '</a> with your Order ID.</span></div>';
    if (!has) return '<div class="cmr">' + head + '<p class="cmr-enq">The score of this order is not saved in your account.</p></div>';
    return '<div class="cmr">' + head + rs.map(function (r) { return sectionHtml(r, rs.length > 1); }).join('') +
      '<p class="cmr-note">Scores range from 300 to 900. A higher score means a stronger credit profile. Check-ups like this one are soft enquiries and do not affect your score.</p></div>';
  }

  /* ---------- the PDF window: countdown while the bureau's link works, then a note ---------- */
  function mmss(ms) { var t = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(t / 60) + ':' + ('0' + (t % 60)).slice(-2); }
  function live(d) { return d.reports.filter(function (r) { return r.link; }); }
  function accountLine(d, expired) {
    if (d.loggedIn) return '<span class="cmr-pdf-acct">Your order details and score are saved in <a href="orders.html">My Orders</a>.' + (expired ? '' : ' The PDF itself can only be downloaded until the timer ends.') + '</span>';
    return '<span class="cmr-pdf-guest"><b>You are not logged in.</b> ' + (expired
      ? 'This report was not saved to an account. Only this browser keeps the order details, for 30 days.'
      : 'This report is not saved to an account on our website. If you do not download the PDF before the timer ends, it cannot be recovered from this website.') + '</span>';
  }
  function pdfNoteHtml(d) {
    var on = live(d);
    if (on.length) {
      var first = Math.min.apply(null, on.map(function (r) { return r.expiresAt; }));
      return '<div class="cmr-pdf is-live" role="status"><b>Download your PDF now</b>' +
        '<span>The bureau’s PDF link works for a short time only. It closes in <b class="cmr-left" data-cmr-left>' + mmss(first - Date.now()) + '</b> and cannot be reopened.</span>' +
        accountLine(d, false) + '</div>';
    }
    if (d.reports.some(function (r) { return r.expired; })) {
      return '<div class="cmr-pdf is-done" role="status"><b>The PDF link has expired</b>' +
        '<span>The bureau’s PDF can only be downloaded for about 10 minutes after the report is made. Your score and order details are shown here. For a copy of the full report, email us at <a href="mailto:' + HELP_EMAIL + '">' + HELP_EMAIL + '</a> with your Order ID.</span>' +
        accountLine(d, true) + '</div>';
    }
    return '';
  }

  /* ---------- wiring ---------- */
  // opts.open: show the report straight away (the wide desktop success screen has room for it)
  function mount(root, d, opts) {
    function q(k) { return root.querySelector('[data-cmr="' + k + '"]'); }
    var view = q('view'), dl = q('download'), wa = q('wa'), mail = q('mail'), panel = q('panel');
    if (!view || !panel) return;
    var box = view.closest('.cmr-actions') || panel.parentNode;
    if (d.pending) { // no bureau report yet: no view, download or share
      box.innerHTML = pendingHtml(d);
      return;
    }
    var label = view.querySelector('[data-cmr-label]');
    var note = document.createElement('div');
    note.setAttribute('data-cmr-pdf', '');
    box.insertBefore(note, box.firstChild);
    function setOpen(open) {
      panel.hidden = !open;
      panel.innerHTML = open ? renderHTML(d) : '';
      view.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (label) label.textContent = open ? 'Hide report' : 'View report';
    }
    setOpen(!!(opts && opts.open));
    view.onclick = function () {
      var open = panel.hidden; setOpen(open);
      if (open) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    var btns = [];
    if (dl) {
      var wire = function (btn, i) {
        btns[i] = btn;
        if (d.reports[i].link) btn.onclick = function () { if (!download(d, i, btn)) tick(); };
        else if (d.reports[i].expired) btn.hidden = true;
        else { btn.disabled = true; btn.title = 'The bureau has not sent the PDF yet'; }
      };
      if (d.reports.length > 1) { // "both": one Download button per report, side by side at the top
        var relabel = function (btn, txt) { var t = btn.querySelector('span'); if (t) t.textContent = txt; btn.setAttribute('aria-label', 'Download ' + txt); };
        var dl2 = dl.cloneNode(true);
        dl2.setAttribute('data-cmr', 'download2');
        dl.parentNode.insertBefore(dl2, dl.nextSibling);
        relabel(dl, 'CRIF PDF'); relabel(dl2, 'TransUnion PDF');
        wire(dl, 0); wire(dl2, 1);
        dl.parentNode.classList.add('is-3');
      } else wire(dl, 0);
    }
    // every second: update the countdown; when a link's time is up, remove its button and say so
    var row = dl && dl.parentNode, timer = null;
    function layout() {
      if (!row) return;
      var shown = btns.filter(function (b) { return b && !b.hidden; }).length;
      row.classList.toggle('is-3', shown === 2);
      row.classList.toggle('is-1', shown === 0);
    }
    function tick() {
      if (!document.body.contains(root)) { clearInterval(timer); return; }
      var now = Date.now(), changed = false;
      d.reports.forEach(function (r, i) {
        if (r.link && now >= r.expiresAt) { r.link = null; r.expiresAt = 0; r.expired = true; changed = true; if (btns[i]) btns[i].hidden = true; }
      });
      d.link = d.reports.length === 1 ? d.reports[0].link : null;
      var left = note.querySelector('[data-cmr-left]');
      if (changed || !left) {
        note.innerHTML = pdfNoteHtml(d);
        layout();
        if (changed && !panel.hidden) panel.innerHTML = renderHTML(d);
      } else {
        var on = live(d);
        left.textContent = mmss(Math.min.apply(null, on.map(function (r) { return r.expiresAt; })) - now);
      }
      if (!live(d).length) clearInterval(timer);
    }
    note.innerHTML = pdfNoteHtml(d);
    layout();
    if (live(d).length) timer = setInterval(tick, 1000);
    var text = summary(d);
    if (wa) wa.href = 'https://wa.me/?text=' + encodeURIComponent(text);
    if (mail) mail.href = 'mailto:?subject=' + encodeURIComponent('My credit report - ' + d.reportId) + '&body=' + encodeURIComponent(text + '\n\n(Attach the PDF you downloaded for the full report.)');
    if (!canFetch(d)) return;
    // share the PDF file itself: the reports whose file is here or whose link still works
    var shareRow = (wa || mail) && (wa || mail).parentNode, hint = null;
    var fileShare = canShareFiles();
    function say(msg) {
      if (!shareRow) return;
      if (!hint) { hint = document.createElement('p'); hint.className = 'cmr-share-note'; hint.setAttribute('role', 'status'); shareRow.appendChild(hint); }
      hint.textContent = msg;
    }
    function withFile() {
      var out = [];
      d.reports.forEach(function (r, i) { if (ready[fileKey(d, i)] || (r.link && Date.now() < r.expiresAt)) out.push(i); });
      return out;
    }
    function filesOf(idx) {
      return idx.map(function (i) { return new File([ready[fileKey(d, i)]], fileName(d.reports[i]), { type: 'application/pdf' }); });
    }
    function shareNow(idx, a) {
      var fl = filesOf(idx);
      if (!navigator.canShare({ files: fl })) return false;
      navigator.share({ files: fl, title: 'My credit report - ' + d.reportId, text: text }).then(function () { say(''); }, function (err) {
        if (err && err.name === 'AbortError') return; // closed the share sheet
        if (err && err.name === 'NotAllowedError') { say('Your PDF is ready. Tap ' + (a === wa ? 'WhatsApp' : 'Email') + ' again to send it.'); return; }
        say('Your phone could not share the file. Use Download PDF, then attach it.');
      });
      return true;
    }
    // the phone cannot share these files after all: open the app with the text and save the PDF to attach
    function fallback(a, idx) {
      idx.forEach(function (i) { if (ready[fileKey(d, i)]) saveFile(ready[fileKey(d, i)], fileName(d.reports[i])); });
      say('The PDF is saved on your device. Attach it in ' + (a === wa ? 'WhatsApp' : 'your email') + '.');
      if (a === mail) location.href = a.href; else openLink(a.href);
    }
    function onShare(e) {
      var a = this, idx = withFile();
      if (!idx.length) return; // no PDF any more: the text-only message, as before
      if (fileShare) {
        e.preventDefault();
        if (idx.every(function (i) { return ready[fileKey(d, i)]; })) { if (!shareNow(idx, a)) fallback(a, idx); return; }
        say('Preparing your PDF…');
        Promise.all(idx.map(function (i) { return getFile(d, i); })).then(function () {
          say('');
          if (!shareNow(idx, a)) fallback(a, idx);
        }, function () { say('The PDF could not be prepared. Use Download PDF above, then attach it.'); });
        return;
      }
      // a computer: WhatsApp or the email app opens as before, and the PDF is saved on the device to attach there
      Promise.all(idx.map(function (i) { return getFile(d, i).then(function (b) { saveFile(b, fileName(d.reports[i])); }); })).then(function () {
        say('The PDF is saved on your device (Downloads). Attach it in ' + (a === wa ? 'WhatsApp' : 'your email') + '.');
      }, function () { say('The PDF could not be saved. Use Download PDF above, then attach it.'); });
    }
    if (wa) wa.onclick = onShare;
    if (mail) mail.onclick = onShare;
    // on a phone, get the file ready now: a share sheet must open straight from the tap
    if (fileShare) live(d).forEach(function (r) { getFile(d, d.reports.indexOf(r)).catch(function () { /* tried again on tap */ }); });
  }

  var css = '' +
    '.cmr-wait{display:flex;flex-direction:column;gap:4px;padding:14px 16px;border-radius:14px;background:#eff6ff;border:1px solid #c9d9fb;color:#0b2b5e;font-size:13.5px;line-height:1.5;text-align:left}' +
    '.cmr-wait b{font-size:15px}.cmr-wait span{color:#334155}.cmr-wait a{color:#1d4ed8;font-weight:700}' +
    '.cmr-alert{display:flex;flex-direction:column;gap:4px;margin:0 0 14px;padding:14px 16px;border-radius:14px;background:#fff7ed;border:1px solid #fed7aa;color:#7c2d12;font-size:13.5px;line-height:1.5;text-align:left}' +
    '.cmr-alert b{font-size:15px;color:#9a3412}.cmr-alert ul{margin:6px 0 0;padding-left:18px;list-style:disc}.cmr-alert li{margin:2px 0}' +
    '.cmr-refund{margin:0 0 6px;padding:12px 14px;border-radius:12px;background:#eff6ff;border:1px solid #c9d9fb;color:#0b2b5e;font-size:13.5px;font-weight:600;line-height:1.5;text-align:left}' +
    '.cmr-actions{display:flex;flex-direction:column;gap:12px;margin:0 0 16px;text-align:left}' +
    '.cmr-act-row{display:grid;grid-template-columns:1fr 1fr;gap:10px}' +
    '.cmr-act-row.is-3>[data-cmr="view"]{grid-column:1/-1}' +
    '.cmr-act-row.is-1{grid-template-columns:1fr}.cmr-act-row [hidden]{display:none}' +
    '.cmr-pdf{display:flex;flex-direction:column;gap:5px;padding:13px 15px;border-radius:14px;font-size:13.5px;line-height:1.5;text-align:left}' +
    '.cmr-pdf>b{font-size:15px}.cmr-pdf a{color:#1d4ed8;font-weight:700}' +
    '.cmr-pdf.is-live{background:#fffbeb;border:1.5px solid #fcd34d;color:#78350f}.cmr-pdf.is-live>b{color:#92400e}' +
    '.cmr-pdf.is-done{background:#f1f5f9;border:1px solid #cbd5e1;color:#334155}.cmr-pdf.is-done>b{color:#0f172a}' +
    '.cmr-left{display:inline-block;min-width:44px;padding:0 6px;border-radius:6px;background:#fde68a;color:#78350f;font-variant-numeric:tabular-nums;text-align:center}' +
    '.cmr-pdf-guest{margin-top:2px;padding:8px 10px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d}.cmr-pdf-guest b{color:#991b1b}' +
    '.cmr-pdf-acct{color:#334155}' +
    '.cmr-btn{display:flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 12px;border-radius:12px;border:1.5px solid #cfdcf2;background:#fff;color:#0b2b5e;font:inherit;font-size:14.5px;font-weight:700;cursor:pointer;transition:all .18s ease}' +
    '.cmr-btn:hover{border-color:#93c5fd;background:#f8fbff;transform:translateY(-1px)}' +
    '.cmr-btn.is-primary{background:#0b2b5e;border-color:transparent;color:#fff;box-shadow:0 10px 22px -14px rgba(11,43,94,.7)}' +
    '.cmr-btn.is-primary:hover{background:#123a7a}' +
    '.cmr-share{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap}' +
    '.cmr-share>span{font-size:12.5px;font-weight:600;color:#64748b}' +
    '.cmr-link{display:inline-flex;align-items:center;gap:7px;min-height:42px;padding:0 16px;border-radius:999px;font-size:13.5px;font-weight:700;text-decoration:none;border:1.5px solid transparent;transition:filter .18s}' +
    '.cmr-link:hover{filter:brightness(.96)}' +
    '.cmr-link.is-wa{background:#e8f9ee;color:#15803d;border-color:#bbf0cd}' +
    '.cmr-link.is-mail{background:#e8efff;color:#1d4ed8;border-color:#c9d9fb}' +
    '.cmr-share-note{flex-basis:100%;margin:0;font-size:12.5px;line-height:1.45;color:#334155;text-align:center}.cmr-share-note:empty{display:none}' +
    '.cmr-panel{border:1.5px solid #e2e8f0;border-radius:14px;background:#fff;overflow:hidden}' +
    '.cmr-panel[hidden]{display:none}' +
    '.cmr{padding:16px;font-size:13px;color:#0f172a}' +
    '.cmr-top{display:flex;flex-direction:column;gap:2px;margin-bottom:12px}' +
    '.cmr-top h3{margin:0;font-size:18px;font-weight:800;color:#0b2b5e}' +
    '.cmr-top span{font-size:12px;color:#64748b}.cmr-top{flex-direction:row;flex-wrap:wrap;align-items:baseline;column-gap:14px}.cmr-top h3{width:100%}' +
    '.cmr-id{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px;margin:0 0 16px;padding:12px;border-radius:12px;background:#f8fafc;border:1px solid #e8eef6}' +
    '.cmr-id dt{font-size:11.5px;font-weight:500;color:#64748b}' +
    '.cmr-id dd{margin:2px 0 0;font-size:13.5px;font-weight:700;word-break:break-word}' +
    '.cmr-sec{display:flex;flex-direction:column;align-items:center;gap:6px;padding:16px 0;border-top:1px solid #e8eef6}' +
    '.cmr-secinfo{width:100%}' +
    '.cmr-dial{position:relative;width:100%;max-width:236px;margin:0 auto}' +
    '.cmr-dial svg{display:block;width:100%;height:auto}' +
    '.cmr-dial-num{position:absolute;left:0;right:0;bottom:4px;display:flex;flex-direction:column;align-items:center;line-height:1}' +
    '.cmr-dial-num b{font-size:46px;font-weight:700;letter-spacing:-.03em;color:#0a1f44}.cmr-dial-num b.is-q{color:#0b2b5e}.cmr-dial-num b.is-none{color:#94a3b8}' +
    '.cmr-dial-num span{margin-top:4px;font-size:12px;color:#64748b}' +
    '.cmr-dial-lo,.cmr-dial-hi{position:absolute;bottom:-14px;font-size:11px;color:#94a3b8}.cmr-dial-lo{left:6%}.cmr-dial-hi{right:6%}' +
    '.cmr-dial.is-small{max-width:180px}.cmr-dial.is-small .cmr-dial-num b{font-size:36px}' +
    '.cmr-sec header{display:flex;align-items:center;justify-content:center;gap:10px;margin-top:14px}' +
    '.cmr-sec h4{margin:0;font-size:16px;font-weight:800;color:#0b2b5e}' +
    '.cmr-band{padding:3px 12px;border-radius:999px;font-size:12px;font-weight:800}' +
    '.cmr-enq{margin:10px 0 0;font-size:12.5px;line-height:1.5;color:#475569;text-align:center}' +
    '.cmr-note{margin:6px 0 0;padding-top:12px;border-top:1px solid #e8eef6;font-size:11.5px;line-height:1.5;color:#64748b}' +
    '@media(min-width:560px){.cmr-id{grid-template-columns:repeat(4,1fr)}}' +
    /* desktop success screen: scores first and large, then the PDF box beside its buttons, then sharing */
    '@media(min-width:1000px){' +
      '.cms-card.is-wide .cmr-actions{display:grid;grid-template-columns:minmax(0,1fr) 250px;grid-template-areas:"panel panel" "pdf btns" "share btns";gap:12px 20px;align-items:start;margin:0}' +
      '.cms-card.is-wide .cmr-panel{grid-area:panel;border:1px solid #dce4f0;border-radius:16px}' +
      '.cms-card.is-wide [data-cmr-pdf]{grid-area:pdf}.cms-card.is-wide [data-cmr-pdf]:empty{display:none}' +
      '.cms-card.is-wide .cmr-act-row{grid-area:btns;display:flex;flex-direction:column;gap:10px}' +
      '.cms-card.is-wide .cmr-act-row [data-cmr="view"],.cms-card.is-wide .cmr-act-row.is-1{display:none}' +
      '.cms-card.is-wide .cmr-act-row .cmr-btn{width:100%}' +
      '.cms-card.is-wide .cmr-share{grid-area:share;justify-content:flex-start;gap:8px}.cms-card.is-wide .cmr-link{min-height:38px;padding:0 12px}' +
      '.cms-card.is-wide .cmr{padding:18px 24px 16px}.cms-card.is-wide .cmr-top,.cms-card.is-wide .cmr-pdfhint{display:none}' +
      '.cms-card.is-wide .cmr-id{display:none}.cms-card.is-wide .cmr-sec{border-top:0}.cms-card.is-wide .cmr-note{border-top:1px solid #e8eef6}' +
      '.cms-card.is-wide .cmr-secs.is-many{display:grid;grid-template-columns:1fr 1fr}' +
      '.cms-card.is-wide .cmr-secs.is-many .cmr-sec+.cmr-sec{border-left:1px solid #e8eef6}' +
      '.cms-card.is-wide .cmr-sec{flex-direction:row;justify-content:center;gap:22px;padding:18px 12px 20px}' +
      '.cms-card.is-wide .cmr-sec .cmr-dial{width:220px;flex:none;margin:0}' +
      '.cms-card.is-wide .cmr-secinfo{width:auto;min-width:130px}.cms-card.is-wide .cmr-sec header{flex-direction:column;align-items:flex-start;gap:8px;margin:0}' +
      '.cms-card.is-wide .cmr-sec h4{font-size:17px}.cms-card.is-wide .cmr-enq{text-align:left}' +
      '.cms-card.is-wide .cmr-note{margin:4px 0 0;padding-top:10px}' +
    '}' +
    '@media(min-width:1000px) and (max-height:820px){.cms-card.is-wide .cmr>.cmr-note{display:none}.cms-card.is-wide .cmr-sec{padding:12px 12px 16px}.cms-card.is-wide .cmr-sec .cmr-dial{width:188px}.cms-card.is-wide .cmr-dial-num b{font-size:40px}}' +
    '@media(min-width:1000px) and (max-height:700px){.cms-card.is-wide .cmr-sec{padding:6px 12px 12px}.cms-card.is-wide .cmr-sec .cmr-dial{width:160px}.cms-card.is-wide .cmr-dial-num b{font-size:34px}.cms-card.is-wide .cmr-pdf{padding:9px 12px;font-size:13px}.cms-card.is-wide .cmr-actions{gap:10px 18px}}';
  var st = document.createElement('style'); st.id = 'cmr-styles'; st.textContent = css; document.head.appendChild(st);

  window.CMReport = { dial: dialHtml, build: build, mount: mount, fmtDateTime: fmtDateTime, render: renderHTML, savedHtml: savedHtml, download: download, failInfo: failInfo, failHtml: failHtml };
})();
