/* ==========================================================================
   shapes.js — SVG geometry for every flowchart symbol
   --------------------------------------------------------------------------
   Each builder receives the node's box (w, h) with its top-left at 0,0 and
   returns a list of SVG element descriptors:

     { tag, attrs, role }
       role 'body' -> filled + stroked (the silhouette; first one is the hit area)
       role 'deco' -> stroked only (fold lines, cylinder lips, junction crosses)

   Optional per-shape metadata:
     textDy    nudge the label when the silhouette isn't vertically symmetric
     sideAnchors  true when edges should leave from the left/right vertices
                  (diamonds, hexagons) rather than the bottom
     minW/minH, fixed, padScale  sizing hints consumed by layout.js
   ========================================================================== */

(function (FF) {
  'use strict';

  function pts(a) {
    return a.map(function (p) { return p[0].toFixed(2) + ',' + p[1].toFixed(2); }).join(' ');
  }
  function poly(a) { return { tag: 'polygon', attrs: { points: pts(a) }, role: 'body' }; }
  function path(d) { return { tag: 'path', attrs: { d: d }, role: 'body' }; }
  function line(x1, y1, x2, y2) {
    return { tag: 'line', attrs: { x1: x1, y1: y1, x2: x2, y2: y2 }, role: 'deco' };
  }
  function decoPath(d) { return { tag: 'path', attrs: { d: d }, role: 'deco' }; }
  function n(v) { return (+v).toFixed(2); }

  /* Clamp a proportional inset so tiny boxes don't collapse. */
  function inset(w, ratio, max) { return Math.min(max == null ? 18 : max, w * ratio); }

  var S = {};

  /* ---------------- core ------------------------------------------------ */

  S.terminator = {
    build: function (w, h) {
      return [{ tag: 'rect', attrs: { x: 0, y: 0, width: w, height: h, rx: h / 2, ry: h / 2 }, role: 'body' }];
    }
  };

  S.process = {
    build: function (w, h) {
      return [{ tag: 'rect', attrs: { x: 0, y: 0, width: w, height: h, rx: 3, ry: 3 }, role: 'body' }];
    }
  };

  S.alternate = {
    build: function (w, h) {
      return [{ tag: 'rect', attrs: { x: 0, y: 0, width: w, height: h, rx: 12, ry: 12 }, role: 'body' }];
    }
  };

  S.decision = {
    sideAnchors: true,
    build: function (w, h) {
      return [poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]])];
    }
  };

  S.sort = {
    sideAnchors: true,
    build: function (w, h) {
      return [poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
              line(0, h / 2, w, h / 2)];
    }
  };

  S.data = {
    build: function (w, h) {
      var k = inset(w, 0.18, h * 0.55);
      return [poly([[k, 0], [w, 0], [w - k, h], [0, h]])];
    }
  };

  S.subroutine = {
    build: function (w, h) {
      var k = inset(w, 0.12, 14);
      return [{ tag: 'rect', attrs: { x: 0, y: 0, width: w, height: h, rx: 2, ry: 2 }, role: 'body' },
              line(k, 0, k, h), line(w - k, 0, w - k, h)];
    }
  };

  S.preparation = {
    sideAnchors: true,
    build: function (w, h) {
      var k = inset(w, 0.18, h / 2);
      return [poly([[k, 0], [w - k, 0], [w, h / 2], [w - k, h], [k, h], [0, h / 2]])];
    }
  };

  S.loop_limit = {
    build: function (w, h) {
      var k = inset(w, 0.14, 16);
      return [poly([[k, 0], [w - k, 0], [w, k], [w, h], [0, h], [0, k]])];
    }
  };

  /* ---------------- input / output -------------------------------------- */

  S.document = {
    textDy: -4,
    build: function (w, h) {
      var wv = Math.min(12, h * 0.16);
      return [path('M0,0 H' + n(w) + ' V' + n(h - wv) +
        ' C' + n(w * 0.72) + ',' + n(h + wv * 0.55) +
        ' ' + n(w * 0.28) + ',' + n(h - wv * 2.1) +
        ' 0,' + n(h - wv) + ' Z')];
    }
  };

  S.multidocument = {
    textDy: -6,
    build: function (w, h) {
      var wv = Math.min(10, h * 0.14), o = 6;
      var doc = function (ox, oy, ww, hh) {
        return 'M' + n(ox) + ',' + n(oy) + ' H' + n(ox + ww) + ' V' + n(oy + hh - wv) +
          ' C' + n(ox + ww * 0.72) + ',' + n(oy + hh + wv * 0.55) +
          ' ' + n(ox + ww * 0.28) + ',' + n(oy + hh - wv * 2.1) +
          ' ' + n(ox) + ',' + n(oy + hh - wv) + ' Z';
      };
      return [decoPath(doc(o * 2, 0, w - o * 2, h - o * 2)),
              decoPath(doc(o, o, w - o * 2, h - o * 2)),
              path(doc(0, o * 2, w - o * 2, h - o * 2))];
    }
  };

  S.card = {
    build: function (w, h) {
      var k = inset(w, 0.15, 16);
      return [poly([[k, 0], [w, 0], [w, h], [0, h], [0, k]])];
    }
  };

  S.punched_tape = {
    build: function (w, h) {
      var wv = Math.min(10, h * 0.14);
      return [path('M0,' + n(wv) +
        ' C' + n(w * 0.25) + ',' + n(-wv * 0.7) + ' ' + n(w * 0.75) + ',' + n(wv * 1.7) + ' ' + n(w) + ',' + n(wv) +
        ' V' + n(h - wv) +
        ' C' + n(w * 0.75) + ',' + n(h - wv * 2.7) + ' ' + n(w * 0.25) + ',' + n(h + wv * 0.7) + ' 0,' + n(h - wv) +
        ' Z')];
    }
  };

  S.manual_input = {
    textDy: 5,
    build: function (w, h) {
      return [poly([[0, h * 0.3], [w, 0], [w, h], [0, h]])];
    }
  };

  S.manual_operation = {
    build: function (w, h) {
      var k = inset(w, 0.14, 26);
      return [poly([[0, 0], [w, 0], [w - k, h], [k, h]])];
    }
  };

  S.manual_file = {
    build: function (w, h) {
      var k = inset(w, 0.14, 26);
      return [poly([[0, 0], [w, 0], [w - k, h], [k, h]]),
              line(k * 0.45, h * 0.3, w - k * 0.45, h * 0.3)];
    }
  };

  S.display = {
    build: function (w, h) {
      var k = inset(w, 0.16, 28);
      return [path('M' + n(k) + ',0 H' + n(w * 0.84) +
        ' C' + n(w * 1.03) + ',0 ' + n(w * 1.03) + ',' + n(h) + ' ' + n(w * 0.84) + ',' + n(h) +
        ' H' + n(k) + ' L0,' + n(h / 2) + ' Z')];
    }
  };

  S.delay = {
    build: function (w, h) {
      var r = h / 2;
      return [path('M0,0 H' + n(w - r) +
        ' A' + n(r) + ',' + n(r) + ' 0 0 1 ' + n(w - r) + ',' + n(h) +
        ' H0 Z')];
    }
  };

  /* ---------------- storage --------------------------------------------- */

  S.database = {
    textDy: 4,
    build: function (w, h) {
      var ry = Math.min(13, h * 0.2), rx = w / 2;
      return [path('M0,' + n(ry) +
        ' A' + n(rx) + ',' + n(ry) + ' 0 0 1 ' + n(w) + ',' + n(ry) +
        ' V' + n(h - ry) +
        ' A' + n(rx) + ',' + n(ry) + ' 0 0 1 0,' + n(h - ry) + ' Z'),
      decoPath('M0,' + n(ry) + ' A' + n(rx) + ',' + n(ry) + ' 0 0 0 ' + n(w) + ',' + n(ry))];
    }
  };

  S.direct_access = {
    build: function (w, h) {
      var rx = Math.min(16, w * 0.13), ry = h / 2;
      return [path('M' + n(rx) + ',0 H' + n(w - rx) +
        ' A' + n(rx) + ',' + n(ry) + ' 0 0 1 ' + n(w - rx) + ',' + n(h) +
        ' H' + n(rx) +
        ' A' + n(rx) + ',' + n(ry) + ' 0 0 1 ' + n(rx) + ',0 Z'),
      decoPath('M' + n(w - rx) + ',0 A' + n(rx) + ',' + n(ry) + ' 0 0 0 ' + n(w - rx) + ',' + n(h))];
    }
  };

  S.internal_storage = {
    build: function (w, h) {
      var kx = Math.min(16, w * 0.14), ky = Math.min(14, h * 0.26);
      return [{ tag: 'rect', attrs: { x: 0, y: 0, width: w, height: h, rx: 2, ry: 2 }, role: 'body' },
              line(0, ky, w, ky), line(kx, ky, kx, h)];
    }
  };

  S.stored_data = {
    build: function (w, h) {
      var k = Math.min(18, w * 0.14);
      return [path('M' + n(w) + ',0 H' + n(k) +
        ' Q' + n(k - k * 1.35) + ',' + n(h / 2) + ' ' + n(k) + ',' + n(h) +
        ' H' + n(w) + ' Z')];
    }
  };

  /* ---------------- connectors & junctions ------------------------------ */

  S.connector = {
    fixed: 46,
    build: function (w, h) {
      var r = Math.min(w, h) / 2;
      return [{ tag: 'circle', attrs: { cx: w / 2, cy: h / 2, r: r }, role: 'body' }];
    }
  };

  S.offpage = {
    textDy: -4,
    build: function (w, h) {
      return [poly([[0, 0], [w, 0], [w, h * 0.62], [w / 2, h], [0, h * 0.62]])];
    }
  };

  S.merge = {
    fixed: 44,
    build: function (w, h) { return [poly([[0, 0], [w, 0], [w / 2, h]])]; },
    textDy: -8
  };

  S.extract = {
    fixed: 44,
    build: function (w, h) { return [poly([[w / 2, 0], [w, h], [0, h]])]; },
    textDy: 8
  };

  S.or = {
    fixed: 46,
    build: function (w, h) {
      var r = Math.min(w, h) / 2;
      return [{ tag: 'circle', attrs: { cx: w / 2, cy: h / 2, r: r }, role: 'body' },
              line(w / 2 - r, h / 2, w / 2 + r, h / 2),
              line(w / 2, h / 2 - r, w / 2, h / 2 + r)];
    },
    noText: true
  };

  S.summing = {
    fixed: 46,
    build: function (w, h) {
      var r = Math.min(w, h) / 2, d = r * Math.SQRT1_2;
      return [{ tag: 'circle', attrs: { cx: w / 2, cy: h / 2, r: r }, role: 'body' },
              line(w / 2 - d, h / 2 - d, w / 2 + d, h / 2 + d),
              line(w / 2 + d, h / 2 - d, w / 2 - d, h / 2 + d)];
    },
    noText: true
  };

  S.collate = {
    fixed: 48,
    build: function (w, h) {
      return [poly([[0, 0], [w, 0], [w / 2, h / 2]]),
              poly([[w / 2, h / 2], [w, h], [0, h]])];
    },
    noText: true
  };

  /* ---------------- annotation ------------------------------------------ */

  S.annotation = {
    build: function (w, h) {
      // An open bracket, not a closed silhouette — annotations aren't nodes in
      // the flow, so they shouldn't read as one.
      return [{ tag: 'path', attrs: { d: 'M' + n(w * 0.1) + ',0 H0 V' + n(h) + ' H' + n(w * 0.1) },
                role: 'body', open: true }];
    },
    textAnchor: 'start',
    textDx: 14
  };

  /* ---------------- lookup --------------------------------------------- */

  FF.SHAPES = S;

  FF.shapeFor = function (symbol) {
    return S[symbol] || S.process;
  };

  /* Where an edge should attach. Diamonds/hexagons use their left & right
     vertices for the branch labels; everything else uses top/bottom. */
  FF.anchors = function (symbol, x, y, w, h) {
    return {
      top:    { x: x + w / 2, y: y },
      bottom: { x: x + w / 2, y: y + h },
      left:   { x: x,         y: y + h / 2 },
      right:  { x: x + w,     y: y + h / 2 }
    };
  };

})(window.FF);
