/* er.js — the entity-relationship diagram.

   Reads the model schema.js extracted and nothing else. Every box on the canvas
   is a table, model or collection the project declared, every line is a foreign
   key or an association the project spelled out, and every cardinality was read
   off a constraint rather than chosen because it looked right. Where the source
   could not say which end of a relationship holds the key, the line is drawn
   dashed and the tip says how many of them there are.

   Same three stages as dfd.js — buildER (data), layoutER (coordinates),
   renderER (SVG) — so the first two run under node with no DOM at all. */
(function (FF) {
  'use strict';

  /* ---------- the model -------------------------------------------------- */

  /* Three ways to read the same schema. `names` is the shape of the database,
     `keys` is what joins to what, `fields` is the whole thing. */
  var VIEWS = ['names', 'keys', 'fields'];

  FF.erViews = VIEWS;

  function has(list, id) { return list.indexOf(id) >= 0; }

  /* Past this many boxes a diagram drawn at full size is a wall, so the fields
     view starts counting columns instead of listing all of them. */
  var COMPACT_AT = 20, COMPACT_ROWS = 8;

  function isKey(a) { return !!(a.pk || a.fk || a.uniq || a.ref); }

  /* Which attributes a view shows. `keys` keeps anything that takes part in
     identity or a join, because a box showing neither is not worth drawing. A
     code model has no keys at all — nothing declared one — so what it shows
     there is the fields that point at another record, which is the nearest thing
     it honestly has. */
  function pickAttrs(e, view, compact) {
    if (view === 'names') return [];
    if (view === 'keys') return e.attrs.filter(isKey);
    if (!compact) return e.attrs;
    var keys = e.attrs.filter(isKey);
    var rest = e.attrs.filter(function (a) { return !isKey(a); });
    return keys.concat(rest.slice(0, Math.max(0, COMPACT_ROWS - keys.length)));
  }

  /* A junction table is two foreign keys and nothing else, so at the level where
     only names are shown it is the many-to-many it stands for. The edge keeps the
     table's name as its label — the abstraction is reversible by eye. */
  function collapse(ents, rels) {
    var byId = {}, drop = {}, out = [];
    ents.forEach(function (e) { byId[e.id] = e; });

    var junctions = ents.filter(function (e) { return e.assoc && e.pair; });
    junctions.forEach(function (j) { drop[j.id] = 1; });

    /* An explicit N:M that already names its join table survives; the two halves
       it was declared alongside do not. */
    rels.forEach(function (r) {
      if (drop[r.from] || drop[r.to]) return;
      out.push(r);
    });
    junctions.forEach(function (j) {
      var pair = j.pair;
      if (!pair || pair.length !== 2) return;
      var a = pair[0], b = pair[1];
      var already = out.some(function (r) {
        return r.kind === 'N:M' &&
          ((r.from === a && r.to === b) || (r.from === b && r.to === a));
      });
      if (already) return;
      var half = rels.filter(function (r) { return r.from === j.id; });
      out.push({
        id: j.id + '-nm', from: a, to: b, kind: 'N:M', label: j.name, also: [],
        via: 'join table ' + (j.table || j.name), req: false, through: j.name,
        throughId: j.id, identifying: false, cols: [], refCols: [], source: j.source,
        inferred: half.some(function (r) { return r.inferred; }),
        code: half.some(function (r) { return r.code; }),
        evidence: j.evidence, conf: j.conf,
        why: 'both halves of ' + (j.table || j.name) + ' are foreign keys, so it is ' +
             'the join table of a many-to-many and is folded into one line here',
        colGuess: false, file: j.file, line: j.line, synth: true
      });
    });
    return { ents: ents.filter(function (e) { return !drop[e.id]; }), rels: out };
  }

  /* Focus keeps one box, everything one edge away from it, and only the edges that
     touch it. Anything further out is a different conversation. */
  function around(ents, rels, id) {
    var keep = [id];
    rels.forEach(function (r) {
      if (r.from === id && !has(keep, r.to)) keep.push(r.to);
      if (r.to === id && !has(keep, r.from)) keep.push(r.from);
    });
    return {
      ents: ents.filter(function (e) { return has(keep, e.id); }),
      rels: rels.filter(function (r) { return r.from === id || r.to === id; })
    };
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  /* `code` is opt-in, and deliberately so. A project with no schema in it has no
     ER diagram, and filling the frame with whatever interfaces it happened to
     declare would answer a question nobody asked with something that looks like a
     database. So the code model is offered and then shown on request. */
  /* `rows` overrides the compact threshold: 'compact' always folds the column
     list to its keys, 'full' never does, and anything else (including nothing,
     which is what every caller before this argument existed passes) keeps the
     size-based default. */
  FF.buildER = function (proj, view, focus, code, rows) {
    var m = FF.extractSchema(proj);
    view = has(VIEWS, view) ? view : 'keys';
    var mode = m ? m.mode : 'empty';

    if (!m || !m.entities.length) {
      return { view: view, focus: '', nodes: [], links: [], empty: true,
               mode: 'empty', code: false, offer: false, compact: false,
               note: 'No database schema detected.',
               notes: m ? m.notes : [], summary: m ? m.summary : '',
               from: m ? m.from : '' };
    }
    if (mode === 'code-model' && !code) {
      var n0 = m.entities.length;
      return { view: view, focus: '', nodes: [], links: [], empty: true,
               mode: mode, code: false, offer: true, compact: false,
               note: 'No database schema detected. ' +
                     plural(n0, 'record type was', 'record types were') +
                     ' found in the code — show code type relationships to see them.',
               notes: m.notes, summary: m.summary, from: m.from };
    }
    code = mode === 'code-model';

    var ents = m.entities, rels = m.rels, hid = 0;
    if (view === 'names') {
      var c = collapse(ents, rels);
      hid = ents.length - c.ents.length;
      ents = c.ents; rels = c.rels;
    }

    var focused = focus && ents.some(function (e) { return e.id === focus; });
    if (focused) {
      var n = around(ents, rels, focus);
      hid = 0;
      ents = n.ents; rels = n.rels;
    }

    var keep = {}, compact = rows === 'compact' ? true
                          : rows === 'full' ? false
                          : ents.length > COMPACT_AT;
    ents.forEach(function (e) { keep[e.id] = 1; });

    var nodes = ents.map(function (e) {
      var attrs = pickAttrs(e, view, compact);
      return {
        id: e.id, name: e.name, table: e.table, kind: e.kind, source: e.source,
        file: e.file, line: e.line, deg: e.deg,
        assoc: !!e.assoc, junction: !!e.junction, weak: !!e.weak,
        external: !!e.external, abstract: !!e.abstract, notes: e.notes,
        evidence: e.evidence || '', conf: e.conf || 0, pkEv: e.pkEv || 'unsupported',
        pkCols: e.pkCols || [], score: e.score || 0, code: code,
        total: e.attrs.length + (e.moreAttrs || 0), shown: attrs.length,
        attrs: attrs.map(function (a) {
          return { name: a.name, type: a.type, pk: !!a.pk, fk: a.fk || '',
                   ref: a.ref || '', uniq: !!a.uniq, req: !!a.req, opt: !!a.opt,
                   list: !!a.list, note: a.note || '',
                   evidence: a.evidence || '', conf: a.conf || 0 };
        })
      };
    });

    var links = rels.filter(function (r) { return keep[r.from] && keep[r.to]; })
      .map(function (r) {
        return { id: r.id, from: r.from, to: r.to, kind: r.kind,
                 label: r.label || '', also: r.also || [], req: !!r.req,
                 identifying: !!r.identifying, inferred: !!r.inferred,
                 colGuess: !!r.colGuess, cols: r.cols || [], refCols: r.refCols || [],
                 through: r.through || '', code: !!r.code, why: r.why || '',
                 evidence: r.evidence || '', conf: r.conf || 0,
                 synth: !!r.synth, via: r.via || '', source: r.source || '',
                 file: r.file || '', line: r.line || 0 };
      });

    var bits = code
      ? [plural(nodes.length, 'record type', 'record types'),
         plural(links.length, 'association', 'associations'),
         'no database schema — nothing here is a key']
      : [plural(nodes.length, 'entity', 'entities'),
         plural(links.length, 'relationship', 'relationships')];
    if (hid) bits.push(plural(hid, 'join table folded in', 'join tables folded in'));
    if (focused) bits.push('focused on ' + (nodes.filter(function (x) {
      return x.id === focus; })[0] || { name: '' }).name);
    if (compact) bits.push('compact — select a box for its full column list');
    var soft = links.filter(function (r) { return r.inferred && !r.code; }).length;
    if (soft) bits.push(plural(soft, 'inferred edge (dashed)', 'inferred edges (dashed)'));
    /* First, not last, and in the count's own words: a reader who is shown 240 of
       380 tables and told so at the end of a list of niceties has still been misled
       about what is on the screen. */
    if (m.dropped) {
      bits.unshift('incomplete — ' + m.entities.length + ' of ' + m.found +
                   ' entities displayed (capped)');
    }

    return { view: view, focus: focused ? focus : '', nodes: nodes, links: links,
             empty: false, mode: mode, code: code, offer: false, compact: compact,
             note: bits.join(' · '), notes: m.notes,
             summary: m.summary, from: m.from };
  };

  /* ---------- geometry --------------------------------------------------- */

  /* Measured with a canvas when there is one, and by average glyph width when
     there is not, so the layout can be checked under node. */
  var _m;
  function measure(s, font) {
    if (_m === undefined) {
      _m = null;
      if (typeof document !== 'undefined' && document.createElement) {
        try { _m = document.createElement('canvas').getContext('2d'); } catch (e) { _m = null; }
      }
    }
    if (!_m) return String(s).length * (font && /9px|10px/.test(font) ? 5.4 : 6.6);
    _m.font = font || '12px sans-serif';
    return _m.measureText(String(s)).width;
  }

  var MARGIN = 46, X_GAP = 62, Y_GAP = 104, COMP_GAP = 132;
  var HEAD_LINE = 17, ROW = 17, PAD = 8, GUT = 25, TYPE_GAP = 16;
  var MIN_W = 150, MAX_W = 330;
  var F_NAME = '650 13px sans-serif', F_ATTR = '12px sans-serif';
  var F_TYPE = '11px sans-serif', F_GUT = '650 9px monospace';

  /* `→` rather than `FK` for a code-model reference: the database never agreed to
     enforce it, and a badge that says FK would be claiming it did. */
  function badge(a) {
    return a.pk && a.fk ? 'PF' : a.pk ? 'PK' : a.fk ? 'FK'
         : a.ref ? '→' : a.uniq ? 'U' : '';
  }

  function typeOf(a) {
    return (a.type || '') + (a.list && !/\[\]$/.test(a.type || '') ? '[]' : '');
  }

  /* A box is as wide as its widest row and no wider than MAX_W, so one 90-character
     type cannot stretch the whole diagram. Fonts are never reduced — an unreadable
     label is not a smaller diagram, it is a worse one — so a crowded schema is
     narrowed and shortened instead. */
  function shape(n, view, compact) {
    var cap = compact ? 258 : MAX_W;
    var title = FF.wrapText(n.name + (n.table && n.table !== n.name ? '  (' + n.table + ')' : ''), 26);
    if (title.length > 2) title = [title[0], title[1].slice(0, 24) + '…'];
    var w = 0;
    title.forEach(function (l) { w = Math.max(w, measure(l, F_NAME) + 32); });

    /* Where the box came from, on the box. A reader deciding whether to trust a
       table should not have to click it: the reader that produced it and the
       confidence that reader carries are the two facts that decide it, so they sit
       under the name. The file and line are one hover away in the <title>, and the
       code model keeps none of it — `evidence` there would read as a claim about a
       schema that was never declared. */
    var sub = [];
    if (!n.code && n.source) {
      sub.push(FF.srcLabel(n.source) + ' · ' + (n.conf || 0).toFixed(2));
    }
    if (view === 'names' && n.total) {
      sub.push(n.total + (n.total === 1 ? ' field' : ' fields'));
    } else if (n.shown < n.total) sub.push('+' + (n.total - n.shown) + ' more');
    sub.forEach(function (s) { w = Math.max(w, measure(s, F_TYPE) + 30); });

    var rows = n.attrs.map(function (a) {
      var nm = a.name + (a.req && !a.pk ? ' *' : a.opt ? '?' : '');
      var ty = typeOf(a);
      var need = GUT + measure(nm, F_ATTR) + (ty ? TYPE_GAP + measure(ty, F_TYPE) : 0) + 20;
      w = Math.max(w, need);
      return { key: a.name,
               name: nm, type: ty, badge: badge(a), pk: a.pk, fk: a.fk, ref: a.ref,
               uniq: a.uniq, req: a.req, note: a.note };
    });

    var head = PAD + title.length * HEAD_LINE + sub.length * 13 + PAD;
    var h = head + (rows.length ? 6 + rows.length * ROW + 7 : 0);
    var W = Math.min(cap, Math.max(MIN_W, Math.round(w)));

    /* A row wider than the box it landed in has to give something up, and it is
       the type that goes: the column name is what a reader came for. Done here
       rather than in the renderer so the box the layout measured is the box that
       gets drawn. */
    rows.forEach(function (r) {
      var room = W - GUT - 20;
      if (measure(r.name, F_ATTR) > room) r.name = clip(r.name, room, F_ATTR);
      room -= measure(r.name, F_ATTR) + TYPE_GAP;
      if (r.type && measure(r.type, F_TYPE) > room) {
        r.type = room < 20 ? '' : clip(r.type, room, F_TYPE);
      }
    });

    return { w: W, h: h, head: head, title: title, sub: sub, rows: rows };
  }

  function clip(s, room, font) {
    var out = String(s);
    while (out.length > 1 && measure(out + '…', font) > room) out = out.slice(0, -1);
    return out + '…';
  }

  /* Ranks come from a breadth-first walk out of the busiest box in each connected
     part of the schema, which puts the table everything joins to at the top and
     its satellites on the row below. It is not a general graph layout; it is the
     one that matches how a schema is actually shaped. */
  function rank(nodes, links) {
    var adj = {}, seen = {}, comps = [], deg = {};
    nodes.forEach(function (n) { adj[n.id] = []; deg[n.id] = n.deg; });
    links.forEach(function (l) {
      if (l.from === l.to || !adj[l.from] || !adj[l.to]) return;
      if (adj[l.from].indexOf(l.to) < 0) adj[l.from].push(l.to);
      if (adj[l.to].indexOf(l.from) < 0) adj[l.to].push(l.from);
    });

    var order = nodes.slice().sort(function (a, b) {
      return (b.deg - a.deg) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    });

    order.forEach(function (seed) {
      if (seen[seed.id]) return;
      var rows = [[seed.id]], q = [seed.id], d = {};
      seen[seed.id] = 1; d[seed.id] = 0;
      while (q.length) {
        var id = q.shift();
        /* Neighbours are visited busiest first so the wide fan-outs settle near
           the middle of their row rather than at one edge. */
        adj[id].slice().sort(function (a, b) { return (deg[b] || 0) - (deg[a] || 0); })
          .forEach(function (nx) {
            if (seen[nx]) return;
            seen[nx] = 1; d[nx] = d[id] + 1;
            (rows[d[nx]] || (rows[d[nx]] = [])).push(nx);
            q.push(nx);
          });
      }
      comps.push(rows);
    });
    return { comps: comps, adj: adj };
  }

  /* Barycentre ordering: a box sits above the average position of the boxes it
     joins to on the neighbouring row, which is what stops the lines crossing each
     other for no reason. Four sweeps is where the picture stops changing. */
  function untangle(rows, adj) {
    function sweep(from, to) {
      var pos = {};
      rows[from].forEach(function (id, i) { pos[id] = i; });
      var seat = {};
      rows[to].forEach(function (id, i) {
        var ns = adj[id].filter(function (x) { return pos[x] !== undefined; });
        var s = 0;
        ns.forEach(function (x) { s += pos[x]; });
        seat[id] = ns.length ? s / ns.length : i;
      });
      /* Ties keep their old order, so the result does not depend on the sort. */
      var was = {};
      rows[to].forEach(function (id, i) { was[id] = i; });
      rows[to].sort(function (a, b) { return (seat[a] - seat[b]) || (was[a] - was[b]); });
    }
    for (var pass = 0; pass < 4; pass++) {
      for (var r = 1; r < rows.length; r++) sweep(r - 1, r);
      for (var q = rows.length - 2; q >= 0; q--) sweep(q + 1, q);
    }
  }

  function rowWidth(ids, box) {
    var w = 0;
    ids.forEach(function (id, i) { w += box[id].w + (i ? X_GAP : 0); });
    return w;
  }

  function f(v) { return Math.round(v * 100) / 100; }

  /* Where a line from the centre of `n` heading `dx,dy` crosses its border. Lines
     are clipped to the box so the cardinality glyph lands on the edge, which is
     where crow's-foot notation puts it. */
  function edgeOf(n, dx, dy, ox, oy) {
    var hw = n.w / 2 + 1, hh = n.h / 2 + 1, t = Infinity;
    if (dx) {
      var tx = ((dx > 0 ? hw : -hw) - (ox - n.cx)) / dx;
      if (tx > 0) t = Math.min(t, tx);
    }
    if (dy) {
      var ty = ((dy > 0 ? hh : -hh) - (oy - n.cy)) / dy;
      if (ty > 0) t = Math.min(t, ty);
    }
    if (!isFinite(t)) t = 0;
    return { x: ox + dx * t, y: oy + dy * t };
  }

  /* Which glyph goes on each end. The child end of a one-to-many is "zero or
     more" — a parent row with no children is not a violation of anything — and
     the parent end is "exactly one" only when the foreign key was declared NOT
     NULL. Anything softer than that is drawn as "zero or one".

     A code-model association gets no glyph at all. A field of type `User` says
     nothing about how many rows there are, and crow's foot has no symbol for "we
     do not know", so drawing one would be inventing the answer. */
  function ends(l) {
    if (l.code) return ['none', 'none'];
    if (l.kind === 'N:M') return ['many-opt', 'many-opt'];
    if (l.kind === '1:1') return ['one-opt', l.req ? 'one' : 'one-opt'];
    return ['many-opt', l.req ? 'one' : 'one-opt'];
  }

  /* The same reading, in text, for anything that has to say out loud what the
     line says — the details panel, a tooltip, a test. Kept here so there is one
     definition of what a relationship means and not two that can drift. */
  var LEFT = { 'many-opt': '}o', 'one-opt': '|o', one: '||', none: '--' };
  var RIGHT = { 'many-opt': 'o{', 'one-opt': 'o|', one: '||', none: '--' };
  var WORDS = { 'many-opt': 'zero or more', 'one-opt': 'zero or one',
                one: 'exactly one', none: 'an unknown number of' };

  FF.erEnds = ends;
  FF.erNotation = function (l) {
    var e = ends(l);
    return { text: LEFT[e[0]] + '--' + RIGHT[e[1]],
             from: WORDS[e[0]], to: WORDS[e[1]], ends: e,
             kind: l.code ? 'association' : l.kind };
  };

  /* A relationship from a table to itself has no second box to aim at, so it is
     drawn as a bracket off the right-hand side. The bracket is pushed out past
     whatever already sits there: a self-relation routed straight through the next
     table along is a worse diagram than a wider one. */
  function loopOf(l, n, i, solid) {
    var y1 = n.y + n.h * 0.32, y2 = n.y + n.h * 0.68;
    var x = n.x + n.w, out = 34 + i * 16, mid = (y1 + y2) / 2;
    var lw = Math.round(measure(l.label || '', F_TYPE) + 12);
    /* The bracket grows only past the boxes it actually runs into, repeating because
       each push can bring another box into reach: clearing every box further right
       that happens to share these rows, which is what the one-shot sweep did, stretched
       a single loop clean across the canvas and dragged its two stubs through
       everything in between. */
    for (var pass = 0; pass < solid.length; pass++) {
      var grew = false;
      solid.forEach(function (s) {
        if (s.id === n.id || s.x + s.w <= x || s.x > x + out) return;
        if (s.y + s.h < y1 - 10 || s.y > y2 + 10) return;
        var want = s.x + s.w - x + 26;
        if (want > out) { out = want; grew = true; }
      });
      if (!grew) break;
    }
    /* Beside the bracket, else above the box, else below it. Nothing moves a loop's
       label afterwards — the relaxation pass skips these — and pushing the bracket
       itself clear of a neighbour is worse than moving one word, since that drags both
       stubs across whatever the bracket was avoiding. */
    var ly = mid;
    [mid, n.y - 8, n.y + n.h + 14].some(function (cand) {
      var box = { x: x + out + 7, y: cand - 8, w: lw, h: 16 };
      var free = solid.every(function (s) { return !overlaps(box, s, -2); });
      if (free) ly = cand;
      return free;
    });
    var g = baseLink(l);
    g.self = true;
    g.d = 'M ' + f(x) + ' ' + f(y1) + ' H ' + f(x + out) + ' V ' + f(y2) + ' H ' + f(x);
    g.x1 = x; g.y1 = y1; g.x2 = x; g.y2 = y2;
    g.ux = 1; g.uy = 0; g.vx = 1; g.vy = 0;
    g.sx1 = x + out; g.sy1 = y1; g.sx2 = x + out; g.sy2 = y2;
    g.lx = x + out + 7; g.ly = ly; g.anchor = 'start';
    g.lw = lw;
    g.right = x + out + 14 + (l.label ? g.lw : 0);
    return g;
  }

  function baseLink(l) {
    return { id: l.id, from: l.from, to: l.to, kind: l.kind, label: l.label || '',
             also: l.also || [], req: !!l.req, identifying: !!l.identifying,
             inferred: !!l.inferred, colGuess: !!l.colGuess, cols: l.cols || [],
             refCols: l.refCols || [], code: !!l.code, why: l.why || '',
             evidence: l.evidence || '', conf: l.conf || 0,
             through: l.through || '', synth: !!l.synth, via: l.via || '',
             source: l.source || '', file: l.file || '', line: l.line || 0,
             ends: ends(l), self: false, routed: false, right: 0 };
  }

  /* `ux,uy` points from the child end back along the line, `vx,vy` the same at the
     parent end: each cardinality glyph is drawn facing away from the box it sits
     on, so both ends need their own direction. `sx1..sy2` is the segment the label
     rides on, which is the whole line here and the middle run of a routed edge. */
  function geom(l, a, b, off) {
    var dx = b.cx - a.cx, dy = b.cy - a.cy;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var px = -dy / len, py = dx / len;
    var p = edgeOf(a, dx, dy, a.cx + px * off, a.cy + py * off);
    var q = edgeOf(b, -dx, -dy, b.cx + px * off, b.cy + py * off);
    var ex = q.x - p.x, ey = q.y - p.y;
    var el = Math.sqrt(ex * ex + ey * ey) || 1;

    var g = baseLink(l);
    g.x1 = p.x; g.y1 = p.y; g.x2 = q.x; g.y2 = q.y;
    g.sx1 = p.x; g.sy1 = p.y; g.sx2 = q.x; g.sy2 = q.y;
    g.d = 'M ' + f(p.x) + ' ' + f(p.y) + ' L ' + f(q.x) + ' ' + f(q.y);
    g.ux = ex / el; g.uy = ey / el;
    g.vx = -g.ux; g.vy = -g.uy;
    g.px = px; g.py = py;
    g.anchor = 'middle';
    g.lw = Math.round(measure(l.label || '', F_TYPE) + 12);
    g.t = off ? 0.36 : 0.5;
    g.lo = off ? 13 : -11;
    var at = place(g, g.t, 0);
    g.lx = at.lx; g.ly = at.ly;
    return g;
  }

  function place(g, t, k) {
    var lx = g.sx1 + (g.sx2 - g.sx1) * t + g.px * (g.lo + k);
    var ly = g.sy1 + (g.sy2 - g.sy1) * t + g.py * (g.lo + k);
    return { lx: lx, ly: ly, x: lx - g.lw / 2, y: ly - 8, w: g.lw, h: 16 };
  }

  /* Does a straight run cross a box? Liang–Barsky, so a line that only clips a
     corner counts, which is what a reader sees. */
  function hitsBox(x1, y1, x2, y2, s, pad) {
    var dx = x2 - x1, dy = y2 - y1, lo = 0, hi = 1;
    var bx = s.x - pad, by = s.y - pad, bw = s.w + pad * 2, bh = s.h + pad * 2;
    var p = [-dx, dx, -dy, dy], q = [x1 - bx, bx + bw - x1, y1 - by, by + bh - y1];
    for (var i = 0; i < 4; i++) {
      if (!p[i]) { if (q[i] < 0) return false; continue; }
      var t = q[i] / p[i];
      if (p[i] < 0) { if (t > lo) lo = t; } else if (t < hi) hi = t;
    }
    return lo <= hi;
  }

  function blocked(x1, y1, x2, y2, solid, a, b) {
    for (var i = 0; i < solid.length; i++) {
      var s = solid[i];
      if (s.id === a || s.id === b) continue;
      if (hitsBox(x1, y1, x2, y2, s, 3)) return true;
    }
    return false;
  }

  /* The horizontal strips no box occupies. Rows leave one between every pair of
     them, and a line that has to get past a third box can use one without
     crossing anything at all. */
  function bandsOf(nodes) {
    var iv = nodes.map(function (n) { return [n.y, n.y + n.h]; })
                  .sort(function (a, b) { return a[0] - b[0]; });
    var out = [], end = null;
    iv.forEach(function (s) {
      if (end !== null && s[0] > end + 26) out.push([end, s[0]]);
      end = end === null ? s[1] : Math.max(end, s[1]);
    });
    if (end !== null) out.push([end, end + Y_GAP]);
    return out;
  }

  /* An edge whose straight line runs through a third box is re-routed through one
     of those strips: out of the child, along the strip, into the parent. Three
     right angles and nothing crossed. When no strip will serve, the straight line
     stays — one honest crossing beats a corridor that is not there. */
  function route(g, a, b, solid, bands, off) {
    var top = a.cy <= b.cy ? a : b, bot = a.cy <= b.cy ? b : a;
    var lo = top.y + top.h, hi = bot.y, band = null;
    bands.forEach(function (v) {
      if (v[1] <= lo + 1 || v[0] >= hi - 1) return;
      if (!band || v[1] - v[0] > band[1] - band[0]) band = v;
    });
    /* Two boxes on the same row have no strip between them, so the first one under
       the row they share is used instead. */
    if (!band) {
      var floor = Math.max(a.y + a.h, b.y + b.h);
      bands.forEach(function (v) {
        if (v[0] < floor - 1) return;
        if (!band || v[0] < band[0]) band = v;
      });
    }
    if (!band) return false;

    var mid = (band[0] + band[1]) / 2;
    var y = Math.round(Math.min(band[1] - 8, Math.max(band[0] + 8, mid + off)));
    var ax = clampX(a, b.cx), bx = clampX(b, a.cx);
    var ay = y > a.cy ? a.y + a.h : a.y, by = y > b.cy ? b.y + b.h : b.y;
    if (blocked(ax, ay, ax, y, solid, a.id, b.id) ||
        blocked(ax, y, bx, y, solid, a.id, b.id) ||
        blocked(bx, y, bx, by, solid, a.id, b.id)) return false;

    g.d = 'M ' + f(ax) + ' ' + f(ay) + ' V ' + f(y) + ' H ' + f(bx) + ' V ' + f(by);
    g.x1 = ax; g.y1 = ay; g.x2 = bx; g.y2 = by;
    g.ux = 0; g.uy = y > a.cy ? 1 : -1;
    g.vx = 0; g.vy = y > b.cy ? 1 : -1;
    g.sx1 = ax; g.sy1 = y; g.sx2 = bx; g.sy2 = y;
    g.px = 0; g.py = -1; g.lo = 11; g.t = 0.5;
    g.routed = true;
    var at = place(g, g.t, 0);
    g.lx = at.lx; g.ly = at.ly;
    return true;
  }

  function clampX(n, x) {
    return Math.round(Math.min(n.x + n.w - 14, Math.max(n.x + 14, x)));
  }

  function overlaps(a, b, pad) {
    return a.x < b.x + b.w - pad && b.x < a.x + a.w - pad &&
           a.y < b.y + b.h - pad && b.y < a.y + a.h - pad;
  }

  /* Each label is placed knowing only its own line, and the boxes are painted
     after the labels, so in a dense schema a few would be half-hidden under a
     neighbour. Slide the offenders along their own line and then sideways, keeping
     the cheapest spot: a collision costs far more than the distance moved, so a
     label already sitting clear does not budge. */
  var SLIDE = [0, -0.1, 0.1, -0.19, 0.19, -0.28, 0.28];

  function relax(links, nodes) {
    var solid = nodes.map(function (n) { return { x: n.x, y: n.y, w: n.w, h: n.h }; });
    var done = [];
    links.forEach(function (g) {
      if (!g.label || g.self) return;
      var side = g.lo < 0 ? -1 : 1, best = null, cheap = Infinity;
      SLIDE.forEach(function (dt) {
        var t = g.t + dt;
        if (t < 0.14 || t > 0.86) return;
        [0, 10, 20, 30, -10, -22].forEach(function (dk) {
          var at = place(g, t, side * dk);
          var cost = Math.abs(dt) * 34 + Math.abs(dk) * 0.16 + (dk < 0 ? 6 : 0);
          solid.forEach(function (s) { if (overlaps(at, s, -2)) cost += 46; });
          done.forEach(function (d) { if (overlaps(at, d, 1)) cost += 30; });
          if (cost < cheap) { cheap = cost; best = at; }
        });
      });
      if (best) { g.lx = best.lx; g.ly = best.ly; done.push(best); }
    });
  }

  function pairKey(l) {
    return l.from < l.to ? l.from + ' ' + l.to : l.to + ' ' + l.from;
  }

  /* One connected part of the schema, laid out against its own origin so the parts
     can be arranged afterwards without measuring anything a second time. */
  function block(rows, by) {
    var w = 0, y = 0, put = [];
    rows.forEach(function (ids) { w = Math.max(w, rowWidth(ids, by)); });
    rows.forEach(function (ids) {
      var tall = 0;
      ids.forEach(function (id) { tall = Math.max(tall, by[id].h); });
      var x = (w - rowWidth(ids, by)) / 2;
      ids.forEach(function (id) {
        put.push({ n: by[id], x: x, y: y + (tall - by[id].h) / 2 });
        x += by[id].w + X_GAP;
      });
      y += tall + Y_GAP;
    });
    return { w: w, h: Math.max(0, y - Y_GAP), put: put };
  }

  FF.layoutER = function (model) {
    var nodes = model.nodes.map(function (n) {
      var s = shape(n, model.view, model.compact);
      return { id: n.id, name: n.name, table: n.table, kind: n.kind,
               source: n.source, file: n.file, line: n.line, deg: n.deg,
               assoc: n.assoc, junction: n.junction, weak: n.weak,
               external: n.external, abstract: n.abstract, notes: n.notes,
               attrs: n.attrs, evidence: n.evidence, conf: n.conf,
               pkEv: n.pkEv, pkCols: n.pkCols, code: n.code,
               total: n.total, shown: n.shown,
               title: s.title, sub: s.sub, rows: s.rows, head: s.head,
               w: s.w, h: s.h, x: 0, y: 0, cx: 0, cy: 0 };
    });

    var by = {};
    nodes.forEach(function (n) { by[n.id] = n; });

    /* Each connected part of the schema is ranked and ordered on its own and the
       parts are then stacked, because a table that joins to nothing has no place
       in somebody else's rows. */
    var r = rank(nodes, model.links);
    var blocks = r.comps.map(function (rows) {
      untangle(rows, r.adj);
      return block(rows, by);
    });

    /* The parts are then shelved left to right rather than simply stacked: a schema
       often has one busy cluster and a handful of two-box islands, and stacking
       those turns a diagram that would fit on a screen into a mile-long column.
       The shelf is as wide as the drawing needs — a fifty-table schema forced into
       760px is the mile-long column again — so the span grows with the total area
       and lands near a screen's proportions. */
    var wide = 480, area = 0;
    blocks.forEach(function (b) {
      wide = Math.max(wide, b.w);
      area += (b.w + COMP_GAP) * (b.h + COMP_GAP);
    });
    var span = Math.max(wide, 760, Math.round(Math.sqrt(area * 1.9)));

    var x = 0, y = MARGIN, tall = 0, used = 0;
    blocks.forEach(function (b, i) {
      if (i && x + COMP_GAP + b.w > span) { y += tall + COMP_GAP; x = 0; tall = 0; }
      else if (i) x += COMP_GAP;
      b.put.forEach(function (p) {
        var n = p.n;
        n.x = Math.round(MARGIN + x + p.x);
        n.y = Math.round(y + p.y);
        n.cx = n.x + n.w / 2;
        n.cy = n.y + n.h / 2;
      });
      x += b.w;
      used = Math.max(used, x);
      tall = Math.max(tall, b.h);
    });

    var width = used + MARGIN * 2;
    var height = Math.max(MARGIN * 2, y + tall + MARGIN);
    /* Nothing to lay out still needs a canvas to say so on, and one sized to the
       margins alone would scale that sentence up to fill the screen. */
    if (!nodes.length) { width = 560; height = 200; }

    /* Two tables can be joined twice — a message has a sender and a recipient —
       and one line drawn over another reads as a single relationship, so every
       edge in a bundle is pushed off the centre line by a fixed step. The order
       is the model's, so the same schema always spreads the same way. */
    var count = {}, seen = {}, loops = {};
    model.links.forEach(function (l) {
      if (!by[l.from] || !by[l.to] || l.from === l.to) return;
      var k = pairKey(l);
      count[k] = (count[k] || 0) + 1;
    });

    var links = [], bands = bandsOf(nodes);
    model.links.forEach(function (l) {
      var a = by[l.from], b = by[l.to];
      if (!a || !b) return;
      if (l.from === l.to) {
        loops[l.from] = loops[l.from] || 0;
        links.push(loopOf(l, a, loops[l.from]++, nodes));
        return;
      }
      var k = pairKey(l), n = count[k], i = seen[k] = (seen[k] || 0) + 1;
      var off = (i - 1 - (n - 1) / 2) * 18;
      var g = geom(l, a, b, off);
      /* A line drawn straight through a third table reads as though it joined to
         it, so anything in the way sends the edge round through a clear strip. */
      if (blocked(g.x1, g.y1, g.x2, g.y2, nodes, a.id, b.id)) {
        route(g, a, b, nodes, bands, off * 0.6);
      }
      links.push(g);
    });
    relax(links, nodes);

    /* Self-relationship brackets, re-routed edges and the labels the relaxation
       moved all hang off the rows that were laid out, so the canvas is measured
       from the drawing and not from the rows. */
    var right = width - MARGIN, low = height - MARGIN;
    links.forEach(function (g) {
      if (g.right) right = Math.max(right, g.right);
      if (g.label) {
        right = Math.max(right, g.lx + (g.anchor === 'start' ? g.lw : g.lw / 2));
        low = Math.max(low, g.ly + 12);
      }
      if (g.routed) {
        low = Math.max(low, g.sy1 + 12);
        right = Math.max(right, g.sx1, g.sx2);
      }
    });
    width = Math.max(width, Math.round(right) + MARGIN);
    height = Math.max(height, Math.round(low) + MARGIN);

    return { width: width, height: height, nodes: nodes, links: links,
             view: model.view, focus: model.focus, note: model.note,
             notes: model.notes, summary: model.summary, from: model.from,
             mode: model.mode || 'database', code: !!model.code,
             offer: !!model.offer, compact: !!model.compact,
             empty: !!model.empty };
  };

  /* ---------- rendering --------------------------------------------------- */

  var NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs, cls) {
    var n = document.createElementNS(NS, tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (cls) n.setAttribute('class', cls);
    return n;
  }

  /* Own pattern id. There is no arrow marker here: crow's-foot notation puts the
     cardinality on the line as a glyph, and a diagram with both an arrowhead and
     a cardinality on the same end is saying the same thing twice, differently. */
  function defs() {
    var d = el('defs');
    var p = el('pattern', { id: 'ff-er-grid', width: 22, height: 22,
                            patternUnits: 'userSpaceOnUse' });
    p.appendChild(el('path', { d: 'M 22 0 L 0 0 0 22' }, 'ff-er-gridline'));
    d.appendChild(p);
    return d;
  }

  /* Crow's-foot glyphs. The symbol nearest the box is the most a row may have —
     a foot for many, a bar for one — and the symbol beyond it is the least: a
     ring for none, a second bar for one. So `}o` is "zero or more", `|o` is
     "zero or one" and `||` is "exactly one", read from the box outwards.
     `ux,uy` points away from the box along the line. */
  var FOOT = 13, PRONG = 6.5, BAR = 6.5;

  function glyph(g, kind, x, y, ux, uy) {
    if (kind === 'none') return;      /* nothing was declared; claim nothing */
    var px = -uy, py = ux;
    function bar(d) {
      g.appendChild(el('line', {
        x1: f(x + ux * d + px * BAR), y1: f(y + uy * d + py * BAR),
        x2: f(x + ux * d - px * BAR), y2: f(y + uy * d - py * BAR) }, 'ff-er-tick'));
    }
    function ring(d) {
      g.appendChild(el('circle', { cx: f(x + ux * d), cy: f(y + uy * d), r: 4 },
                       'ff-er-ring'));
    }
    if (kind === 'many-opt') {
      [PRONG, -PRONG].forEach(function (s) {
        g.appendChild(el('line', { x1: f(x + ux * FOOT), y1: f(y + uy * FOOT),
                                   x2: f(x + px * s), y2: f(y + py * s) }, 'ff-er-foot'));
      });
      ring(FOOT + 7);
    } else if (kind === 'one-opt') { bar(8); ring(16); }
    else { bar(8); bar(15); }
  }

  /* The header band's top corners are rounded to match the box and its bottom two
     are square, because the line under them is what the attributes hang from. */
  function headPath(n) {
    var x = n.x, y = n.y, b = y + n.head;
    return 'M ' + f(x) + ' ' + f(b) + ' V ' + f(y + 7) +
           ' A 7 7 0 0 1 ' + f(x + 7) + ' ' + f(y) +
           ' H ' + f(x + n.w - 7) + ' A 7 7 0 0 1 ' + f(x + n.w) + ' ' + f(y + 7) +
           ' V ' + f(b) + ' Z';
  }

  function text(g, s, x, y, cls, anchor) {
    var t = el('text', { x: f(x), y: f(y) }, cls);
    if (anchor) t.setAttribute('text-anchor', anchor);
    t.textContent = s;
    g.appendChild(t);
    return t;
  }

  /* The whole provenance of one box, on hover, in the export as well as the app:
     what it is, which reader declared it, the file and line that reader was
     looking at, and how much that is worth. A code-model box is described in the
     code model's own words — it has no schema to be confident about. */
  function tip(g, n) {
    var t = el('title'), at = n.file ? n.file + (n.line ? ':' + n.line : '') : 'not recorded';
    t.textContent = n.code
      ? ['Type: ' + n.name, 'Read from: ' + FF.srcLabel(n.source),
         'Source: ' + at].join('\n')
      : ['Entity: ' + (n.table || n.name),
         'Evidence: ' + FF.srcLabel(n.source) + ' (' + n.evidence + ')',
         'Source: ' + at, 'Confidence: ' + (n.conf || 0).toFixed(2)].join('\n');
    g.appendChild(t);
  }

  function drawEntity(g, n, hot) {
    tip(g, n);
    g.appendChild(el('rect', { x: f(n.x), y: f(n.y), width: f(n.w), height: f(n.h),
                               rx: 7, ry: 7 }, 'ff-er-box'));
    /* A weak entity gets the double border the notation gives it: its rows cannot
       be identified without the key of the table it hangs off. */
    if (n.weak) {
      g.appendChild(el('rect', { x: f(n.x + 3.5), y: f(n.y + 3.5),
                                 width: f(n.w - 7), height: f(n.h - 7), rx: 4.5 },
                       'ff-er-weak'));
    }
    g.appendChild(el('path', { d: headPath(n) }, 'ff-er-head'));

    var cx = n.x + n.w / 2;
    n.title.forEach(function (line, i) {
      text(g, line, cx, n.y + PAD + 12 + i * HEAD_LINE, 'ff-er-name', 'middle');
    });
    n.sub.forEach(function (line, i) {
      text(g, line, cx, n.y + PAD + n.title.length * HEAD_LINE + 15 + i * 13,
           'ff-er-sub', 'middle');
    });
    if (n.rows.length) {
      g.appendChild(el('line', { x1: f(n.x), y1: f(n.y + n.head),
                                 x2: f(n.x + n.w), y2: f(n.y + n.head) }, 'ff-er-div'));
    }

    var top = n.y + n.head + 6;
    n.rows.forEach(function (a, i) {
      var base = top + i * ROW + 12;
      /* `is-hot` is the selected relationship's own columns, on both of the boxes
         it joins — the PK/FK path, marked from the link's own column lists rather
         than from the row's printed name, which is decorated and may be clipped. */
      var lit = hot && a.key && hot[a.key] ? ' is-hot' : '';
      if (a.badge) {
        text(g, a.badge, n.x + 7, base,
             'ff-er-badge' + (a.pk ? ' is-pk' : a.ref ? ' is-ref' : '') + lit);
      }
      text(g, a.name, n.x + GUT, base,
           'ff-er-attr' + (a.pk ? ' is-pk' : a.uniq ? ' is-uniq' : '') + lit);
      if (a.type) text(g, a.type, n.x + n.w - 8, base, 'ff-er-type', 'end');
    });
  }

  /* What a selection means, worked out once for the whole drawing: which links
     touch it, which boxes those links land on, and — for a selected relationship —
     which columns on each end hold the key. Everything else is dimmed, so the
     answer to "what is connected to this?" is the part of the picture that is
     still bright. Nothing is dimmed when nothing is selected.

     `hot` is keyed by node id and then by column name: the near end's columns come
     from the link, the far end's from the link if the source named them and from
     the parent's primary key if it did not — which is the same fallback the
     cardinality reasoning uses, so the highlight cannot claim a column the model
     does not have. */
  function pick(lay, sel, selLink) {
    var s = { on: false, sel: sel || '', link: selLink || '',
              near: {}, lit: {}, hot: {} };
    var by = {};
    lay.nodes.forEach(function (n) { by[n.id] = n; });

    if (selLink) {
      var l = lay.links.filter(function (x) { return x.id === selLink; })[0];
      if (l) {
        s.on = true;
        s.lit[l.id] = 1;
        s.near[l.from] = 1; s.near[l.to] = 1;
        var far = (l.refCols && l.refCols.length) ? l.refCols
                : (by[l.to] && by[l.to].pkCols) || [];
        /* `|| {}` and not `= {}`: a self-reference has one node at both ends, and
           the far end's keys have to join the near end's on that one box. */
        s.hot[l.from] = s.hot[l.from] || {};
        s.hot[l.to] = s.hot[l.to] || {};
        (l.cols || []).forEach(function (c) { s.hot[l.from][c] = 1; });
        far.forEach(function (c) { s.hot[l.to][c] = 1; });
        return s;
      }
    }
    if (sel && by[sel]) {
      s.on = true;
      s.near[sel] = 1;
      lay.links.forEach(function (l) {
        if (l.from !== sel && l.to !== sel) return;
        s.lit[l.id] = 1;
        s.near[l.from] = 1; s.near[l.to] = 1;
      });
    }
    return s;
  }

  /* opts: { selectedId, selectedLink, onSelect(id, node), onSelectLink(id, link),
            onOpen(id, node) } */
  FF.renderER = function (svg, lay, opts) {
    opts = opts || {};
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    svg.dataset.w = lay.width;
    svg.dataset.h = lay.height;
    FF.syncViewBox(svg);
    svg.appendChild(defs());

    var vp = el('g', null, 'ff-viewport');
    svg.appendChild(vp);
    vp.appendChild(el('rect', { x: -3000, y: -3000, width: lay.width + 6000,
                                height: lay.height + 6000,
                                fill: 'url(#ff-er-grid)' }, 'ff-grid-bg'));

    var edges = el('g', null, 'ff-edges');
    var labels = el('g', null, 'ff-labels');
    var boxes = el('g', null, 'ff-nodes');
    vp.appendChild(edges); vp.appendChild(labels); vp.appendChild(boxes);

    /* An empty diagram says why it is empty, on the canvas, rather than leaving a
       blank frame for the reader to interpret. Wrapped, because the reason can be
       a sentence and a single centred line would run off both edges. */
    if (!lay.nodes.length) {
      var say = FF.wrapText(lay.note || 'No database schema detected.', 46);
      var y0 = lay.height / 2 - (say.length - 1) * 9;
      say.forEach(function (line, i) {
        text(vp, line, lay.width / 2, y0 + i * 18, 'ff-er-blank', 'middle');
      });
      return vp;
    }

    var hi = pick(lay, opts.selectedId, opts.selectedLink);

    lay.links.forEach(function (l) {
      /* Dashed means the source never said which end holds the key, so the
         cardinality on it was worked out rather than read. A code-model line is
         dashed and paler again: it is a type reference, not a foreign key. */
      var cls = 'ff-er-line' + (l.inferred ? ' is-soft' : '') +
                (l.code ? ' is-code' : '') +
                (l.identifying ? ' is-id' : '') + (l.self ? ' is-self' : '') +
                (l.id === hi.link ? ' is-selected'
                 : hi.lit[l.id] ? ' is-linked'
                 : hi.on ? ' is-dim' : '');
      var g = el('g', { 'data-id': l.id }, cls);
      g.appendChild(el('path', { d: l.d }, 'ff-er-path'));
      glyph(g, l.ends[0], l.x1, l.y1, l.ux, l.uy);
      glyph(g, l.ends[1], l.x2, l.y2, l.vx, l.vy);
      /* A 1.6px line is not a click target. The same path again, fat and invisible,
         is — and it is a .ff-hit, which the exporter strips along with the node hit
         rects, so nothing of it reaches a saved file. Edges are drawn before boxes,
         so this cannot steal a click from a table. */
      if (opts.onSelectLink) {
        g.appendChild(el('path', { d: l.d, fill: 'none', stroke: 'transparent',
                                   'stroke-width': 14, 'pointer-events': 'stroke' },
                         'ff-hit'));
        g.addEventListener('click', function (ev) {
          ev.stopPropagation();
          opts.onSelectLink(l.id, l);
        });
      }
      edges.appendChild(g);

      if (!l.label) return;
      var lx = l.anchor === 'start' ? l.lx - 6 : l.lx - l.lw / 2;
      /* The label rides in a group of its own, drawn after the edges so no later
         path can cross the words, but it carries the edge's class all the same:
         dimming, the selected colour and the click that selects the relationship
         all have to reach the words as well as the line. Somebody aiming at
         `customer_id` is aiming at that relationship, and it is a far larger
         target than a 1.6px stroke. */
      var lg = el('g', { 'data-id': l.id }, cls);
      lg.appendChild(el('rect', { x: f(lx), y: f(l.ly - 9), width: f(l.lw),
                                  height: 17, rx: 4 }, 'ff-er-label-bg'));
      var t = el('text', { x: f(l.lx), y: f(l.ly + 3.5),
                           'text-anchor': l.anchor }, 'ff-er-label');
      t.textContent = l.label;
      lg.appendChild(t);
      if (opts.onSelectLink) {
        lg.addEventListener('click', function (ev) {
          ev.stopPropagation();
          opts.onSelectLink(l.id, l);
        });
      }
      labels.appendChild(lg);
    });

    lay.nodes.forEach(function (n) {
      /* `ff-e-<kind>` rather than `ff-er-<kind>`: a group class that collides with
         one of the shape classes would push that shape's fill and stroke onto
         everything inside it, the text included. */
      var cls = 'ff-er-node ff-e-' + n.kind +
                (n.assoc ? ' is-assoc' : '') + (n.junction ? ' is-junction' : '') +
                (n.code ? ' is-code' : '') + (n.external ? ' is-ext' : '') +
                (n.abstract ? ' is-abstract' : '') +
                (n.id === opts.selectedId ? ' is-selected'
                 : hi.near[n.id] ? ' is-near'
                 : hi.on ? ' is-dim' : '');
      var g = el('g', { 'data-id': n.id }, cls);
      drawEntity(g, n, hi.hot[n.id]);
      /* The hit area sits on top so a click lands on the box and not on one of the
         attribute rows; flowSvgString drops .ff-hit on the way out. */
      g.appendChild(el('rect', { x: f(n.x), y: f(n.y), width: f(n.w), height: f(n.h),
                                 rx: 7, fill: 'transparent' }, 'ff-hit'));
      if (opts.onSelect) {
        g.addEventListener('click', function (ev) {
          ev.stopPropagation();
          opts.onSelect(n.id, n);
        });
      }
      if (opts.onOpen) {
        g.addEventListener('dblclick', function (ev) {
          ev.preventDefault();
          opts.onOpen(n.id, n);
        });
      }
      boxes.appendChild(g);
    });

    return vp;
  };

  /* An exported SVG carries no stylesheet, so the palette travels with the module
     that emits the classes. The flowchart's exporter does the structural work —
     same sized <svg> with one .ff-viewport group — and strips .ff-hit and the grid
     on the way out. */
  var EXPORT_CSS = [
    '.ff-er-box{fill:#ffffff;stroke:#334155;stroke-width:1.6}',
    '.ff-er-head{fill:#eef4ff;stroke:#334155;stroke-width:1.6}',
    '.ff-er-weak{fill:none;stroke:#334155;stroke-width:1}',
    '.ff-er-div{stroke:#334155;stroke-width:1.2}',
    '.ff-e-collection .ff-er-head{fill:#f0fdf4}',
    '.ff-e-model .ff-er-head{fill:#f5f3ff}',
    '.ff-e-class .ff-er-head{fill:#f8fafc}',
    '.is-assoc .ff-er-head{fill:#fff7ed}',
    '.is-junction .ff-er-head{fill:#fef9c3}',
    /* A code model must not read as a database diagram at a glance: no fill of
       its own, a dashed border, and grey text where an entity would be black. */
    '.is-code .ff-er-box{fill:#fcfcfd;stroke:#94a3b8;stroke-dasharray:6 4}',
    '.is-code .ff-er-head{fill:#f8fafc;stroke:#94a3b8;stroke-dasharray:6 4}',
    '.is-code .ff-er-div{stroke:#94a3b8}',
    '.is-code .ff-er-name{fill:#334155}',
    '.is-ext .ff-er-box{stroke-dasharray:5 4;fill:#fbfbfc}',
    '.is-ext .ff-er-head{stroke-dasharray:5 4;fill:#f1f5f9}',
    '.ff-er-name{font:650 13px sans-serif;fill:#0f172a;stroke:none}',
    '.ff-er-sub{font:11px sans-serif;fill:#64748b;stroke:none}',
    '.ff-er-attr{font:12px sans-serif;fill:#1f2937;stroke:none}',
    '.ff-er-attr.is-pk{font-weight:650;text-decoration:underline}',
    '.ff-er-attr.is-uniq{text-decoration:underline;text-decoration-style:dotted}',
    '.ff-er-type{font:11px sans-serif;fill:#64748b;stroke:none}',
    '.ff-er-badge{font:650 9px monospace;fill:#64748b;stroke:none}',
    '.ff-er-badge.is-pk{fill:#1e3a8a}',
    /* The `→` badge is a type reference, not a key: no blue, no weight. */
    '.ff-er-badge.is-ref{font:11px sans-serif;fill:#94a3b8}',
    '.ff-er-path{fill:none;stroke:#334155;stroke-width:1.6}',
    '.is-soft .ff-er-path{stroke-dasharray:6 4;stroke:#64748b}',
    '.is-code .ff-er-path{stroke-dasharray:4 5;stroke:#94a3b8;stroke-width:1.3}',
    '.is-id .ff-er-path{stroke-width:2.6}',
    '.ff-er-foot,.ff-er-tick{stroke:#334155;stroke-width:1.6;fill:none}',
    '.is-soft .ff-er-foot,.is-soft .ff-er-tick{stroke:#64748b}',
    '.ff-er-ring{fill:#ffffff;stroke:#334155;stroke-width:1.5}',
    '.is-soft .ff-er-ring{stroke:#64748b}',
    '.ff-er-label-bg{fill:#ffffffd9;stroke:none}',
    '.ff-er-label{font:500 11px sans-serif;fill:#1f2937;stroke:none}',
    '.ff-er-blank{font:13px sans-serif;fill:#64748b;stroke:none}'
  ].join('\n');

  FF.erSvgString = function (svg) { return FF.flowSvgString(svg, EXPORT_CSS); };

})(window.FF = window.FF || {});
