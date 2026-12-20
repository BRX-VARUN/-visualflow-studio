/* ==========================================================================
   landing.js — the start page
   --------------------------------------------------------------------------
   The landing is an overlay, not a route: the app is already built and mounted
   behind it. That is the whole point of doing it this way — entering costs a
   fade instead of a load, and no canvas is ever measured while it is hidden.

   Everything here drives the app through controls it already owns (it clicks
   the real tab buttons, it fires a change on the real example select), so
   app.js needs to know nothing about this file.
   ========================================================================== */

(function (FF) {
  'use strict';

  var SKIP = 'ff:skip-landing';

  var lp = document.getElementById('landing');
  if (!lp) return;

  var body = document.body;
  var bar  = document.getElementById('lp-bar');

  /* The three app layers. While the landing is up they are inert: no focus, no
     pointer, and out of the accessibility tree — which also means Tab from the
     top of the document lands in the landing even though it comes last. */
  var layers = ['.app-bar', '.stage', '.status'].map(function (sel) {
    return document.querySelector(sel);
  }).filter(Boolean);

  var showing = true;
  var timer = null;

  /* ---------------- showing and hiding ----------------------------------- */

  function guard(el, off) {
    if (off) { el.setAttribute('inert', ''); el.setAttribute('aria-hidden', 'true'); }
    else { el.removeAttribute('inert'); el.removeAttribute('aria-hidden'); }
  }

  /* `quiet` skips the fade — used when the page loads with the landing already
     dismissed, where animating something the user never saw is just a delay. */
  function enter(tab, example, quiet) {
    if (!showing) { pick(tab, example); return; }
    showing = false;
    clearTimeout(timer);

    guard(lp, true);
    layers.forEach(function (el) { guard(el, false); });
    body.classList.add('app-on');

    if (quiet) lp.classList.add('is-gone');
    else {
      /* Taken out of the layout only once it has finished dissolving, so the
         fade is not cut short — and so its animations stop costing anything. */
      timer = setTimeout(function () { lp.classList.add('is-gone'); }, 620);
    }
    pick(tab, example);
  }

  function back() {
    if (showing) return;
    showing = true;
    clearTimeout(timer);

    lp.classList.remove('is-gone');
    guard(lp, false);
    layers.forEach(function (el) { guard(el, true); });
    /* A forced reflow, not a rAF pair: the element has to be laid out in its
       faded state before removing the class can transition out of it, and frame
       callbacks are paused outright while the tab is in the background — which
       would strand the landing transparent but clickable. */
    void lp.offsetWidth;
    body.classList.remove('app-on');
    /* The stylesheet asks for smooth scrolling so the nav anchors glide, but this
       reset is not a journey anyone takes — the landing has to reappear at its
       top, at once. Turned off for the single assignment and handed straight
       back, so an anchor clicked a moment later still glides. */
    lp.style.scrollBehavior = 'auto';
    lp.scrollTop = 0;
    lp.style.scrollBehavior = '';
    if (bar) bar.classList.remove('is-stuck', 'on-light');
    if (flowNav) { flowNav.classList.remove('dir-up', 'dir-down', 'on-light'); }
    if (flowPtr) { flowPtr.classList.remove('is-up', 'is-down', 'on-light'); }
    computeFlowGeometry();
    velP = 0;
    curP = targetP = 0;
    paintFlowNav(0, 0);
    var go = lp.querySelector('.lp-btn.go');
    if (go) go.focus();
  }

  /* Drive the app the way a person would. Clicking the real tab button keeps
     every side effect app.js hangs off a tab switch — fitting the canvas,
     focusing a textarea, telling the explorer it has become visible — instead
     of reimplementing any of it here. */
  function pick(tab, example) {
    var btn = tab && document.querySelector('.tab[data-tab="' + tab + '"]');
    if (btn) btn.click();

    if (!example) return;
    var sel = document.getElementById('examples');
    if (!sel) return;
    sel.value = example;
    if (sel.value !== example) return;   /* an id that is no longer bundled */
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /* ---------------- wiring ------------------------------------------------- */

  lp.addEventListener('click', function (e) {
    var go = e.target.closest('[data-enter]');
    if (!go) return;
    e.preventDefault();
    enter(go.dataset.tab || 'code', go.dataset.example || '');
  });

  var brand = document.getElementById('to-landing');
  if (brand) brand.addEventListener('click', back);

  /* The landing is its own scroll container, so the bar watches that and not
     the window.

     Two states come out of the same handler. `is-stuck` frosts the bar once the
     hero is behind it. `on-light` inverts it while one of the page's light bands
     is the thing directly underneath it — the bar is white-tinted glass, which
     over --paper is a blur and nothing else.

     The bands are measured rather than observed: an IntersectionObserver can
     only test a band the size of the root, and the band wanted here is the 60px
     strip the bar occupies, which would mean a rootMargin recomputed on every
     resize. Two getBoundingClientRect reads per scroll event is the cheaper and
     the exactly-correct answer. */
  var bands = [].slice.call(lp.querySelectorAll('.lp-light'));

  /* Both the top bar and the right-side flowchart rail inspect which light
     sections overlap them so glass/symbol contrast flips seamlessly over
     light bands. Also tracks smooth scroll progress for the pointer + scale. */
  var flowNav   = document.getElementById('lp-flownav');
  var flowSpine = flowNav ? flowNav.querySelector('.lp-flow-spine') : null;
  var flowPtr   = document.getElementById('lp-flow-ptr');
  var flowNodes = flowNav ? [].slice.call(flowNav.querySelectorAll('.lp-fnode')) : [];
  var flowStops = [];
  var flowTargets = [];
  var curP = 0;
  var velP = 0;
  var targetP = 0;
  var lastScroll = lp.scrollTop || 0;
  var rafId = 0;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function computeFlowGeometry() {
    if (!flowNav || !flowNodes.length) return;
    var i, lpRect = lp.getBoundingClientRect();
    var maxScroll = Math.max(0, lp.scrollHeight - lp.clientHeight);
    flowTargets = flowNodes.map(function (nd) {
      var href = nd.getAttribute('href') || '';
      return href.charAt(0) === '#' ? document.getElementById(href.slice(1)) : null;
    });
    flowStops = [];
    for (i = 0; i < flowNodes.length; i++) {
      var el = flowTargets[i];
      var y = 0;
      if (i === 0) {
        y = 0;
      } else if (el) {
        y = Math.max(0, el.getBoundingClientRect().top - lpRect.top + lp.scrollTop - 76);
        if (i === flowNodes.length - 1) y = Math.min(y, maxScroll);
      } else {
        y = maxScroll * (i / Math.max(1, flowNodes.length - 1));
      }
      if (i > 0 && y <= flowStops[i - 1]) y = flowStops[i - 1] + 1;
      flowStops.push(y);
    }

    if (flowSpine && flowNodes.length > 1) {
      var topY = flowNodes[0].offsetTop + flowNodes[0].offsetHeight * 0.5;
      var botNode = flowNodes[flowNodes.length - 1];
      var botY = botNode.offsetTop + botNode.offsetHeight * 0.5;
      flowSpine.style.top = topY + 'px';
      flowSpine.style.bottom = 'auto';
      flowSpine.style.height = Math.max(1, botY - topY) + 'px';
    }
  }

  function calcTargetProgress() {
    if (!flowStops.length) return 0;
    var s = lp.scrollTop;
    var n = flowStops.length;
    if (s <= flowStops[0]) return 0;
    if (s >= flowStops[n - 1]) return n - 1;
    for (var k = 0; k < n - 1; k++) {
      if (s <= flowStops[k + 1]) {
        var span = flowStops[k + 1] - flowStops[k];
        var t = span > 0 ? (s - flowStops[k]) / span : 0;
        return k + Math.max(0, Math.min(1, t));
      }
    }
    return n - 1;
  }

  function isRectCenterOnLight(midY) {
    for (var i = 0; i < bands.length; i++) {
      var b = bands[i].getBoundingClientRect();
      if (b.top < midY && b.bottom > midY) return true;
    }
    return false;
  }

  function paintFlowNav(p, velocity) {
    if (!flowNav || !flowNodes.length) return;
    var n = flowNodes.length;
    var activeIdx = Math.max(0, Math.min(n - 1, Math.round(p)));
    var velNorm = Math.max(0, Math.min(1, Math.abs(velocity || 0) * 5.5));
    var centers = [];
    var i;

    flowNav.style.setProperty('--vel', velNorm.toFixed(3));

    for (i = 0; i < n; i++) {
      var nd = flowNodes[i];
      centers.push(nd.offsetTop + nd.offsetHeight * 0.5);

      var dist = Math.abs(p - i);
      var w = Math.max(0, 1 - dist);
      var smooth = w * w * (3 - 2 * w);
      var scale = 0.76 + (1.26 - 0.76) * smooth;
      var shiftX = -5 * smooth;
      nd.style.setProperty('--fscale', scale.toFixed(4));
      nd.style.setProperty('--fshift', shiftX.toFixed(2) + 'px');
      nd.style.setProperty('--focus', smooth.toFixed(3));
      nd.classList.toggle('is-active', i === activeIdx);
      nd.classList.toggle('is-passed', i < activeIdx);
      if (i === activeIdx) nd.setAttribute('aria-current', 'location');
      else nd.removeAttribute('aria-current');

      var nr = nd.getBoundingClientRect();
      nd.classList.toggle('on-light', isRectCenterOnLight((nr.top + nr.bottom) * 0.5));
    }

    var k = Math.max(0, Math.min(n - 2, Math.floor(p)));
    var frac = n > 1 ? Math.max(0, Math.min(1, p - k)) : 0;
    var ptrY = n > 1 ? (centers[k] + (centers[k + 1] - centers[k]) * frac) : centers[0];

    if (flowPtr) {
      flowPtr.style.setProperty('--ptr-y', ptrY.toFixed(2) + 'px');
      var pr = flowPtr.getBoundingClientRect();
      flowPtr.classList.toggle('on-light', isRectCenterOnLight((pr.top + pr.bottom) * 0.5));
    }
    if (flowSpine) {
      flowSpine.style.setProperty('--fill-h', Math.max(0, ptrY - centers[0]).toFixed(2) + 'px');
    }
    var navRect = flowNav.getBoundingClientRect();
    flowNav.classList.toggle('on-light', isRectCenterOnLight((navRect.top + navRect.bottom) * 0.5));
  }

  function stepFlowAnim() {
    rafId = 0;
    var force = targetP - curP;
    if (reduceMotion || (Math.abs(force) < 0.0015 && Math.abs(velP) < 0.0015)) {
      curP = targetP;
      velP = 0;
      paintFlowNav(curP, 0);
      return;
    }
    /* Critically-damped spring feel for magnetic flowchart tracer motion */
    velP = velP * 0.62 + force * 0.24;
    curP += velP;
    if (curP < 0) { curP = 0; velP = 0; }
    var maxIdx = Math.max(0, flowNodes.length - 1);
    if (curP > maxIdx) { curP = maxIdx; velP = 0; }
    paintFlowNav(curP, velP);
    rafId = window.requestAnimationFrame(stepFlowAnim);
  }

  function scrollToFlowIndex(idx, focusNode) {
    if (!flowNodes.length) return;
    computeFlowGeometry();
    var clamped = Math.max(0, Math.min(flowNodes.length - 1, idx));
    var link = flowNodes[clamped];
    var dest = flowStops[clamped] != null ? flowStops[clamped] : 0;
    if (!reduceMotion && link) {
      link.classList.remove('is-burst');
      void link.offsetWidth;
      link.classList.add('is-burst');
      setTimeout(function () { link.classList.remove('is-burst'); }, 540);
    }
    if (focusNode && link && link.focus) link.focus({ preventScroll: true });
    if (lp.scrollTo) {
      lp.scrollTo({ top: dest, behavior: reduceMotion ? 'auto' : 'smooth' });
    } else {
      lp.scrollTop = dest;
    }
  }

  function updateScrollState() {
    var s = lp.scrollTop;
    if (bar) {
      bar.classList.toggle('is-stuck', s > 8);
      var edge = bar.getBoundingClientRect().bottom;
      bar.classList.toggle('on-light', isRectCenterOnLight(edge));
    }
    if (flowNav) {
      if (!flowStops.length) computeFlowGeometry();
      if (s > lastScroll + 0.5) {
        flowNav.classList.add('dir-down');
        flowNav.classList.remove('dir-up');
        if (flowPtr) {
          flowPtr.classList.add('is-down');
          flowPtr.classList.remove('is-up');
        }
      } else if (s < lastScroll - 0.5) {
        flowNav.classList.add('dir-up');
        flowNav.classList.remove('dir-down');
        if (flowPtr) {
          flowPtr.classList.add('is-up');
          flowPtr.classList.remove('is-down');
        }
      }
      lastScroll = s;
      targetP = calcTargetProgress();
      if (!rafId) rafId = window.requestAnimationFrame(stepFlowAnim);
    }
  }

  lp.addEventListener('scroll', updateScrollState, { passive: true });
  window.addEventListener('resize', function () {
    computeFlowGeometry();
    targetP = calcTargetProgress();
    velP = 0;
    paintFlowNav(curP = targetP, 0);
  });

  if (flowNav && flowNodes.length) {
    flowNav.addEventListener('click', function (e) {
      var link = e.target.closest('.lp-fnode');
      if (!link) return;
      e.preventDefault();
      scrollToFlowIndex(Number(link.dataset.fidx || 0), false);
    });
    flowNav.addEventListener('keydown', function (e) {
      var link = e.target.closest('.lp-fnode');
      if (!link) return;
      var idx = Number(link.dataset.fidx || 0);
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        scrollToFlowIndex(Math.min(flowNodes.length - 1, idx + 1), true);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        scrollToFlowIndex(Math.max(0, idx - 1), true);
      } else if (e.key === 'Home') {
        e.preventDefault();
        scrollToFlowIndex(0, true);
      } else if (e.key === 'End') {
        e.preventDefault();
        scrollToFlowIndex(flowNodes.length - 1, true);
      }
    });
  }

  /* Capture phase on the window. app.js listens on the same target in the
     bubble phase, so stopping propagation here is what keeps 1-4 from switching
     tabs underneath a landing that is still covering them — and lets those same
     keys mean "open the app on that tab" instead. */
  window.addEventListener('keydown', function (e) {
    if (!showing || e.altKey || e.ctrlKey || e.metaKey) return;

    var tabs = { '1': 'code', '2': 'flow', '3': 'algo', '4': 'proj' };
    if (tabs[e.key]) {
      e.preventDefault(); e.stopPropagation();
      enter(tabs[e.key], '');
      return;
    }
    if (e.key === 'Escape') { e.stopPropagation(); enter('code', ''); return; }

    /* Enter stays with whatever is focused, if that thing does something with
       it — otherwise it means "begin". */
    if (e.key === 'Enter') {
      var t = e.target, tag = t && t.tagName;
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'A' ||
          tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
      e.preventDefault(); e.stopPropagation();
      enter('code', '');
    }
  }, true);

  /* ---------------- scroll reveal ------------------------------------------ */

  var reveal = lp.querySelectorAll('.lp-reveal');
  if (window.IntersectionObserver && reveal.length) {
    var io = new IntersectionObserver(function (rows) {
      rows.forEach(function (r) {
        if (!r.isIntersecting) return;
        r.target.classList.add('is-in');
        io.unobserve(r.target);   /* once each — this is an entrance, not a state */
      });
    }, { root: lp, rootMargin: '0px 0px -12% 0px', threshold: 0.08 });
    reveal.forEach(function (el) { io.observe(el); });
  } else {
    reveal.forEach(function (el) { el.classList.add('is-in'); });
  }

  /* ---------------- marquee ------------------------------------------------ */

  /* The track slides by exactly -50% of itself, so it needs its contents twice
     for the seam to be invisible. Cloning here rather than in the markup means
     the two halves cannot drift apart when a symbol is added, and the copy is
     hidden from assistive tech so the list is announced once. */
  var track = lp.querySelector('.lp-track');
  if (track) {
    Array.prototype.slice.call(track.children).forEach(function (item) {
      var copy = item.cloneNode(true);
      copy.setAttribute('aria-hidden', 'true');
      track.appendChild(copy);
    });
  }

  /* ---------------- pointer glow ------------------------------------------- */

  /* One listener for the whole grid; the card reads --mx/--my in a gradient. */
  var cards = lp.querySelector('.lp-cards');
  if (cards) {
    cards.addEventListener('pointermove', function (e) {
      var card = e.target.closest('.lp-card');
      if (!card) return;
      var r = card.getBoundingClientRect();
      card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
      card.style.setProperty('--my', (e.clientY - r.top) + 'px');
    }, { passive: true });
  }

  /* ---------------- skip preference ---------------------------------------- */

  /* Under file:// a browser may refuse storage outright, so every access is
     wrapped — the preference is a convenience, not something worth failing on. */
  function stored() {
    try { return localStorage.getItem(SKIP) === '1'; } catch (e) { return false; }
  }
  function store(v) {
    try {
      if (v) localStorage.setItem(SKIP, '1'); else localStorage.removeItem(SKIP);
    } catch (e) { /* private mode, or a file:// origin with storage denied */ }
  }

  var skip = document.getElementById('lp-skip');
  if (skip) {
    skip.checked = stored();
    skip.addEventListener('change', function () { store(skip.checked); });
  }

  /* ---------------- boot ---------------------------------------------------- */

  /* Both of these run at parse time, before the first paint: .lp-anim is what
     lets the reveals start hidden without a flash of the finished layout, and a
     stored skip has to land in the same frame or the page shows a landing the
     user asked never to see again. */
  lp.classList.add('lp-anim');
  layers.forEach(function (el) { guard(el, true); });
  if (stored()) enter('code', '', true);

  /* app.js focuses the code textarea at the end of its init, and its listener
     was registered first — so by the time this runs, focus has already been
     bounced off an inert layer onto the body. Put it somewhere useful. */
  function ready() {
    if (!showing) return;
    computeFlowGeometry();
    targetP = calcTargetProgress();
    velP = 0;
    curP = targetP;
    paintFlowNav(curP, 0);
    var go = lp.querySelector('.lp-btn.go');
    if (go) go.focus({ preventScroll: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ready);
  } else ready();
  window.addEventListener('load', function () {
    if (!showing) return;
    computeFlowGeometry();
    targetP = calcTargetProgress();
    velP = 0;
    paintFlowNav(curP = targetP, 0);
  });

  FF.landing = {
    open: function () {
      back();
    },
    close: function (tab, ex) { enter(tab || 'code', ex || ''); },
    showing: function () { return showing; },
    syncFlowNav: function () {
      computeFlowGeometry();
      targetP = calcTargetProgress();
      velP = 0;
      paintFlowNav(curP = targetP, 0);
    }
  };

})(window.FF = window.FF || {});
