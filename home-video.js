/* Home page video guide. The thumbnail is a link to the video on YouTube, so it still works without JavaScript; with
   JavaScript a tap swaps the thumbnail for the YouTube player right on the page (privacy-enhanced youtube-nocookie.com).
   Nothing is loaded from YouTube until the customer taps. The video ID is fixed here. */
(function () {
  'use strict';
  var VIDEO_ID = 'SeVpoQc5dQY';
  var frame = document.querySelector('[data-vg]');
  if (!frame || !/^[A-Za-z0-9_-]{11}$/.test(VIDEO_ID)) return;
  var link = frame.querySelector('[data-vg-play]');
  if (!link) return;
  link.addEventListener('click', function (e) {
    // let Ctrl/Cmd/middle clicks open YouTube in a new tab as usual
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button > 0) return;
    e.preventDefault();
    var f = document.createElement('iframe');
    f.src = 'https://www.youtube-nocookie.com/embed/' + VIDEO_ID + '?autoplay=1&rel=0&modestbranding=1&playsinline=1';
    f.title = 'How to get your CIBIL credit report on SafeCred (video)';
    f.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
    f.setAttribute('allowfullscreen', '');
    f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    frame.classList.add('is-playing');
    frame.replaceChild(f, link);
    f.focus();
  });
})();
