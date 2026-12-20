/* ==========================================================================
   render.js — geometry -> live SVG
   --------------------------------------------------------------------------
   Builds the flowchart with real DOM nodes (not an innerHTML string) so every
   shape can carry its IR id and be clicked. Selection, hover and the inspector
   all key off that data-id, which is why FF.nextId hands out stable ids.
   ========================================================================== */

(function (FF) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var CORNER = 9;

  function el(tag, attrs, cls) {
    var e = document.createElementNS(NS, tag);
    if (attrs) for (var k in attrs) if (attrs.hasOwnProperty(k)) e.setAttribute(k, attrs[k]);
    if (cls) e.setAttribute('class', cls);
    return e;
  }
  function f(v) { return (Math.round(v * 100) / 100); }

  /* ---------- edge paths ------------------------------------------------ */

  function dedupe(pts) {
    var out = [pts[0]];
    for (var i = 1; i < pts.length; i++) {
      var p = pts[i], q = out[out.length - 1];
      if (Math.abs(p.x - q.x) > 0.5 || Math.abs(p.y - q.y) > 0.5) out.push(p);
    }
    return out;
  }

  function towards(from, to, d) {
    var dx = to.x - from.x, dy = to.y - from.y;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    return { x: from.x + dx / len * d, y: from.y + dy / len * d };
  }

  /* Orthogonal polyline with rounded corners. */
  function roundedPath(raw) {
    var pts = dedupe(raw);
    if (pts.length < 2) return '';
    var d = 'M' + f(pts[0].x) + ',' + f(pts[0].y);
    for (var i = 1; i < pts.length - 1; i++) {
      var p = pts[i], a = pts[i - 1], b = pts[i + 1];
      var la = Math.hypot(p.x - a.x, p.y - a.y);
      var lb = Math.hypot(b.x - p.x, b.y - p.y);
      var r = Math.min(CORNER, la / 2, lb / 2);
      var p1 = towards(p, a, r), p2 = towards(p, b, r);
      d += ' L' + f(p1.x) + ',' + f(p1.y) +
           ' Q' + f(p.x) + ',' + f(p.y) + ' ' + f(p2.x) + ',' + f(p2.y);
    }
    var last = pts[pts.length - 1];
    d += ' L' + f(last.x) + ',' + f(last.y);
    return d;
  }

  /* ---------- defs ------------------------------------------------------ */

  function buildDefs() {
    var defs = el('defs');

    var mk = el('marker', {
      id: 'ff-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5,
      markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse'
    });
    mk.appendChild(el('path', { d: 'M0,0 L10,5 L0,10 z' }, 'ff-arrowhead'));
    defs.appendChild(mk);

    var mkBack = el('marker', {
      id: 'ff-arrow-back', viewBox: '0 0 10 10', refX: 9, refY: 5,
      markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse'
    });
    mkBack.appendChild(el('path', { d: 'M0,0 L10,5 L0,10 z' }, 'ff-arrowhead ff-arrowhead-back'));
    defs.appendChild(mkBack);

    var pat = el('pattern', {
      id: 'ff-grid', width: 22, height: 22, patternUnits: 'userSpaceOnUse'
    });
    pat.appendChild(el('circle', { cx: 1, cy: 1, r: 1 }, 'ff-grid-dot'));
    defs.appendChild(pat);

    return defs;
  }

  /* ---------- text ------------------------------------------------------ */

  function addText(g, item) {
    if (!item.lines || !item.lines.length || (item.lines.length === 1 && !item.lines[0])) return;
    var lh = FF.LINE_H;
    var totalH = item.lines.length * lh;
    var x = item.textAnchor === 'start' ? item.textDx : item.w / 2 + item.textDx;
    var y0 = item.h / 2 - totalH / 2 + lh * 0.78 + (item.textDy || 0);

    var t = el('text', { x: f(x), y: f(y0), 'text-anchor': item.textAnchor }, 'ff-text');
    for (var i = 0; i < item.lines.length; i++) {
      var ts = el('tspan', { x: f(x), dy: i === 0 ? 0 : lh });
      ts.textContent = item.lines[i];
      t.appendChild(ts);
    }
    g.appendChild(t);
  }

  function addCaption(g, item) {
    if (!item.caption) return;
    var lh = FF.LINE_H;
    var lines = item.caption.lines;
    var y0 = item.h / 2 - (lines.length * lh) / 2 + lh * 0.78;
    var t = el('text', { x: f(item.w + 10), y: f(y0), 'text-anchor': 'start' }, 'ff-text ff-caption');
    for (var i = 0; i < lines.length; i++) {
      var ts = el('tspan', { x: f(item.w + 10), dy: i === 0 ? 0 : lh });
      ts.textContent = lines[i];
      t.appendChild(ts);
    }
    g.appendChild(t);
  }

  /* ---------- main ------------------------------------------------------ */

  /* opts: { selectedId, onSelect(id), onOpen(id) } */
  FF.renderFlow = function (svg, lay, opts) {
    opts = opts || {};
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    // The viewBox tracks the *viewport*, not the diagram: all zoom and pan lives
    // on the .ff-viewport transform, so "100%" really means 1 unit = 1 pixel.
    svg.dataset.w = lay.width;
    svg.dataset.h = lay.height;
    FF.syncViewBox(svg);

    svg.appendChild(buildDefs());

    var root = el('g', null, 'ff-viewport');
    svg.appendChild(root);

    root.appendChild(el('rect', {
      x: -6000, y: -6000, width: 20000, height: 20000, fill: 'url(#ff-grid)'
    }, 'ff-grid-bg'));

    /* --- edges --- */
    var gE = el('g', null, 'ff-edges');
    root.appendChild(gE);
    lay.edges.forEach(function (e) {
      var d = roundedPath(e.pts);
      if (!d) return;
      var p = el('path', { d: d }, 'ff-edge' + (e.back ? ' ff-edge-back' : ''));
      if (e.arrow) {
        p.setAttribute('marker-end', e.back ? 'url(#ff-arrow-back)' : 'url(#ff-arrow)');
      }
      gE.appendChild(p);
    });

    /* --- junction dots --- */
    var gD = el('g', null, 'ff-dots');
    root.appendChild(gD);
    lay.dots.forEach(function (d) {
      gD.appendChild(el('circle', { cx: f(d.x), cy: f(d.y), r: 3.5 }, 'ff-dot'));
    });

    /* --- branch labels --- */
    var gL = el('g', null, 'ff-labels');
    root.appendChild(gL);
    lay.labels.forEach(function (l) {
      var t = el('text', { x: f(l.x), y: f(l.y), 'text-anchor': l.anchor }, 'ff-label');
      t.textContent = l.text;
      gL.appendChild(t);
    });

    /* --- nodes --- */
    var gN = el('g', null, 'ff-nodes');
    root.appendChild(gN);

    lay.nodes.forEach(function (item) {
      var cls = 'ff-node ff-t-' + item.node.type + ' ff-s-' + item.symbol;
      if (item.id === opts.selectedId) cls += ' is-selected';
      var g = el('g', { transform: 'translate(' + f(item.x) + ',' + f(item.y) + ')' }, cls);
      g.setAttribute('data-id', item.id);

      var parts = item.shape.build(item.w, item.h);
      parts.forEach(function (p) {
        var e = el(p.tag, p.attrs,
          p.role === 'deco' ? 'ff-deco' : (p.open ? 'ff-body ff-open' : 'ff-body'));
        g.appendChild(e);
      });

      addText(g, item);
      addCaption(g, item);

      // A transparent hit rect keeps thin shapes (annotation brackets, lines)
      // comfortably clickable.
      g.appendChild(el('rect', {
        x: -3, y: -3, width: item.w + 6, height: item.h + 6, fill: 'transparent'
      }, 'ff-hit'));

      g.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (opts.onSelect) opts.onSelect(item.id);
      });
      g.addEventListener('dblclick', function (ev) {
        ev.stopPropagation();
        if (opts.onOpen) opts.onOpen(item.id);
      });

      gN.appendChild(g);
    });

    svg.addEventListener('click', function () {
      if (opts.onSelect) opts.onSelect(null);
    });

    return root;
  };

  /* Match the SVG's user-space to its on-screen box. Called on render and on
     every container resize.
     Deliberately does NOT set width/height attributes: CSS sizes the live SVG,
     and an intrinsic size here would feed back into the container's own height.
     The diagram's true bounds live in dataset.w/h for the exporter. */
  FF.syncViewBox = function (svg) {
    var box = svg.parentNode ? svg.parentNode.getBoundingClientRect() : null;
    var w = Math.max(80, Math.round(box ? box.width : 800));
    var h = Math.max(80, Math.round(box ? box.height : 600));
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.dataset.vw = w;
    svg.dataset.vh = h;
  };

  /* Pan / zoom live on the viewport group, so re-layout doesn't reset the view. */
  FF.applyTransform = function (svg, view) {
    var g = svg.querySelector('.ff-viewport');
    if (!g) return;
    g.setAttribute('transform',
      'translate(' + f(view.panX) + ',' + f(view.panY) + ') scale(' + f(view.zoom) + ')');
  };

  /* ---------- standalone SVG export ------------------------------------ */
  /* Inlines the computed palette so the downloaded file looks the same as the
     app, rather than falling back to browser defaults. `extraCss` lets another
     canvas — the DFD — add its own classes without this file having to know
     what they are; an SVG with no stylesheet renders every shape solid black,
     so whoever owns the classes has to supply the rules. */
  FF.flowSvgString = function (svg, extraCss) {
    var w = Number(svg.dataset.w) || 800;
    var h = Number(svg.dataset.h) || 600;

    var clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', NS);
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    clone.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    clone.setAttribute('width', w);
    clone.setAttribute('height', h);
    /* The live element's id and its pane-size bookkeeping are facts about the app,
       not about the diagram; width/height/viewBox above already carry the size the
       file needs. Two of these documents opened side by side would also share an
       id, which is the sort of thing that only bites later. */
    clone.removeAttribute('id');
    ['w', 'h', 'vw', 'vh'].forEach(function (k) {
      clone.removeAttribute('data-' + k);
    });

    var vp = clone.querySelector('.ff-viewport');
    if (vp) vp.removeAttribute('transform');
    var bg = clone.querySelector('.ff-grid-bg');
    if (bg && bg.parentNode) bg.parentNode.removeChild(bg);
    Array.prototype.forEach.call(clone.querySelectorAll('.ff-hit'), function (n) {
      n.parentNode.removeChild(n);
    });
    /* Selection is a state of the app, not a fact about the schema, so it does not
       travel: an exported file that dims two thirds of the tables because something
       happened to be clicked when Save was pressed is a wrong picture, not a
       styled one. Unconditional replace on a /g/ regex — `.test()` on one of these
       carries `lastIndex` between calls and would skip every other element. */
    var HL = / is-(selected|dim|near|linked|hot)\b/g;
    Array.prototype.forEach.call(clone.querySelectorAll(
      '.is-selected, .is-dim, .is-near, .is-linked, .is-hot'), function (n) {
      n.setAttribute('class', n.getAttribute('class').replace(HL, ''));
    });

    var css = [
      '.ff-body{fill:#ffffff;stroke:#1f2937;stroke-width:1.6}',
      '.ff-open{fill:none}',
      '.ff-deco{fill:none;stroke:#1f2937;stroke-width:1.2}',
      '.ff-edge{fill:none;stroke:#1f2937;stroke-width:1.6}',
      '.ff-edge-back{stroke:#c2410c}',
      '.ff-arrowhead{fill:#1f2937;stroke:none}',
      '.ff-arrowhead-back{fill:#c2410c}',
      '.ff-dot{fill:#1f2937;stroke:none}',
      '.ff-text{font:' + FF.FONT + ';fill:#111827}',
      '.ff-caption{fill:#374151}',
      '.ff-label{font:600 11px ' + FF.FONT.replace(/^\d+px\s*/, '') + ';fill:#c2410c;stroke:#fbfbfd;stroke-width:3.5px;paint-order:stroke;stroke-linejoin:round}',
      '.ff-t-start .ff-body,.ff-t-end .ff-body{fill:#e0f2fe}',
      '.ff-t-if .ff-body,.ff-t-while .ff-body,.ff-t-dowhile .ff-body{fill:#fef3c7}',
      '.ff-t-input .ff-body,.ff-t-output .ff-body{fill:#dcfce7}',
      '.ff-t-call .ff-body{fill:#ede9fe}',
      '.ff-t-comment .ff-body{fill:none}'
    ].join('\n') + (extraCss ? '\n' + extraCss : '');

    var style = document.createElementNS(NS, 'style');
    style.textContent = '\n' + css + '\n';
    clone.insertBefore(style, clone.firstChild);

    var white = el('rect', {
      x: 0, y: 0, width: w, height: h, fill: '#ffffff'
    });
    clone.insertBefore(white, style.nextSibling);

    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
           new XMLSerializer().serializeToString(clone);
  };

})(window.FF);
