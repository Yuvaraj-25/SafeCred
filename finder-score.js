// @ts-check
/* SafeCred: helpers for the credit report page (cibil-score.html).
   - preselect/direct: a ?bureau=transunion link lands straight on the TransUnion details form.
   - The loan finder forms that used to receive the score are no longer on the site, so afterReport does nothing
     and no page is accepted as a return page. save/load are kept (number and timestamp only, 30 minutes). */
(/** @param {any} root @param {Function} factory */ function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(null);
  else root.FinderScore = factory(root);
})(typeof self !== 'undefined' ? self : this, function (win) {
  'use strict';

  var KEY = 'fm_tu_score';
  var FROM_KEY = 'fm_tu_from';
  var TTL = 30 * 60 * 1000;
  // pages that may send a customer to the score check and receive them back (exact names only)
  /** @type {Record<string, string>} */
  var PAGES = {};

  function ls() { try { return win && win.localStorage; } catch (e) { return null; } }
  function ss() { try { return win && win.sessionStorage; } catch (e) { return null; } }

  function validScore(n) { return typeof n === 'number' && isFinite(n) && Math.floor(n) === n && n >= 300 && n <= 900; }

  /* the answer values the finder's "CIBIL / credit score" box uses */
  function bandOf(score) {
    if (!validScore(score)) return '';
    if (score >= 800) return 'gt800';
    if (score >= 750) return '750to800';
    if (score >= 700) return '700to750';
    if (score >= 650) return '650to700';
    return 'lt650';
  }
  var BAND_LABEL = { gt800: '800 and above', '750to800': '750 – 799', '700to750': '700 – 749', '650to700': '650 – 699', lt650: 'below 650' };

  function save(score, now) {
    if (!validScore(score)) return false;
    var s = ls(); if (!s) return false;
    try { s.setItem(KEY, JSON.stringify({ s: score, t: now || Date.now(), b: 'tu' })); return true; } catch (e) { return false; }
  }
  function load(now) {
    var s = ls(); if (!s) return null;
    var raw; try { raw = s.getItem(KEY); } catch (e) { return null; }
    if (!raw) return null;
    if (raw.length > 100) { clear(); return null; }
    var d; try { d = JSON.parse(raw); } catch (e) { clear(); return null; }
    var t = now || Date.now();
    if (!d || d.b !== 'tu' || !validScore(d.s) || typeof d.t !== 'number' || t - d.t > TTL || d.t > t + 60000) { clear(); return null; }
    return { score: d.s, band: bandOf(d.s), label: BAND_LABEL[bandOf(d.s)], t: d.t };
  }
  function clear() { var s = ls(); if (s) try { s.removeItem(KEY); } catch (e) { /* ignore */ } }

  /* which loan page sent the customer here (kept for the payment redirect, same tab only) */
  function okPage(p) { return typeof p === 'string' && Object.prototype.hasOwnProperty.call(PAGES, p) ? p : ''; }
  function rememberFrom(p) { p = okPage(p); var s = ss(); if (p && s) try { s.setItem(FROM_KEY, p); } catch (e) { /* ignore */ } return p; }
  function recallFrom() { var s = ss(), p = ''; if (s) try { p = s.getItem(FROM_KEY) || ''; } catch (e) { p = ''; } return okPage(p); }
  function backLink(p) { p = okPage(p); return p ? p + '#' + PAGES[p] : ''; }
  function checkLink(page) { var p = okPage(page); return 'cibil-score.html?bureau=transunion' + (p ? '&from=' + encodeURIComponent(p) : ''); }

  /* ---------- credit report page (cibil-score.html) ---------- */

  // a ?bureau=transunion link lands straight on the TransUnion details form (the page's own CSS hides the
  // bureau chooser and step bar; this picks TransUnion in the page's own state)
  function direct(search) {
    var q; try { q = new URLSearchParams(search || ''); } catch (e) { return false; }
    return q.get('bureau') === 'transunion' && !q.has('order_id');
  }
  function preselect(doc, search) {
    var q; try { q = new URLSearchParams(search || ''); } catch (e) { return false; }
    rememberFrom(q.get('from'));
    var root = doc.documentElement;
    var done = function () { root.classList.remove('fm-tu-wait'); };
    if (!direct(search)) { done(); return false; }
    var card = doc.querySelector('.rx-cp-bureau-card[data-bureau="transunion"]');
    if (card) card.click();
    done();
    return !!card;
  }

  // called once the payment is confirmed and the report is on screen. The loan forms it used to fill are gone,
  // so it saves nothing and adds nothing to the page.
  /** @param {any} card @param {any} report @param {any} served */
  function afterReport(card, report, served) { return false; }

  return {
    KEY: KEY, TTL: TTL, PAGES: PAGES, validScore: validScore, bandOf: bandOf, BAND_LABEL: BAND_LABEL,
    save: save, load: load, clear: clear, okPage: okPage, rememberFrom: rememberFrom, recallFrom: recallFrom,
    backLink: backLink, checkLink: checkLink, direct: direct, preselect: preselect, afterReport: afterReport
  };
});
