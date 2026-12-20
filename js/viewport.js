/* ==========================================================================
   viewport.js — pan and zoom for an <svg> that has one .ff-viewport group
   --------------------------------------------------------------------------
   The flowchart canvas and the DFD canvas want exactly the same behaviour, and
   two copies of it would drift: one would get the "don't strand the diagram
   off-screen" clamp and the other wouldn't. So it lives here once, as a factory
   — each canvas gets its own instance with its own view state.

   Two flags are worth naming, because the subtle bugs live in them:

     userView  once the view has been set by hand, an automatic re-fit (on
               resize, or on switching to the tab) must leave it alone.
     panned    a drag that ends over a node still fires a click. Anything
               listening for a click on a node has to ignore that one.
   ========================================================================== */

(function (FF) {
  'use strict';

  var VISIBLE = 60;          // px of diagram that must stay on screen
  var STEP    = 1.12;

  /* opts: { svg, canvas, onZoom(z), fitCap, min, max } */
  FF.viewport = function (opts) {
    var svg = opts.svg, canvas = opts.canvas;
    var minZ = opts.min || 0.15, maxZ = opts.max || 4;
    var cap = opts.fitCap || 1.6;

    var vp = {
      view: { zoom: 1, panX: 0, panY: 0 },
      userView: false,
      panned: false
    };

    function clampZoom(z) { return Math.min(maxZ, Math.max(minZ, z)); }
    function num(k, d) { var v = Number(svg.dataset[k]); return v > 0 ? v : d; }

    /* Without this, panning hard in one direction — or just shrinking the window
       after a fit, which leaves panX sized for the old width — strands you on a
       blank canvas with no obvious way back. */
    function clampPan() {
      var vw = num('vw', 800), vh = num('vh', 600);
      var w = num('w', 800) * vp.view.zoom, h = num('h', 600) * vp.view.zoom;
      var mx = Math.min(VISIBLE, w), my = Math.min(VISIBLE, h);
      vp.view.panX = Math.min(vw - mx, Math.max(mx - w, vp.view.panX));
      vp.view.panY = Math.min(vh - my, Math.max(my - h, vp.view.panY));
    }

    vp.apply = function () {
      clampPan();
      FF.applyTransform(svg, vp.view);
      if (opts.onZoom) opts.onZoom(vp.view.zoom);
    };

    vp.zoomAt = function (mx, my, k) {
      var z0 = vp.view.zoom, z1 = clampZoom(z0 * k);
      if (z1 === z0) return;
      vp.view.panX = mx - (mx - vp.view.panX) * (z1 / z0);
      vp.view.panY = my - (my - vp.view.panY) * (z1 / z0);
      vp.view.zoom = z1;
      vp.userView = true;
      vp.apply();
    };

    vp.zoomIn  = function () { vp.zoomAt(num('vw', 800) / 2, num('vh', 600) / 2, 1.15); };
    vp.zoomOut = function () { vp.zoomAt(num('vw', 800) / 2, num('vh', 600) / 2, 1 / 1.15); };

    /* A hidden tab has a zero-sized canvas, and fitting to that would leave a
       zoom of 0.15 behind for whenever it is shown. */
    vp.fit = function () {
      var vw = num('vw', 0), vh = num('vh', 0);
      if (vw < 20 || vh < 20) return false;
      var w = num('w', 800), h = num('h', 600);
      var z = clampZoom(Math.min(vw / w, vh / h, cap));
      vp.view.zoom = z;
      vp.view.panX = (vw - w * z) / 2;
      vp.view.panY = Math.max(0, (vh - h * z) / 2);
      vp.userView = false;
      vp.apply();
      return true;
    };

    vp.reset = function () {
      vp.view.zoom = 1; vp.view.panX = 20; vp.view.panY = 20;
      vp.userView = true;
      vp.apply();
    };

    /* Call after the canvas becomes visible or changes size: re-measure, then
       re-fit only if the user has not taken the view over. */
    vp.resync = function (refit) {
      FF.syncViewBox(svg);
      if (refit && !vp.userView) { if (vp.fit()) return; }
      vp.apply();
    };

    vp.wire = function () {
      canvas.addEventListener('wheel', function (e) {
        /* Let the legend scroll its own list rather than zooming the diagram. */
        if (e.target.closest && e.target.closest('.legend')) return;
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          var r = canvas.getBoundingClientRect();
          vp.zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? STEP : 1 / STEP);
        } else {
          vp.view.panX -= e.deltaX;
          vp.view.panY -= e.deltaY;
          vp.userView = true;
          vp.apply();
        }
      }, { passive: false });

      var drag = null;
      canvas.addEventListener('mousedown', function (e) {
        if (e.button !== 0) return;
        /* An overlay on the canvas — the ER legend — is a control, not the paper.
           Dragging inside it would pan the diagram out from under the cursor. */
        if (e.target.closest && e.target.closest('.legend')) return;
        drag = { x: e.clientX, y: e.clientY, px: vp.view.panX, py: vp.view.panY, moved: 0 };
        vp.panned = false;
      });
      window.addEventListener('mousemove', function (e) {
        if (!drag) return;
        var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.moved = Math.max(drag.moved, Math.abs(dx) + Math.abs(dy));
        if (drag.moved < 4) return;
        vp.panned = true;
        canvas.classList.add('is-panning');
        vp.view.panX = drag.px + dx;
        vp.view.panY = drag.py + dy;
        vp.userView = true;
        vp.apply();
      });
      window.addEventListener('mouseup', function () {
        if (!drag) return;
        drag = null;
        canvas.classList.remove('is-panning');
        // Let the click that ends the drag fire first, then clear the flag.
        setTimeout(function () { vp.panned = false; }, 0);
      });

      window.addEventListener('resize', function () {
        if (!canvas.offsetWidth) return;      // hidden tab: nothing to measure
        vp.resync(true);
      });
      return vp;
    };

    return vp;
  };

})(window.FF = window.FF || {});
