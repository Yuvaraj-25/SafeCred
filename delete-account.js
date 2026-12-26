/* "Delete my data" (My Account + agent dashboard). Any [data-delete-account] button opens a
   confirmation sheet; the account, profile and linked CIBIL requests are deleted permanently. */
(function () {
  var App = window.RavenApp, UI = window.RavenUI;
  if (!App || !UI) return;

  function sheet() {
    var body =
      '<div class="fm-del">' +
        '<p class="fm-del-warn"><strong>This is permanent and cannot be undone.</strong></p>' +
        '<p>We will delete:</p>' +
        '<ul><li>your SafeCred login</li><li>your profile details</li><li>every CIBIL request linked to this account (name, mobile, gender, encrypted PAN, payment status)</li><li>saved searches and client files kept in this browser</li></ul>' +
        '<p class="fm-del-note">Payment records that our payment partner must keep by law are not affected. Reports you bought will no longer be viewable here.</p>' +
        '<label class="fm-del-check"><input type="checkbox" id="fm-del-ok"> I understand my data will be deleted permanently and cannot be recovered.</label>' +
        '<label class="fm-del-type" for="fm-del-word">Type <b>DELETE</b> to confirm</label>' +
        '<input id="fm-del-word" class="ap-input" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="10" placeholder="DELETE">' +
        '<p class="fm-del-msg" id="fm-del-msg" role="alert" hidden></p>' +
      '</div>';
    var foot = '<button type="button" class="ap-btn" data-dclose>Cancel</button>' +
      '<button type="button" class="ap-btn is-danger" id="fm-del-go" disabled>Delete my data</button>';
    var dr = UI.openDrawer({ title: 'Delete my data', body: body, foot: foot, focus: '#fm-del-ok' });
    var ok = dr.querySelector('#fm-del-ok'), word = dr.querySelector('#fm-del-word'), go = dr.querySelector('#fm-del-go'), msg = dr.querySelector('#fm-del-msg');
    function ready() { go.disabled = !(ok.checked && word.value.trim() === 'DELETE'); }
    ok.addEventListener('change', ready);
    word.addEventListener('input', ready);
    go.addEventListener('click', function () {
      if (go.disabled) return;
      go.disabled = true; ok.disabled = true; word.disabled = true;
      go.textContent = 'Deleting…';
      msg.hidden = true;
      App.deleteAccount().then(function () {
        dr.querySelector('.ap-dbody').innerHTML = '<div class="fm-del"><p class="fm-del-done"><strong>Your data has been deleted.</strong></p><p>Thank you for using SafeCred. Taking you to the home page…</p></div>';
        dr.querySelector('.ap-dfoot').hidden = true;
        setTimeout(function () { location.href = 'index.html'; }, 1800);
      }, function (e) {
        msg.textContent = (e && e.message) || 'Could not delete your data right now. Please try again.';
        msg.hidden = false;
        go.textContent = 'Delete my data'; ok.disabled = false; word.disabled = false; ready();
      });
    });
  }

  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-delete-account]')) { e.preventDefault(); sheet(); }
  });
})();
