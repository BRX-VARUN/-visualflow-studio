/* ==========================================================================
   glass.js — the two things the theme cannot do in CSS alone
   --------------------------------------------------------------------------
   1. The lozenge that slides along the tab trough. CSS can light the active
      tab, but it cannot travel between two elements, so something has to
      measure the active tab and hand its position to the trough.

   2. The specular highlight that follows the cursor across a button, which
      needs the pointer position in the button's own coordinates.

   Both are enhancements and both are written to be droppable: the tab keeps a
   standing glass fill until this file adds .has-pill, and the highlight has a
   static default position in the stylesheet. If this script never runs, the
   theme is a little less alive and nothing is broken.

   It also deliberately knows nothing about app.js or landing.js. A tab becomes
   active by gaining a class, whoever does it — a click, the 1-4 keys, or the
   landing driving the app on the way in — so watching for the class is the one
   signal that covers all of them at once.
   ========================================================================== */

(function (FF) {
  'use strict';

  /* ---------------- the travelling lozenge -------------------------------- */

  var tabs = document.querySelector('.tabs');

  function measure() {
    if (!tabs) return;
    var on = tabs.querySelector('.tab.is-active');
    if (!on || !on.offsetWidth) return;   /* not laid out yet, or nothing active */

    /* offsetLeft is measured from the padding edge of the offsetParent, and
       .tabs is the offsetParent because the theme made it position: relative.
       The pill's `left` resolves against the same edge, so the number goes
       straight across with no arithmetic to get wrong. */
    tabs.style.setProperty('--px', on.offsetLeft + 'px');
    tabs.style.setProperty('--pw', on.offsetWidth + 'px');
    tabs.classList.add('has-pill');
  }

  if (tabs) {
    /* Class changes anywhere in the trough. The filter matters more than it
       looks: measure() finishes by putting .has-pill on the trough, and
       DOMTokenList.add rewrites the class attribute whether or not the token was
       already there — so an unfiltered observer would see its own write, measure
       again, write again, and spin the main thread forever. Records whose target
       is the trough itself are ours; only the tabs inside it are news. */
    new MutationObserver(function (recs) {
      for (var i = 0; i < recs.length; i++) {
        if (recs[i].target !== tabs) { measure(); return; }
      }
    }).observe(tabs, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class']
    });

    /* Width changes: the bar wrapping at 1000px, the tagline disappearing, a
       window drag. ResizeObserver on the trough covers all of them, since its
       width is the sum of the tabs inside it. */
    if (window.ResizeObserver) new ResizeObserver(measure).observe(tabs);
    else window.addEventListener('resize', measure);

    /* The first measurement has to wait for the first layout, and then for the
        webfont: a fallback face makes the tabs a few pixels wider, and a pill
        measured against it would sit slightly off until something else moved. */
    requestAnimationFrame(measure);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
  }

  /* ---------------- the cursor specular ----------------------------------- */

  /* One listener for the document rather than one per button, and one write per
     frame rather than one per event — a pointermove can fire well above 60Hz,
     and every one of these writes invalidates a paint. */
  var pending = null;

  function flush() {
    var e = pending;
    pending = null;
    if (!e) return;
    var el = e.target.closest && e.target.closest('.btn');
    if (!el) return;
    var r = el.getBoundingClientRect();
    el.style.setProperty('--gx', (e.clientX - r.left) + 'px');
    el.style.setProperty('--gy', (e.clientY - r.top) + 'px');
  }

  document.addEventListener('pointermove', function (e) {
    if (pending) { pending = e; return; }
    pending = e;
    requestAnimationFrame(flush);
  }, { passive: true });

  FF.glass = { sync: measure };

})(window.FF = window.FF || {});
