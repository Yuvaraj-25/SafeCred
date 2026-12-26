/* Customer account (account.html): home with the CIBIL score and EMI tools, and the profile.
   Login and profile are kept by SafeCred - see raven-app.js. */
(function () {
  var App = window.RavenApp, UI = window.RavenUI;
  var me = App && App.guard('customer');
  if (!me || !UI) return;
  var esc = App.esc, ic = UI.icon, $ = function (id) { return document.getElementById(id); };
  var p = me.profile || {};
  var name = p.fullName || me.username, first = name.split(' ')[0];
  var LANG = { en: 'English', mr: 'मराठी', hi: 'हिंदी' };
  var EMP = { 'sal-bank': 'Salaried – Bank Salary', 'sal-cash': 'Salaried – Cash Salary', 'se-business': 'Self-Employed – Business', 'se-professional': 'Self-Employed – Professional', student: 'Student', retired: 'Retired / Pensioner', homemaker: 'Homemaker', other: 'Other' };

  /* shell */
  $('me-avatar').innerHTML = UI.meAvatar(me, 'is-sm');
  $('me-name').textContent = name;
  $('top-me').innerHTML = UI.meAvatar(me, 'is-sm');
  $('top-me').style.cssText = 'width:42px;padding:0;border:0;background:none';
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-logout]')) { App.logout().then(function () { location.href = 'index.html'; }); }
  });

  // phones hide the sidebar, so its "More" links live in a sheet opened from the tab bar
  var MORE = [['index.html#emi', 'wallet', 'EMI calculator', 'Work out a monthly EMI'],
    ['ask.html', 'chat', 'Ask a question', 'Questions about credit scores or EMIs'],
    ['contact.html', 'mail', 'Contact us', 'Help with your CIBIL report or payment']];
  $('tab-more').addEventListener('click', function () {
    UI.openDrawer({ title: 'More', focus: '.acx-more a', body: '<ul class="acx-more">' + MORE.map(function (m) {
      return '<li><a href="' + m[0] + '"><span class="acx-more-ic">' + ic(m[1], 20) + '</span><span class="acx-more-tx"><strong>' + m[2] + '</strong><small>' + m[3] + '</small></span>' + ic('arrow', 16) + '</a></li>';
    }).join('') + '</ul>' });
  });

  // the credit file: decorative papers for the two bureau reports and the EMI plan
  var SHEETS = [['CRIF report', 'CRIF'], ['Trans­Union CIBIL', 'CIBIL'], ['EMI plan', 'EMI']];
  function file(el) {
    el.innerHTML = '<ul class="acx-sheets acx-intro">' + SHEETS.map(function (s, i) {
      return '<li class="acx-sheet is-ready" style="--i:' + i + '"><span class="acx-sheet-name">' + s[0] + '</span><span class="acx-stamp">' + s[1] + '</span></li>';
    }).join('') + '</ul>';
  }

  function render() {
    var h = new Date().getHours();
    $('hm-date').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
    $('hm-h').textContent = (h < 12 ? 'Good morning, ' : h < 17 ? 'Good afternoon, ' : 'Good evening, ') + first;
    $('hm-tab').textContent = name;
    file($('hm-file'));
    $('hm-tools').innerHTML =
      UI.toolCard({ i: 0, href: 'cibil-score.html', icon: 'sparkle', title: 'Check CIBIL Score', text: 'Official CRIF or TransUnion CIBIL credit report, with your score and the full report as a PDF.', go: 'Check my score' }) +
      UI.toolCard({ i: 1, href: 'index.html#emi', icon: 'wallet', title: 'EMI Calculator', text: 'Monthly EMI, total interest and total payment for any amount, rate and tenure.', go: 'Calculate EMI' }) +
      UI.toolCard({ i: 2, href: 'orders.html', icon: 'listcheck', title: 'My Orders', text: 'Your CIBIL orders, scores and payment status, on any device.', go: 'See my orders' });

    $('pf-prof').innerHTML = UI.meAvatar(me, 'is-lg') + '<div><h2>' + esc(name) + '</h2><p>Signed in as ' + esc(me.username) + '</p></div>';
    var ph = $('pf-photo');
    if (!ph) { ph = document.createElement('div'); ph.id = 'pf-photo'; $('pf-prof').parentNode.insertBefore(ph, $('pf-prof').nextSibling); }
    UI.photoField(ph, function () {
      me = App.current() || me;
      $('me-avatar').innerHTML = UI.meAvatar(me, 'is-sm'); $('top-me').innerHTML = UI.meAvatar(me, 'is-sm');
      $('pf-prof').firstChild.outerHTML = UI.meAvatar(me, 'is-lg');
    });
    var kv = [['Mobile', p.mobile], ['Email', p.email], ['City', p.city], ['Language', LANG[p.language]], ['Employment', EMP[p.employment]]];
    $('pf-kv').innerHTML = kv.filter(function (x) { return x[1]; }).map(function (x) { return '<div><dt>' + x[0] + '</dt><dd>' + esc(x[1]) + '</dd></div>'; }).join('');
  }

  render();
  UI.router('home', function () { UI.hideTip(); });
  if (App.param('welcome')) {
    history.replaceState(null, '', location.pathname + location.hash);
    setTimeout(function () { UI.toast('Welcome to SafeCred, ' + first + '!'); }, 500);
  }
})();
