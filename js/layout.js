/* ==========================================================================
   layout.js — IR -> absolute geometry
   --------------------------------------------------------------------------
   Auto-layout. There is no stored position anywhere in the IR: the diagram is
   computed from the tree every time, which is exactly why editing the Code tab
   can reshape the flowchart without anything getting stale.

   Method: every block is laid out around a vertical "spine" at x = 0, growing
   downwards. Sub-layouts report their own left/right extents (minX / maxX), and
   a parent uses those to park branch columns far enough out that nothing
   overlaps. Everything is finally translated so the leftmost pixel is 0.

   Blocks can be *terminated* — a branch ending in return/break/continue/end has
   exit === null, so an `if` knows to merge only the branches that still flow.
   ========================================================================== */

(function (FF) {
  'use strict';

  var V_GAP       = 36;   // vertical gap between consecutive spine statements
  var LINE_H      = 17;   // text line height
  var BRANCH_DROP = 32;   // decision bottom -> top of a branch column
  var MERGE_DROP  = 34;   // bottom of the tallest branch -> merge point
  var BRANCH_GAP  = 64;   // minimum clearance between the two branch columns
  var CLEAR       = 44;   // clearance from shapes to an edge-routing column
  var STUB        = 30;   // headroom above a loop head for the back-edge to rejoin
  var BACK_DROP   = 28;   // body bottom -> horizontal run of the back-edge
  var MARGIN      = 44;   // canvas padding

  FF.FONT   = '13px "Segoe UI", Roboto, "Helvetica Neue", system-ui, sans-serif';
  FF.LINE_H = LINE_H;

  /* ---------- text measurement ----------------------------------------- */
  /* Real glyph metrics when there is a canvas to ask, and an average glyph width
     when there is not. The fallback is what lets buildX -> layoutX run outside a
     browser, so the geometry can be checked head-lessly; in a browser the first
     branch is the only one ever taken. */
  var _m;
  function measure(s) {
    if (_m === undefined) {
      _m = null;
      if (typeof document !== 'undefined' && document.createElement) {
        try { _m = document.createElement('canvas').getContext('2d'); } catch (e) { _m = null; }
      }
    }
    if (!_m) return String(s).length * 6.9;
    _m.font = FF.FONT;
    return _m.measureText(String(s)).width;
  }

  /* Extra room needed because a silhouette eats into its own box. */
  var PADX = {
    data: 34, subroutine: 34, manual_operation: 42, manual_file: 42, display: 50,
    delay: 34, database: 14, direct_access: 36, internal_storage: 26,
    stored_data: 32, card: 14, loop_limit: 22, punched_tape: 10, offpage: 10
  };
  var PADY = {
    database: 26, document: 12, multidocument: 26, offpage: 20, manual_input: 12,
    punched_tape: 20, internal_storage: 14, card: 6
  };

  function displayText(node) {
    switch (node.type) {
      case 'start':    return node.text || 'Start';
      case 'end':      return node.text || 'End';
      case 'return':   return node.text ? 'Return ' + node.text : 'Return';
      case 'break':    return 'break';
      case 'continue': return 'continue';
      default:         return node.text || '';
    }
  }

  function symbolOf(node) {
    return node.symbol || FF.DEFAULT_SYMBOL[node.type] || 'process';
  }

  /* Measure a statement into a drawable box. */
  function sizeOf(node) {
    var symbol = symbolOf(node);
    var shape  = FF.shapeFor(symbol);
    var meta   = FF.SYMBOLS[symbol] || {};
    var aspect = meta.aspect;
    var text   = displayText(node);

    var lines  = FF.wrapText(text, aspect === 'wide' ? 22 : 28);
    var textW  = 0;
    for (var i = 0; i < lines.length; i++) textW = Math.max(textW, measure(lines[i]));
    var textH  = lines.length * LINE_H;

    var box = { symbol: symbol, shape: shape, lines: lines, textW: textW, textH: textH,
                caption: null, textAnchor: 'middle', textDx: 0,
                textDy: shape.textDy || 0 };

    if (shape.noText) {
      // Junction glyphs carry their label alongside, not inside.
      box.w = box.h = shape.fixed || 46;
      box.lines = [];
      if (text) box.caption = { lines: FF.wrapText(text, 30), w: 0 };
      if (box.caption) {
        for (var c = 0; c < box.caption.lines.length; c++) {
          box.caption.w = Math.max(box.caption.w, measure(box.caption.lines[c]));
        }
      }
      return snap(box);
    }

    if (symbol === 'annotation') {
      box.w = Math.max(96, textW + 34);
      box.h = Math.max(38, textH + 18);
      box.textAnchor = 'start';
      box.textDx = shape.textDx || 14;
      return snap(box);
    }

    if (aspect === 'circle') {
      var d = Math.max(shape.fixed || 54, textW + 22, textH + 22);
      box.w = box.h = d;
      return snap(box);
    }

    if (aspect === 'small') {
      box.w = Math.max(shape.fixed || 46, textW + 26);
      box.h = Math.max(shape.fixed || 46, textH + 22);
      return snap(box);
    }

    if (aspect === 'wide') {
      // Rhombus / hexagon inscription: guarantee tw/w + th/h <= 0.86 so multi-line
      // boolean conditions never clip against angled vertices.
      box.w = Math.max(148, textW * 1.68 + 34);
      box.h = Math.max(76,  textH * 2.15 + 34);
      while ((textW / box.w + textH / box.h) > 0.86) {
        box.w *= 1.08;
        box.h *= 1.08;
      }
      return snap(box);
    }

    if (aspect === 'stadium') {
      box.w = Math.max(116, textW + 48);
      box.h = Math.max(46,  textH + 24);
      return snap(box);
    }

    box.w = Math.max(120, textW + (PADX[symbol] || 34));
    box.h = Math.max(46,  textH + (PADY[symbol] || 0) + 24);
    if (symbol === 'data') {
      // Account for slanted parallelogram sides: inset = min(h * 0.55, w * 0.18) on both ends.
      var slant = Math.min(box.h * 0.55, box.w * 0.18);
      if (box.w < textW + slant * 2 + 20) box.w = textW + slant * 2 + 20;
    }
    return snap(box);
  }

  function snap(box) {
    box.w = Math.round(box.w / 2) * 2;
    box.h = Math.round(box.h / 2) * 2;
    return box;
  }

  /* ---------- result plumbing ------------------------------------------- */

  function blank() {
    return { nodes: [], edges: [], dots: [], labels: [],
             h: 0, minX: 0, maxX: 0,
             entry: { x: 0, y: 0 }, exit: { x: 0, y: 0 } };
  }

  function shift(r, dx, dy) {
    r.nodes.forEach(function (n) { n.x += dx; n.y += dy; });
    r.edges.forEach(function (e) {
      e.pts.forEach(function (p) { p.x += dx; p.y += dy; });
      if (e.at) { e.at.x += dx; e.at.y += dy; }
    });
    r.dots.forEach(function (d) { d.x += dx; d.y += dy; });
    r.labels.forEach(function (l) { l.x += dx; l.y += dy; });
    r.minX += dx; r.maxX += dx;
    r.entry.x += dx; r.entry.y += dy;
    if (r.exit) { r.exit.x += dx; r.exit.y += dy; }
    return r;
  }

  function absorb(dst, src) {
    dst.nodes.push.apply(dst.nodes, src.nodes);
    dst.edges.push.apply(dst.edges, src.edges);
    dst.dots.push.apply(dst.dots, src.dots);
    dst.labels.push.apply(dst.labels, src.labels);
    dst.minX = Math.min(dst.minX, src.minX);
    dst.maxX = Math.max(dst.maxX, src.maxX);
  }

  function edge(pts, opts) {
    var e = { pts: pts, arrow: true };
    if (opts) for (var k in opts) if (opts.hasOwnProperty(k)) e[k] = opts[k];
    return e;
  }

  function label(x, y, text, anchor) {
    return { x: x, y: y, text: text, anchor: anchor || 'middle' };
  }

  function terminates(node) {
    return node.type === 'return' || node.type === 'break' ||
           node.type === 'continue' || node.type === 'end';
  }

  /* Yes/No wording for the flowchart. Kept here (not in the IR) because it's
     purely presentational. */
  var YES = 'Yes', NO = 'No';

  /* ---------- a single statement ---------------------------------------- */

  function layoutStmt(node) {
    switch (node.type) {
      case 'if':      return layoutIf(node);
      case 'while':
      case 'for':     return layoutLoop(node);
      case 'dowhile': return layoutDoWhile(node);
      default:        return layoutLeaf(node);
    }
  }

  function placeNode(r, node, box, y) {
    var item = {
      id: node.id, node: node, symbol: box.symbol, shape: box.shape,
      x: -box.w / 2, y: y, w: box.w, h: box.h,
      lines: box.lines, textAnchor: box.textAnchor,
      textDx: box.textDx, textDy: box.textDy, caption: box.caption
    };
    r.nodes.push(item);
    r.minX = Math.min(r.minX, item.x);
    r.maxX = Math.max(r.maxX, item.x + box.w);
    if (box.caption) {
      r.maxX = Math.max(r.maxX, item.x + box.w + 10 + box.caption.w);
    }
    return item;
  }

  function layoutLeaf(node) {
    var r = blank(), box = sizeOf(node);
    placeNode(r, node, box, 0);
    r.h = box.h;
    r.exit = terminates(node) ? null : { x: 0, y: box.h };
    return r;
  }

  function layoutIf(node) {
    var r = blank(), box = sizeOf(node);
    var dw = box.w, dh = box.h;
    placeNode(r, node, box, 0);

    var midY    = dh / 2;
    var branchY = dh + BRANCH_DROP;

    var thenR = layoutBlock(node.then || []);
    var elseR = layoutBlock(node['else'] || []);

    // Park each column outside both the diamond and the other column.
    var tx = Math.min(-(BRANCH_GAP / 2 + thenR.maxX), -(dw / 2 + CLEAR));
    var ex = Math.max(BRANCH_GAP / 2 - elseR.minX,     dw / 2 + CLEAR);

    var bodyH = Math.max(thenR.h, elseR.h);
    var live  = (thenR.exit ? 1 : 0) + (elseR.exit ? 1 : 0);
    var mergeY = branchY + bodyH + (live ? MERGE_DROP : 0);

    branch(r, thenR, tx, branchY, mergeY, -dw / 2, midY, YES, -1);
    branch(r, elseR, ex, branchY, mergeY,  dw / 2, midY, NO,  +1);

    if (live === 2) r.dots.push({ x: 0, y: mergeY });

    r.minX = Math.min(r.minX, tx);
    r.maxX = Math.max(r.maxX, ex);
    r.h    = mergeY;
    r.exit = live ? { x: 0, y: mergeY } : null;
    return r;
  }

  /* Route one side of a conditional. An empty branch becomes a single
     continuous polyline, so no arrowhead lands mid-line.

     Merge-in legs carry no arrowhead: they end *at* the junction, and the
     junction's own outgoing edge is what points into the next statement.
     Arrowing them too would draw two heads meeting nose-to-nose. */
  function branch(r, sub, cx, branchY, mergeY, headX, midY, text, dir) {
    var labelX = (headX + cx) / 2;
    if (!sub.nodes.length) {
      r.edges.push(edge([{ x: headX, y: midY }, { x: cx, y: midY },
                         { x: cx, y: mergeY }, { x: 0, y: mergeY }],
                        { arrow: false }));
      r.labels.push(label(labelX, midY - 7, text));
      r.minX = Math.min(r.minX, cx);
      r.maxX = Math.max(r.maxX, cx);
      return;
    }
    r.edges.push(edge([{ x: headX, y: midY }, { x: cx, y: midY },
                       { x: cx, y: branchY }]));
    r.labels.push(label(labelX, midY - 7, text));

    shift(sub, cx, branchY);
    absorb(r, sub);

    if (sub.exit) {
      r.edges.push(edge([{ x: sub.exit.x, y: sub.exit.y },
                         { x: sub.exit.x, y: mergeY },
                         { x: 0, y: mergeY }], { arrow: false }));
    }
    void dir;
  }

  /* while / for — condition at the top, back-edge down the left. */
  function layoutLoop(node) {
    var r = blank(), box = sizeOf(node);
    var dw = box.w, dh = box.h;
    var headY = STUB, joinY = STUB / 2;
    placeNode(r, node, box, headY);

    var midY    = headY + dh / 2;
    var bodyTop = headY + dh + V_GAP;

    var body = layoutBlock(node.body || []);
    var bodyBottom = bodyTop + body.h;

    var backX = Math.min(-(dw / 2 + CLEAR), body.minX - CLEAR);
    var exitX = Math.max(  dw / 2 + CLEAR,  body.maxX + CLEAR);

    var loopBottom = body.exit ? bodyBottom + BACK_DROP : bodyBottom;
    var exitY = loopBottom + V_GAP;

    // entry stub -> condition
    r.edges.push(edge([{ x: 0, y: 0 }, { x: 0, y: headY }]));
    // true -> body
    r.edges.push(edge([{ x: 0, y: headY + dh }, { x: 0, y: bodyTop }]));
    r.labels.push(label(9, headY + dh + (bodyTop - headY - dh) / 2 + 4, YES, 'start'));

    shift(body, 0, bodyTop);
    absorb(r, body);

    if (body.exit) {
      r.edges.push(edge([{ x: body.exit.x, y: body.exit.y },
                         { x: body.exit.x, y: loopBottom },
                         { x: backX, y: loopBottom },
                         { x: backX, y: joinY },
                         { x: 0, y: joinY }], { back: true }));
      r.dots.push({ x: 0, y: joinY });
    }

    // false -> out
    r.edges.push(edge([{ x: dw / 2, y: midY }, { x: exitX, y: midY },
                       { x: exitX, y: exitY }, { x: 0, y: exitY }]));
    r.labels.push(label((dw / 2 + exitX) / 2, midY - 7, NO));

    r.minX = Math.min(r.minX, backX);
    r.maxX = Math.max(r.maxX, exitX);
    r.h    = exitY;
    r.exit = { x: 0, y: exitY };
    return r;
  }

  /* do / repeat — body first, condition underneath. */
  function layoutDoWhile(node) {
    var r = blank(), box = sizeOf(node);
    var dw = box.w, dh = box.h;
    var bodyTop = STUB, joinY = STUB / 2;

    var body = layoutBlock(node.body || []);
    var bodyBottom = bodyTop + body.h;
    var condY = bodyBottom + V_GAP;
    var midY  = condY + dh / 2;

    r.edges.push(edge([{ x: 0, y: 0 }, { x: 0, y: bodyTop }]));

    shift(body, 0, bodyTop);
    absorb(r, body);

    placeNode(r, node, box, condY);

    var backX = Math.min(-(dw / 2 + CLEAR), body.minX - CLEAR);

    if (body.exit) {
      r.edges.push(edge([{ x: body.exit.x, y: body.exit.y }, { x: 0, y: condY }]));
    }

    // `Until C` loops while NOT C, so the back-edge label flips.
    var backLabel = node.until ? NO : YES;
    var outLabel  = node.until ? YES : NO;

    r.edges.push(edge([{ x: -dw / 2, y: midY }, { x: backX, y: midY },
                       { x: backX, y: joinY }, { x: 0, y: joinY }], { back: true }));
    r.labels.push(label((-dw / 2 + backX) / 2, midY - 7, backLabel));
    r.dots.push({ x: 0, y: joinY });

    var outStub = condY + dh + 22;
    r.edges.push(edge([{ x: 0, y: condY + dh }, { x: 0, y: outStub }], { arrow: false }));
    r.labels.push(label(9, condY + dh + 15, outLabel, 'start'));

    r.minX = Math.min(r.minX, backX);
    r.maxX = Math.max(r.maxX, dw / 2, 9 + measure(outLabel));
    r.h    = outStub;
    r.exit = { x: 0, y: outStub };
    return r;
  }

  /* ---------- a block (sequence) ---------------------------------------- */

  function layoutBlock(block) {
    var r = blank();
    if (!block || !block.length) return r;

    var y = 0, prev = null;

    for (var i = 0; i < block.length; i++) {
      var sub = layoutStmt(block[i]);

      if (prev) {
        // Spine segment from the previous exit down into this statement.
        r.edges.push(edge([{ x: prev.x, y: prev.y }, { x: 0, y: y + sub.entry.y }]));
      }

      shift(sub, 0, y);
      absorb(r, sub);

      y += sub.h;
      prev = sub.exit ? { x: sub.exit.x, y: sub.exit.y } : null;

      if (i < block.length - 1) y += V_GAP;
    }

    r.h = y;
    r.exit = prev ? { x: prev.x, y: prev.y } : null;
    return r;
  }

  /* ---------- public --------------------------------------------------- */

  FF.layout = function (program) {
    var r = layoutBlock(program || []);
    shift(r, MARGIN - r.minX, MARGIN);
    return {
      nodes:  r.nodes,
      edges:  r.edges,
      dots:   r.dots,
      labels: r.labels,
      width:  Math.max(320, Math.round(r.maxX + MARGIN)),
      height: Math.max(240, Math.round(r.h + MARGIN))
    };
  };

  /* Geometric audit for node crowding, overlaps, text overflow, and bounds. */
  FF.auditFlowLayout = function (lay) {
    if (!lay) return { ok: false, nodeOverlaps: 0, textOverflows: 0, outOfBounds: 0 };
    var nodes = lay.nodes || [];
    var edges = lay.edges || [];
    var nodeOverlaps = 0, textOverflows = 0, outOfBounds = 0, i, j;

    for (i = 0; i < nodes.length; i++) {
      var a = nodes[i];
      if (a.x < 0 || a.y < 0 || a.x + a.w > lay.width || a.y + a.h > lay.height) outOfBounds++;
      var maxLineW = 0;
      for (var ln = 0; ln < (a.lines || []).length; ln++) {
        maxLineW = Math.max(maxLineW, measure(a.lines[ln]));
      }
      var maxLineH = (a.lines || []).length * LINE_H;
      if (maxLineW > a.w - 4 || maxLineH > a.h - 4) textOverflows++;

      for (j = i + 1; j < nodes.length; j++) {
        var b = nodes[j];
        var sepX = a.x + a.w <= b.x || b.x + b.w <= a.x;
        var sepY = a.y + a.h <= b.y || b.y + b.h <= a.y;
        if (!sepX && !sepY) nodeOverlaps++;
      }
    }

    for (i = 0; i < edges.length; i++) {
      var pts = edges[i].pts || [];
      if (pts.length < 2) { outOfBounds++; continue; }
      for (j = 0; j < pts.length; j++) {
        if (pts[j].x < 0 || pts[j].y < 0 || pts[j].x > lay.width || pts[j].y > lay.height) {
          outOfBounds++;
          break;
        }
      }
    }

    return {
      ok: nodeOverlaps === 0 && textOverflows === 0 && outOfBounds === 0,
      nodes: nodes.length,
      edges: edges.length,
      nodeOverlaps: nodeOverlaps,
      textOverflows: textOverflows,
      outOfBounds: outOfBounds
    };
  };

  FF.measureText = measure;

})(window.FF);
