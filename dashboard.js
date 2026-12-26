/* Agent dashboard (dashboard.html): overview, clients, CIBIL & EMI tools and settings.
   Client files live in this browser only - see raven-app.js. Each client can be sent to the CIBIL page
   (cibil-score.html?client=<id>), which fills in their details. */
(function () {
  var App = window.RavenApp, UI = window.RavenUI;
  var me = App && App.guard('agent');
  if (!me || !UI) return;
  var esc = App.esc, ic = UI.icon;
  var $ = function (id) { return document.getElementById(id); };

  var AGENT_TYPE = { dsa: 'DSA / Agent', ifa: 'Independent Financial Advisor', bank: 'Agent', posp: 'Agent', ca: 'CA / Tax Consultant', broker: 'Agent', other: 'Agent' };
  var EXP = { lt1: 'Less than 1 year', '1to3': '1–3 years', '3to5': '3–5 years', gt5: '5+ years' };
  var LANG = { en: 'English', mr: 'मराठी', hi: 'हिंदी' };
  var state = { q: '', sort: 'recent' };
  var prof = me.profile || {};
  var first = (prof.fullName || me.username).split(' ')[0];

  /* ---------- helpers ---------- */
  function iso(d) { d = new Date(d); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); }
  function today() { return iso(new Date()); }
  function added(c) { return c.createdAt ? new Date(c.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; }
  function cibilLink(c) { return 'cibil-score.html?client=' + encodeURIComponent(c.id); }
  function mob(c) { return (c.mobile || '').replace(/\D/g, ''); }
  function log(c, text) { c.activity = [{ at: new Date().toISOString(), text: text }].concat(c.activity || []).slice(0, 40); }
  function save(c, text) { if (text) log(c, text); return App.saveClient(c); }
  function contactBtns(c, sm) {
    var m = mob(c), k = sm ? ' is-sm' : '';
    if (!m) return '';
    return '<a class="ap-btn is-icon' + k + '" href="tel:+91' + m + '" aria-label="Call ' + esc(c.name) + '" data-tip="Call" data-stop>' + ic('phone', 17) + '</a>' +
      '<a class="ap-btn is-icon ap-wa' + k + '" href="https://wa.me/91' + m + '" target="_blank" rel="noopener" aria-label="WhatsApp ' + esc(c.name) + '" data-tip="WhatsApp" data-stop>' + ic('chat', 17) + '</a>';
  }
  function cibilBtn(c, cls) { return '<a class="ap-btn is-primary' + (cls || '') + '" href="' + cibilLink(c) + '" data-stop>' + ic('sparkle', 16) + 'Check CIBIL</a>'; }
  function emptyState(i, h, p, add) {
    return '<div class="ap-card ap-empty"><span class="art">' + ic(i, 28) + '</span><h3>' + h + '</h3><p>' + p + '</p>' + (add ? '<button type="button" class="ap-btn is-primary" data-add>' + ic('plus', 18) + 'Add your first client</button>' : '') + '</div>';
  }

  /* ---------- shell ---------- */
  $('me-avatar').innerHTML = UI.meAvatar(me, 'is-sm');
  $('me-name').textContent = prof.fullName || me.username;
  $('me-role').textContent = AGENT_TYPE[prof.agentType] || 'Agent';
  $('top-me').innerHTML = UI.meAvatar(me, 'is-sm');
  $('top-me').classList.remove('is-icon');
  $('top-me').style.cssText = 'width:42px;padding:0;border:0;background:none';
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-add],[data-logout]');
    if (!t) return;
    if (t.hasAttribute('data-add')) openForm(null);
    else { App.logout().then(function () { location.href = 'index.html'; }); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); ($('g-search').offsetParent ? $('g-search') : $('cl-q')).focus(); }
  });
  $('g-search').addEventListener('input', function () {
    state.q = this.value; $('cl-q').value = this.value;
    if (location.hash !== '#clients') location.hash = 'clients'; else renderClients();
  });

  /* ---------- overview ---------- */
  var kpiAnimated = false;
  function renderOverview(animate) {
    var list = App.clients(), h = new Date().getHours();
    var thisMonth = new Date().toISOString().slice(0, 7);
    var newThisMonth = list.filter(function (c) { return (c.createdAt || '').slice(0, 7) === thisMonth; }).length;
    var withMobile = list.filter(function (c) { return mob(c).length >= 10; }).length;
    $('ov-h').textContent = (h < 12 ? 'Good morning, ' : h < 17 ? 'Good afternoon, ' : 'Good evening, ') + first;
    $('ov-sub').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }) + ' · ' +
      (list.length ? list.length + ' client' + (list.length === 1 ? '' : 's') + ' in your book' : 'add your first client to check their CIBIL score');
    var v = me.verification === 'verified';
    $('ov-badge').className = 'ap-dpill ' + (v ? 'is-ok' : 'is-warn');
    $('ov-badge').textContent = v ? 'Verified agent' : 'Verification pending';

    var tiles = [
      ['Clients', 'users', list.length, newThisMonth ? '+' + newThisMonth + ' new this month' : 'in this browser', newThisMonth ? '' : 'is-mute'],
      ['Added this month', 'calendar', newThisMonth, 'since the 1st', 'is-mute'],
      ['With mobile number', 'phone', withMobile, 'ready to call or WhatsApp', 'is-mute'],
      ['With email', 'mail', list.filter(function (c) { return c.email; }).length, 'for sending reports', 'is-mute']
    ];
    $('ov-kpis').innerHTML = tiles.map(function (k, i) {
      return '<div class="ap-card ap-kpi"><div class="top"><p class="l">' + k[0] + '</p><span class="ic">' + ic(k[1], 16) + '</span></div>' +
        '<p class="v" data-kpi="' + i + '">' + k[2] + '</p><p class="s ' + k[4] + '">' + k[3] + '</p></div>';
    }).join('');
    if (animate) tiles.forEach(function (k, i) { UI.countUp(document.querySelector('[data-kpi="' + i + '"]'), k[2], function (n) { return String(Math.round(n)); }); });

    var recent = list.slice().sort(function (a, b) { return (a.createdAt || '') < (b.createdAt || '') ? 1 : -1; }).slice(0, 5);
    $('ov-recent').innerHTML = recent.length ? '<div class="ap-list">' + recent.map(function (c) {
      return '<div class="ap-li is-click" data-open="' + esc(c.id) + '" tabindex="0">' + UI.avatar(c.name, 'is-sm') + '<div class="tx"><strong>' + esc(c.name) + '</strong><small>' + esc([c.city, added(c)].filter(Boolean).join(' · ')) + '</small></div>' +
        '<div class="acts">' + cibilBtn(c, ' is-sm') + '</div></div>';
    }).join('') + '</div>' : '<div class="ap-empty-chart">' + ic('users', 26) + '<span>Clients you add show up here.</span></div>';
  }

  /* ---------- clients ---------- */
  $('cl-q').addEventListener('input', function () { state.q = this.value; $('g-search').value = this.value; renderClients(); });
  $('cl-sort').addEventListener('change', function () { state.sort = this.value; renderClients(); });

  function filtered() {
    var terms = state.q.toLowerCase().split(/\s+/).filter(Boolean);
    var list = App.clients().filter(function (c) {
      var hay = [c.name, c.mobile, c.city, c.email, c.notes].join(' ').toLowerCase();
      return terms.every(function (t) { return hay.indexOf(t) !== -1; });
    });
    list.sort(function (a, b) {
      if (state.sort === 'name') return a.name.localeCompare(b.name);
      return (a.updatedAt || '') < (b.updatedAt || '') ? 1 : -1;
    });
    return list;
  }
  function renderClients() {
    var all = App.clients(), list = filtered();
    $('cl-count').textContent = all.length ? 'Showing ' + list.length + ' of ' + all.length + ' clients' : 'Your client book';
    $('cl-rows').innerHTML = list.map(function (c, i) {
      return '<tr data-open="' + esc(c.id) + '" style="--i:' + Math.min(i, 12) + '" tabindex="0"><td><div class="nm">' + UI.avatar(c.name, 'is-sm') + '<div><strong>' + esc(c.name) + '</strong><small>' + esc([c.mobile, c.email].filter(Boolean).join(' · ')) + '</small></div></div></td>' +
        '<td>' + (c.city ? esc(c.city) : '<span class="ap-muted">–</span>') + '</td><td class="num">' + (added(c) || '–') + '</td>' +
        '<td><div class="acts">' + contactBtns(c, true) + cibilBtn(c, ' is-sm') + '</div></td></tr>';
    }).join('');
    $('cl-cards').innerHTML = list.map(function (c, i) {
      return '<article class="ap-card ap-ccard" data-open="' + esc(c.id) + '" style="--i:' + Math.min(i, 10) + '" tabindex="0"><div class="top">' + UI.avatar(c.name) + '<div class="tx"><strong>' + esc(c.name) + '</strong><small>' + esc([c.mobile, c.city].filter(Boolean).join(' · ')) + '</small></div></div>' +
        '<div class="bot">' + contactBtns(c) + cibilBtn(c) + '</div></article>';
    }).join('');
    var showEmpty = !list.length;
    document.querySelector('.ap-tablewrap').style.visibility = showEmpty ? 'hidden' : '';
    document.querySelector('.ap-tablewrap').style.height = showEmpty ? '0' : '';
    $('cl-empty').innerHTML = !all.length ? emptyState('users', 'No clients yet', 'Add a client with their basic details, then tap Check CIBIL to order their credit report with the details filled in.', true)
      : showEmpty ? emptyState('search', 'No clients match', 'Try another name or clear the search.', false) : '';
  }

  /* ---------- tools ---------- */
  function renderTools() {
    var sel = $('tl-client'), cur = sel.value, list = App.clients();
    sel.innerHTML = '<option value="">No client – for anyone</option>' + list.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>'; }).join('');
    if (cur && App.getClient(cur)) sel.value = cur;
    var c = sel.value && App.getClient(sel.value);
    $('tl-grid').innerHTML = UI.toolCard({ i: 0, href: c ? cibilLink(c) : 'cibil-score.html', icon: 'sparkle', title: 'Check CIBIL Score',
      text: 'Official CRIF or TransUnion CIBIL credit report, with the score and full report as a PDF.', badge: c ? 'For ' + c.name.split(' ')[0] : '', go: c ? 'Check for ' + c.name.split(' ')[0] : 'Check a score' }) +
      UI.toolCard({ i: 1, href: 'index.html#emi', icon: 'wallet', title: 'EMI Calculator', text: 'Monthly EMI, total interest and total payment for any amount, rate and tenure.', go: 'Calculate EMI' });
  }
  $('tl-client').addEventListener('change', renderTools);

  /* ---------- settings ---------- */
  function renderSettings() {
    $('st-prof').innerHTML = UI.meAvatar(me, 'is-lg') + '<div><h3>' + esc(prof.fullName || me.username) + '</h3><p>' + esc([AGENT_TYPE[prof.agentType], prof.firm].filter(Boolean).join(' · ')) + '</p>' +
      '<span class="ap-pill ' + (me.verification === 'verified' ? 'st-disbursed' : 'st-docs') + '" style="margin-top:.4rem">' + (me.verification === 'verified' ? 'Verified agent' : 'Verification pending') + '</span></div>';
    var kv = [['Username', me.username], ['Mobile', prof.mobile], ['Email', prof.email], ['Base city', prof.city], ['Areas served', prof.areas], ['Experience', EXP[prof.experience]], ['DSA / partner code', prof.code], ['Language', LANG[prof.language]]];
    $('st-kv').innerHTML = kv.filter(function (x) { return x[1]; }).map(function (x) { return '<div><small>' + x[0] + '</small><b>' + esc(x[1]) + '</b></div>'; }).join('');
    var ph = $('st-photo');
    if (!ph) { ph = document.createElement('div'); ph.id = 'st-photo'; $('st-prof').parentNode.insertBefore(ph, $('st-prof').nextSibling); }
    UI.photoField(ph, function () {
      me = App.current() || me;
      $('me-avatar').innerHTML = UI.meAvatar(me, 'is-sm'); $('top-me').innerHTML = UI.meAvatar(me, 'is-sm');
      $('st-prof').firstChild.outerHTML = UI.meAvatar(me, 'is-lg');
    });
  }
  function download(name, text, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  $('st-csv').addEventListener('click', function () {
    var cols = ['name', 'mobile', 'email', 'city', 'notes', 'createdAt', 'updatedAt'];
    var rows = [cols.join(',')].concat(App.clients().map(function (c) {
      return cols.map(function (k) {
        var v = String(c[k] == null ? '' : c[k]);
        if (/^[=+\-@]/.test(v)) v = "'" + v; // stop spreadsheets running it as a formula
        return '"' + v.replace(/"/g, '""') + '"';
      }).join(',');
    }));
    download('safecred-clients-' + today() + '.csv', '﻿' + rows.join('\n'), 'text/csv');
    UI.toast('Client list exported');
  });
  $('st-backup').addEventListener('click', function () {
    download('safecred-backup-' + today() + '.json', JSON.stringify({ app: 'raven', version: 1, clients: App.clients() }, null, 2), 'application/json');
    UI.toast('Backup downloaded');
  });
  /* a backup file can come from anywhere: keep only the fields and shapes the client form itself produces */
  function str(v, max) { return typeof v === 'string' ? v.slice(0, max) : ''; }
  function isoTime(v) { return typeof v === 'string' && !isNaN(Date.parse(v)) ? new Date(v).toISOString() : ''; }
  function cleanClient(c) {
    if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(c.id) || typeof c.name !== 'string' || !c.name.trim()) return null;
    return {
      id: c.id, name: str(c.name, 80), mobile: str(c.mobile, 20).replace(/[^\d+ ]/g, ''), email: str(c.email, 120), city: str(c.city, 60),
      product: 'other', status: 'new', notes: str(c.notes, 2000), createdAt: isoTime(c.createdAt), updatedAt: isoTime(c.updatedAt),
      activity: Array.isArray(c.activity) ? c.activity.slice(0, 40).filter(function (a) { return a && typeof a.text === 'string'; }).map(function (a) { return { at: isoTime(a.at), text: str(a.text, 300) }; }) : [],
      searches: {}
    };
  }
  $('st-restore').addEventListener('change', function () {
    var file = this.files[0], input = this;
    if (!file) return;
    var r = new FileReader();
    r.onload = function () {
      try {
        var data = JSON.parse(r.result);
        if (!data || data.app !== 'raven' || !Array.isArray(data.clients)) throw new Error('bad');
        var byId = {}, n = 0;
        App.clients().forEach(function (c) { byId[c.id] = c; });
        data.clients.forEach(function (raw) { var c = cleanClient(raw); if (!c) return; if (!byId[c.id]) n++; byId[c.id] = c; });
        App.saveClients(Object.keys(byId).map(function (k) { return byId[k]; }));
        UI.toast('Backup restored – ' + n + ' new client' + (n === 1 ? '' : 's'));
        renderAll();
      } catch (err) { UI.toast('That file is not a SafeCred backup'); }
      input.value = '';
    };
    r.readAsText(file);
  });

  /* ---------- client detail drawer ---------- */
  var openId = null;
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-stop]')) return;
    var o = e.target.closest('[data-open]');
    if (o) openClient(o.getAttribute('data-open'));
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var o = e.target.closest && e.target.closest('[data-open]');
    if (o && o === e.target) openClient(o.getAttribute('data-open'));
  });

  function openClient(id) {
    var c = App.getClient(id);
    if (!c) return;
    openId = id;
    var m = mob(c);
    var kv = [['Mobile', c.mobile], ['Email', c.email], ['City', c.city], ['Added', added(c)]];
    var body =
      '<div class="ap-prof">' + UI.avatar(c.name, 'is-lg') + '<div style="min-width:0"><h3>' + esc(c.name) + '</h3><p>' + esc(c.city || '') + '</p></div></div>' +
      '<div class="ap-quick">' + (m ? '<a href="tel:+91' + m + '">' + ic('phone') + 'Call</a><a href="https://wa.me/91' + m + '" target="_blank" rel="noopener" class="ap-wa">' + ic('chat') + 'WhatsApp</a>' : '') +
      (c.email ? '<a href="mailto:' + esc(c.email) + '">' + ic('mail') + 'Email</a>' : '<button type="button" data-edit="' + esc(c.id) + '">' + ic('edit') + 'Edit</button>') + '</div>' +
      '<a class="ap-btn is-primary" style="width:100%;height:48px" href="' + cibilLink(c) + '">' + ic('sparkle', 18) + 'Check CIBIL score</a>' +
      '<div class="ap-fsec" style="margin-top:1.4rem"><h3>Details</h3><div class="ap-kv">' + kv.filter(function (x) { return x[1]; }).map(function (x) { return '<div><small>' + x[0] + '</small><b>' + esc(x[1]) + '</b></div>'; }).join('') + '</div></div>' +
      (c.notes ? '<div class="ap-fsec"><h3>Notes</h3><p style="white-space:pre-line;font-size:.9rem;color:var(--ap-ink2)">' + esc(c.notes) + '</p></div>' : '');
    var foot = '<button type="button" class="ap-btn is-danger" data-del="' + esc(c.id) + '">' + ic('trash', 17) + 'Delete</button><button type="button" class="ap-btn is-dark" data-edit="' + esc(c.id) + '">' + ic('edit', 17) + 'Edit client</button>';
    var dr = UI.openDrawer({ title: 'Client', body: body, foot: foot, focus: '[data-dclose]', onClose: function () { openId = null; } });
    if (!dr._wired) {
      dr._wired = true;
      dr.addEventListener('click', function (e) {
        var b = e.target.closest('[data-edit],[data-del]');
        if (!b || !openId) return;
        if (b.hasAttribute('data-edit')) openForm(App.getClient(openId));
        else delClient(openId);
      });
    }
  }
  function delClient(id) {
    var c = App.getClient(id);
    if (!c || !confirm('Delete ' + c.name + ' from your client list?')) return;
    var copy = JSON.parse(JSON.stringify(c));
    App.deleteClient(id);
    UI.closeDrawer();
    renderAll();
    UI.toast(c.name + ' deleted', { label: 'Undo', run: function () { App.saveClient(copy); renderAll(); } });
  }

  /* ---------- add / edit form ---------- */
  function openForm(c) {
    var x = c || {};
    var body = '<form id="cf" novalidate>' +
      '<div class="ap-fsec"><h3>' + ic('user', 15) + 'Contact</h3><div class="ap-fgrid">' +
      f('name', 'Client name', '<input class="ap-input" name="name" autocomplete="off" placeholder="Full name as on PAN" value="' + esc(x.name || '') + '">', 'Please enter the client name.', true) +
      f('mobile', 'Mobile number', '<input class="ap-input" name="mobile" type="tel" inputmode="tel" maxlength="16" placeholder="10-digit mobile" value="' + esc(x.mobile || '') + '">', 'Enter a valid 10-digit mobile number.') +
      f('email', 'Email (optional)', '<input class="ap-input" name="email" type="email" placeholder="client@example.com" value="' + esc(x.email || '') + '">', 'Enter a valid email address.') +
      f('city', 'City', '<input class="ap-input" name="city" placeholder="e.g. Pune" value="' + esc(x.city || '') + '">') +
      '<div class="ap-field full"><label for="cf-notes">Notes</label><textarea id="cf-notes" class="ap-input" name="notes" rows="3" placeholder="Anything you want to remember about this client">' + esc(x.notes || '') + '</textarea></div>' +
      '<div class="ap-field full"><label class="ap-check"><input type="checkbox" name="consent"' + (c ? ' checked' : '') + '><span>The client has agreed to share these details with me.</span></label><p class="ap-err" data-for="consent">Please confirm the client’s consent.</p></div>' +
      '</div></div><button type="submit" hidden></button></form>';
    var foot = '<button type="button" class="ap-btn" data-dclose2>Cancel</button><button type="button" class="ap-btn is-primary" data-save>' + ic('check', 18) + (c ? 'Save changes' : 'Add client') + '</button>';
    var dr = UI.openDrawer({ title: c ? 'Edit ' + esc(c.name) : 'Add client', body: body, foot: foot, focus: '[name=name]', onClose: function () { openId = null; } });
    openId = null;
    var form = dr.querySelector('#cf');
    form.addEventListener('submit', function (e) { e.preventDefault(); submit(form, c); });
    dr.querySelector('[data-save]').onclick = function () { submit(form, c); };
    dr.querySelector('[data-dclose2]').onclick = UI.closeDrawer;
  }
  function f(name, label, input, err, full) {
    return '<div class="ap-field' + (full ? ' full' : '') + '"><label>' + label + '</label>' + input.replace('name="' + name + '"', 'name="' + name + '" aria-label="' + label + '"') + (err ? '<p class="ap-err" data-for="' + name + '">' + err + '</p>' : '') + '</div>';
  }
  function submit(form, c) {
    function val(k) { return form.querySelector('[name="' + k + '"]').value.trim(); }
    var mobile = val('mobile').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
    var checks = { name: val('name').length < 2, mobile: !/^[6-9]\d{9}$/.test(mobile), email: val('email') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val('email')), consent: !form.querySelector('[name="consent"]').checked };
    var bad = null;
    Object.keys(checks).forEach(function (k) {
      var el = form.querySelector('[name="' + k + '"]');
      form.querySelector('.ap-err[data-for="' + k + '"]').classList.toggle('is-on', !!checks[k]);
      if (el.classList.contains('ap-input')) el.classList.toggle('is-bad', !!checks[k]);
      if (checks[k] && !bad) bad = el;
    });
    if (bad) { bad.focus(); return; }
    var x = c ? App.getClient(c.id) : { searches: {}, product: 'other', status: 'new' };
    Object.assign(x, { name: val('name'), mobile: mobile, email: val('email'), city: val('city'), notes: val('notes') });
    x = save(x, c ? 'details updated' : 'added');
    UI.closeDrawer();
    renderAll();
    if (c) { UI.toast('Changes saved'); openClient(x.id); }
    else UI.toast(x.name + ' added', { label: 'Check CIBIL', run: function () { location.href = cibilLink(x); } });
  }

  /* ---------- wiring ---------- */
  function renderAll() { $('n-clients').textContent = App.clients().length; renderOverview(false); renderClients(); renderTools(); renderSettings(); }

  var pending = /^#c-/.test(location.hash) ? location.hash.slice(3) : null;
  if (pending) history.replaceState(null, '', location.pathname + '#clients');
  renderAll();
  UI.router('overview', function (view) {
    UI.hideTip();
    if (view === 'overview' && !kpiAnimated) { kpiAnimated = true; renderOverview(true); }
  });
  if (pending) setTimeout(function () { openClient(pending); }, 250);
  if (App.param('welcome')) {
    history.replaceState(null, '', location.pathname + location.hash);
    setTimeout(function () { UI.toast('Welcome to SafeCred, ' + first + '! Your agent dashboard is ready.'); }, 500);
  }
  // keep in sync if another tab changes the data
  window.addEventListener('storage', function (e) { if (e.key && e.key.indexOf('raven_clients_') === 0) renderAll(); });
})();
