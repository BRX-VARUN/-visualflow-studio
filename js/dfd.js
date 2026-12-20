/* ==========================================================================
   dfd.js — data-flow diagrams at levels 0, 1 and 2
   --------------------------------------------------------------------------
   A DFD is not a flowchart: it says where data comes from, what transforms it
   and where it settles. So none of it is guessed from control flow. Every
   element traces back to something analyze.js actually found:

     * external entities  <- the I/O channels a file touches
     * data stores        <- the file / database / log channels
     * processes          <- level 0: the whole project
                             level 1: each top-level module
                             level 2: the files inside one chosen module
     * flows              <- module-to-module edges come from the *import graph*,
                             not from proximity, so an arrow means one module
                             really does reference the other.

   Numbering follows the usual convention: 0, then 1..n, then n.1..n.m, with
   stores as D1, D2, … Each process also carries the algorithms detected inside
   it, which is what makes the diagram answer "what runs where".
   ========================================================================== */

(function (FF) {
  'use strict';

  /* `to` labels the entity -> process flow, `from` labels process -> entity.
     Either may be missing: a channel is not always a conversation. Reading
     stdin is the User talking to the process; printing is the process
     answering. `out` shares the `user` box on purpose — same entity id, so a
     program that does both gets one User with an arrow each way, and a report
     script that only prints gets the one arrow that is true of it. */
  var ACTOR = {
    user:   { id:'e-user',   label:'User',         to:'commands / values' },
    out:    { id:'e-user',   label:'User',         from:'results' },
    ui:     { id:'e-user',   label:'User',         to:'interactions',      from:'rendered view' },
    server: { id:'e-client', label:'Client',       to:'HTTP request',      from:'HTTP response' },
    net:    { id:'e-api',    label:'External API', to:'API response',      from:'API request' }
  };

  var STORE = {
    db:   { id:'d-db',   label:'Database',   flow:'records',   both:true },
    file: { id:'d-file', label:'File store', flow:'file data', both:true },
    log:  { id:'d-log',  label:'Log',        flow:'log lines', both:false }
  };

  var ACTOR_ORDER = ['user', 'out', 'ui', 'server', 'net'];
  var STORE_ORDER = ['file', 'db', 'log'];

  /* ---------- modules: the level-1 processes ---------------------------- */

  /* A top-level folder is a module. Loose files at the root are one module of
     their own, listed first because that is usually where the entry point is.

     Only files a flowchart could be drawn from count. A README or a package.json
     is part of the project but it does not transform data, and a DFD that shows
     it as a process is claiming something untrue. */
  FF.dfdModules = function (proj, analysis) {
    var groups = {}, rootFiles = [];
    proj.files.forEach(function (f) {
      if (f.skip) return;
      var a = analysis.files[f.path];
      if (!a || a.error || !a.flowable) return;
      var seg = f.path.indexOf('/') >= 0 ? f.path.slice(0, f.path.indexOf('/')) : '';
      if (!seg) { rootFiles.push(f.path); return; }
      (groups[seg] || (groups[seg] = [])).push(f.path);
    });

    var out = [];
    if (rootFiles.length) {
      out.push({ id: 'm:', name: proj.name + ' (root files)', path: '', files: rootFiles });
    }
    Object.keys(groups).sort().forEach(function (seg) {
      out.push({ id: 'm:' + seg, name: seg + '/', path: seg, files: groups[seg] });
    });
    out.forEach(function (m, i) { m.num = String(i + 1); });
    return out;
  };

  /* ---------- what a set of files touches, and what runs inside it ------ */

  /* `test` and `conc` are real findings but they are not participants in the
     running system, so they never become entities. */
  function channels(analysis, paths) {
    var t = {};
    paths.forEach(function (p) {
      var a = analysis.files[p];
      if (!a || a.error) return;
      Object.keys(a.touches).forEach(function (k) { t[k] = (t[k] || 0) + a.touches[k]; });
    });
    return t;
  }

  /* The algorithm names for a process box, strongest first. Scores add across
     files: a module that implements quicksort in three places is more about
     quicksort than one that mentions it once. */
  function algosFor(analysis, paths, max) {
    var by = {};
    paths.forEach(function (p) {
      var a = analysis.files[p];
      if (!a || a.error) return;
      a.algos.forEach(function (g) {
        by[g.name] = (by[g.name] || 0) + g.score;
      });
    });
    return Object.keys(by)
      .sort(function (x, y) { return by[y] - by[x] || (x < y ? -1 : 1); })
      .slice(0, max || 4);
  }

  function fileName(p) {
    var i = p.lastIndexOf('/');
    return i < 0 ? p : p.slice(i + 1);
  }

  /* ---------- assembling the edges around a process -------------------- */

  /* Entities and stores are shared: two processes that both write the log point
     at the same D3, which is how a DFD shows a store as a shared resource. */
  function Frame() {
    this.nodes = [];
    this.flows = [];
    this.seen = {};
    this.stores = 0;
  }

  Frame.prototype.add = function (n) {
    if (this.seen[n.id]) return this.seen[n.id];
    this.seen[n.id] = n;
    this.nodes.push(n);
    return n;
  };

  Frame.prototype.flow = function (from, to, label, both) {
    var key = from + '>' + to;
    if (this.seen[key]) {
      /* Same pair reached twice — merge rather than stack two arrows. */
      var f = this.seen[key];
      if (both) f.both = true;
      if (label && f.label.indexOf(label) < 0) f.label += ', ' + label;
      return f;
    }
    var nf = { from: from, to: to, label: label || '', both: !!both };
    this.seen[key] = nf;
    this.flows.push(nf);
    return nf;
  };

  /* Store numbers should read D1, D2, D3 in a fixed order rather than in the
     order the processes happen to be wired, so declare them up front. */
  Frame.prototype.declare = function (analysis, paths) {
    var t = channels(analysis, paths), self = this;
    STORE_ORDER.forEach(function (k) {
      if (!t[k] || self.seen[STORE[k].id]) return;
      self.add({ id: STORE[k].id, kind: 'store', num: 'D' + (++self.stores),
                 label: STORE[k].label, sub: '' });
    });
  };

  /* Hang the detected I/O of `paths` off the process `pid`. */
  Frame.prototype.io = function (analysis, paths, pid) {
    var t = channels(analysis, paths), self = this;

    ACTOR_ORDER.forEach(function (k) {
      if (!t[k]) return;
      var spec = ACTOR[k];
      self.add({ id: spec.id, kind: 'entity', num: '', label: spec.label, sub: '' });
      // Only the directions this channel actually carries — see ACTOR.
      if (spec.to) self.flow(spec.id, pid, spec.to, false);
      if (spec.from) self.flow(pid, spec.id, spec.from, false);
    });

    STORE_ORDER.forEach(function (k) {
      if (!t[k]) return;
      var spec = STORE[k];
      var node = self.seen[spec.id];
      if (!node) {
        node = self.add({ id: spec.id, kind: 'store', num: 'D' + (++self.stores),
                          label: spec.label, sub: '' });
      }
      if (spec.both) self.flow(pid, spec.id, spec.flow, true);
      else self.flow(pid, spec.id, spec.flow, false);
    });
  };

  /* ---------- import edges become module-to-module flows ---------------- */

  /* An import is a dependency, and the data moves the other way: the imported
     unit provides, the importing unit consumes. So the arrow points from
     provider to consumer, and its label is what is provided. */
  function groupEdges(edges, keyOf, labelOf) {
    var acc = {};
    edges.forEach(function (e) {
      var consumer = keyOf(e.from), provider = keyOf(e.to);
      if (!consumer || !provider || consumer === provider) return;
      var k = provider + ' > ' + consumer;
      if (!acc[k]) acc[k] = { from: provider, to: consumer, names: {} };
      acc[k].names[labelOf(e)] = 1;
    });
    return Object.keys(acc).map(function (k) {
      var g = acc[k], names = Object.keys(g.names).sort();
      var label = names.slice(0, 2).join(', ');
      if (names.length > 2) label += ' +' + (names.length - 2);
      return { from: g.from, to: g.to, label: label };
    });
  }

  /* Level 2 splits a module into files — unless the module is big, in which case
     its own sub-folders are the honest unit and a 40-box diagram is not. */
  var L2_MAX = 14;

  /* A file directly in the module is named by itself; one further down keeps its
     immediate folder, because `sorting.py` and `sorting.py` in two sub-folders
     would otherwise be two identical boxes. */
  function unitLabel(mod, p) {
    var rest = mod.path ? p.slice(mod.path.length + 1) : p;
    var parts = rest.split('/');
    return parts.length > 1 ? parts[parts.length - 2] + '/' + parts[parts.length - 1] : rest;
  }

  function l2Units(mod) {
    var direct = [], byDir = {};
    mod.files.forEach(function (p) {
      var rest = mod.path ? p.slice(mod.path.length + 1) : p;
      var i = rest.indexOf('/');
      if (i < 0) direct.push(p);
      else {
        var d = rest.slice(0, i);
        (byDir[d] || (byDir[d] = [])).push(p);
      }
    });

    var dirs = Object.keys(byDir).sort();
    var units = [];
    if (mod.files.length <= L2_MAX) {
      mod.files.slice().sort().forEach(function (p) {
        units.push({ key: p, label: unitLabel(mod, p), path: p, files: [p], leaf: true });
      });
      return units;
    }
    direct.sort().forEach(function (p) {
      units.push({ key: p, label: fileName(p), path: p, files: [p], leaf: true });
    });
    dirs.forEach(function (d) {
      var full = mod.path ? mod.path + '/' + d : d;
      units.push({ key: full, label: d + '/', path: full, files: byDir[d], leaf: false });
    });
    return units;
  }

  /* ---------- the model ------------------------------------------------- */

  /* A process with no flow at either end is drawn as a box on its own, and a
     reader cannot tell an unreferenced unit from a diagram that failed to wire
     itself up. So the note says which it is. Nothing is hidden: the file is real
     and it belongs on the diagram — it just has nothing to exchange. */
  function loose(fr, note) {
    var wired = {};
    fr.flows.forEach(function (f) { wired[f.from] = 1; wired[f.to] = 1; });
    var idle = fr.nodes.filter(function (n) {
      return n.kind === 'process' && !wired[n.id];
    });
    if (!idle.length) return note;
    /* Nothing at all was detected: the note it would otherwise carry promises
       exchanges that are not there, so replace it rather than contradict it. */
    if (!fr.flows.length) {
      return 'No input, output or store was detected anywhere in this project, ' +
             'so there is nothing for ' +
             (idle.length === 1 ? 'the process' : 'these processes') + ' to exchange';
    }
    return note + '; ' + (idle.length === 1
      ? idle[0].label + ' has no flows — nothing imports it and it touches no I/O'
      : idle.length + ' units have no flows — nothing imports them and they ' +
        'touch no I/O');
  }

  /* Pure data: no DOM, no geometry. layoutDFD turns this into coordinates and
     renderDFD turns those into SVG, so each stage stays testable on its own. */
  FF.buildDFD = function (proj, analysis, level, focus) {
    var modules = FF.dfdModules(proj, analysis);
    var all = [];
    modules.forEach(function (m) { all = all.concat(m.files); });
    var fr = new Frame();

    if (level === 0 || !modules.length) {
      var p0 = fr.add({ id: 'p0', kind: 'process', num: '0', label: proj.name,
                        sub: algosFor(analysis, all, 4).join(' · '), path: '', files: all });
      fr.declare(analysis, all);
      fr.io(analysis, all, p0.id);
      return { level: 0, title: 'Level 0 — context diagram',
               note: loose(fr, proj.name + ' as a single process, with everything it exchanges data with'),
               nodes: fr.nodes, flows: fr.flows, modules: modules, focus: null };
    }

    if (level === 1) {
      modules.forEach(function (m) {
        fr.add({ id: 'p' + m.num, kind: 'process', num: m.num, label: m.name,
                 sub: algosFor(analysis, m.files, 3).join(' · '),
                 path: m.path, files: m.files });
      });
      var owner = {};
      modules.forEach(function (m) {
        m.files.forEach(function (p) { owner[p] = 'p' + m.num; });
      });
      groupEdges(FF.importGraph(proj, analysis), function (p) { return owner[p]; },
                 function (e) { return fileName(e.to).replace(/\.[^.]+$/, ''); })
        .forEach(function (g) { fr.flow(g.from, g.to, g.label, false); });
      fr.declare(analysis, all);
      modules.forEach(function (m) { fr.io(analysis, m.files, 'p' + m.num); });
      return { level: 1, title: 'Level 1 — modules',
               note: loose(fr, modules.length + (modules.length === 1 ? ' module' : ' modules') +
                     '; arrows between them come from the import graph'),
               nodes: fr.nodes, flows: fr.flows, modules: modules, focus: null };
    }

    /* Level 2 — one module opened up. */
    var mod = null;
    for (var i = 0; i < modules.length; i++) {
      if (modules[i].id === focus || modules[i].path === focus || modules[i].num === focus) {
        mod = modules[i];
      }
    }
    if (!mod) mod = modules[0];

    var units = l2Units(mod), owns = {};
    units.forEach(function (u, k) {
      var id = 'p' + mod.num + '.' + (k + 1);
      u.id = id;
      u.files.forEach(function (p) { owns[p] = id; });
      fr.add({ id: id, kind: 'process', num: mod.num + '.' + (k + 1), label: u.label,
               sub: algosFor(analysis, u.files, 3).join(' · '),
               path: u.path, files: u.files, leaf: u.leaf });
    });

    /* A sibling module that trades data with this one is outside the boundary,
       so it is drawn as an entity — labelled with its level-1 number, which is
       what lets you walk back up to the parent diagram. */
    var sibling = {};
    modules.forEach(function (m) {
      if (m.id === mod.id) return;
      m.files.forEach(function (p) { sibling[p] = m; });
    });
    var edges = FF.importGraph(proj, analysis);
    var inside = groupEdges(edges, function (p) { return owns[p]; },
                            function (e) { return fileName(e.to).replace(/\.[^.]+$/, ''); });
    inside.forEach(function (g) { fr.flow(g.from, g.to, g.label, false); });

    edges.forEach(function (e) {
      var cIn = owns[e.from], pIn = owns[e.to];
      var cOut = sibling[e.from], pOut = sibling[e.to];
      var m = cIn ? pOut : (pIn ? cOut : null);
      if (!m) return;
      var eid = 'x' + m.num;
      fr.add({ id: eid, kind: 'module', num: m.num, label: m.name, sub: '',
               path: m.path, files: m.files });
      /* The label is always what is *provided* — `e.to` — whichever side of the
         boundary the provider happens to be on. */
      var name = fileName(e.to).replace(/\.[^.]+$/, '');
      if (cIn) fr.flow(eid, cIn, name, false);       // sibling provides, we consume
      else fr.flow(pIn, eid, name, false);           // we provide, sibling consumes
    });

    fr.declare(analysis, mod.files);
    units.forEach(function (u) { fr.io(analysis, u.files, u.id); });
    return { level: 2, title: 'Level 2 — ' + mod.name,
             note: loose(fr, units.length + (units.length === 1 ? ' unit' : ' units') +
                   ' inside ' + (mod.path || 'the project root') +
                   '; sibling modules shown on the boundary'),
             nodes: fr.nodes, flows: fr.flows, modules: modules, focus: mod.id };
  };

  /* ---------- geometry -------------------------------------------------- */

  /* layout.js keeps its own canvas measurer for flowcharts. This one has to
     survive with no DOM at all, because the DFD model is worth testing under
     node, so it falls back to an average glyph width. */
  var _m;
  function measure(s) {
    if (_m === undefined) {
      _m = null;
      if (typeof document !== 'undefined' && document.createElement) {
        try { _m = document.createElement('canvas').getContext('2d'); } catch (e) { _m = null; }
      }
    }
    if (!_m) return String(s).length * 6.9;
    _m.font = FF.FONT || '13px sans-serif';
    return _m.measureText(String(s)).width;
  }

  var MARGIN = 44, COL_GAP = 40, BAND_GAP = 104, ROW_GAP = 82;
  var LINE = 17, SUBLINE = 14;

  var SIZE = {
    process: { min: 152, max: 236, chars: 22, padx: 34, pady: 24, minH: 76 },
    entity:  { min: 124, max: 200, chars: 18, padx: 30, pady: 20, minH: 56 },
    module:  { min: 124, max: 200, chars: 18, padx: 30, pady: 20, minH: 56 },
    store:   { min: 148, max: 224, chars: 20, padx: 40, pady: 16, minH: 48 }
  };

  function shape(n) {
    var s = SIZE[n.kind] || SIZE.process;
    var lines = FF.wrapText(n.label, s.chars);
    var sub = n.sub ? FF.wrapText(n.sub, s.chars + 8).slice(0, 2) : [];
    var w = 0;
    lines.forEach(function (l) { w = Math.max(w, measure(l)); });
    sub.forEach(function (l) { w = Math.max(w, measure(l) * 0.88); });
    w = Math.min(s.max, Math.max(s.min, Math.round(w + s.padx)));
    var h = s.pady * 2 + lines.length * LINE + (sub.length ? 4 + sub.length * SUBLINE : 0);
    return { w: w, h: Math.max(s.minH, h), lines: lines, sub: sub };
  }

  /* Sources on top, transforms in the middle, stores at the bottom — so a flow
     that leaves the system reads downwards and one that enters reads inwards. */
  function band(list, y, width, gap) {
    if (gap == null) gap = COL_GAP;
    var total = bandWidth(list, gap);
    var x = Math.round((width - total) / 2), tall = 0;
    list.forEach(function (n) {
      n.x = x; n.y = y;
      n.cx = x + n.w / 2; n.cy = y + n.h / 2;
      x += n.w + gap;
      tall = Math.max(tall, n.h);
    });
    return tall;
  }

  function bandWidth(list, gap) {
    if (gap == null) gap = COL_GAP;
    var w = 0;
    list.forEach(function (n, i) { w += n.w + (i ? gap : 0); });
    return w;
  }

  /* A flow between two boxes standing side by side has nowhere to put its label
     but the gap between them, and the boxes are painted after the labels, so a
     gap narrower than the label quietly eats its ends. Widen the row gap to fit
     the widest such label — capped, because past a point the spread costs more
     readability than the label buys. */
  function rowGap(rows, flows) {
    var at = {}, need = COL_GAP;
    rows.forEach(function (r, ri) {
      r.forEach(function (n, i) { at[n.id] = { row: ri, col: i }; });
    });
    flows.forEach(function (f) {
      var a = at[f.from], b = at[f.to];
      if (!a || !b || a.row !== b.row || Math.abs(a.col - b.col) !== 1) return;
      need = Math.max(need, Math.round(measure(f.label) + 20));
    });
    return Math.min(need, 240);
  }

  /* Where a straight line from `ox,oy` heading `dx,dy` leaves node `n`. Flows
     are clipped to the box edge rather than drawn centre-to-centre, so the
     arrowhead lands on the boundary the way a hand-drawn DFD does. */
  function exit(n, ox, oy, dx, dy) {
    var hw = n.w / 2 + 5, hh = n.h / 2 + 5, t = Infinity;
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

  function geom(a, b, f, twin) {
    var dx = b.cx - a.cx, dy = b.cy - a.cy;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var px = -dy / len, py = dx / len;
    var off = twin ? 11 : 0;
    var p = exit(a, a.cx + px * off, a.cy + py * off, dx, dy);
    var q = exit(b, b.cx + px * off, b.cy + py * off, -dx, -dy);
    var lo = twin ? 13 : -11;
    /* Twin flows put their labels a third of the way along their own direction
       instead of both at the midpoint. The perpendicular offset alone is far
       narrower than a label, so two mid-point labels on a vertical pair land on
       top of each other; measuring from each flow's own start separates them
       along the line as well. */
    var t = twin ? 0.34 : 0.5;
    var g = { from: f.from, to: f.to, label: f.label, both: !!f.both,
              x1: p.x, y1: p.y, x2: q.x, y2: q.y,
              px: px, py: py, lo: lo, t: t, pts: null,
              lw: Math.round(measure(f.label) + 10) };
    var at = place(g, t, 0);
    g.lx = at.lx; g.ly = at.ly;
    return g;
  }

  /* ---------- routing around obstacles ---------------------------------- */

  /* A flow is straight unless the straight version would pass through a box it
     has nothing to do with. `pts` then holds the whole route, both ends included;
     null means the line was already clear. */

  var CLEAR = 4;      /* how close a flow may come to a box it is not part of */
  var STANDOFF = 15;  /* how far outside a box's corners a waypoint stands */

  function dist(a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  /* The point a fraction along the flow, straight or routed. A route is measured
     by length rather than by leg, so the label lands where the eye puts the
     middle instead of at whichever corner happens to be the middle vertex. */
  function point(g, t) {
    if (!g.pts) {
      return { x: g.x1 + (g.x2 - g.x1) * t, y: g.y1 + (g.y2 - g.y1) * t };
    }
    var p = g.pts, leg = [], total = 0, i;
    for (i = 0; i < p.length - 1; i++) {
      leg.push(dist(p[i], p[i + 1]));
      total += leg[i];
    }
    var want = total * Math.min(1, Math.max(0, t)), run = 0;
    for (i = 0; i < leg.length; i++) {
      if (run + leg[i] >= want || i === leg.length - 1) {
        var u = leg[i] ? (want - run) / leg[i] : 0;
        return { x: p[i].x + (p[i + 1].x - p[i].x) * u,
                 y: p[i].y + (p[i + 1].y - p[i].y) * u };
      }
      run += leg[i];
    }
    return { x: g.x2, y: g.y2 };
  }

  /* The point `r` away from `a` on the way to `b`. */
  function toward(a, b, r) {
    var d = dist(a, b) || 1;
    return { x: a.x + (b.x - a.x) * r / d, y: a.y + (b.y - a.y) * r / d };
  }

  /* Liang–Barsky: does the segment touch the box, grown by `pad`? */
  function crosses(x1, y1, x2, y2, b, pad) {
    var dx = x2 - x1, dy = y2 - y1;
    var p = [-dx, dx, -dy, dy];
    var q = [x1 - (b.x - pad), (b.x + b.w + pad) - x1,
             y1 - (b.y - pad), (b.y + b.h + pad) - y1];
    var t0 = 0, t1 = 1;
    for (var i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] < 0) return false; continue; }
      var r = q[i] / p[i];
      if (p[i] < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
    return true;
  }

  /* Which box a single leg runs into, if any. A flow's own two boxes are excluded:
     the line starts on one edge and ends on the other by construction. */
  function hits(g, nodes, x1, y1, x2, y2) {
    for (var j = 0; j < nodes.length; j++) {
      var n = nodes[j];
      if (n.id === g.from || n.id === g.to) continue;
      if (crosses(x1, y1, x2, y2, n, CLEAR)) return n;
    }
    return null;
  }

  /* A route is checked leg by leg; a straight flow is one leg. */
  function blocked(g, nodes) {
    if (!g.pts) return hits(g, nodes, g.x1, g.y1, g.x2, g.y2);
    for (var i = 0; i < g.pts.length - 1; i++) {
      var h = hits(g, nodes, g.pts[i].x, g.pts[i].y, g.pts[i + 1].x, g.pts[i + 1].y);
      if (h) return h;
    }
    return null;
  }

  /* Somewhere to turn: the four corners of every box, stood off far enough that a
     line bent round one clears it by more than the corner rounding renderDFD
     applies. A corner that falls inside another box, or off the canvas, is no use
     to anybody and is dropped. */
  function waypoints(nodes, width, height) {
    var out = [];
    nodes.forEach(function (n) {
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
        var x = s[0] < 0 ? n.x - STANDOFF : n.x + n.w + STANDOFF;
        var y = s[1] < 0 ? n.y - STANDOFF : n.y + n.h + STANDOFF;
        if (x < 6 || y < 6 || x > width - 6 || y > height - 6) return;
        for (var j = 0; j < nodes.length; j++) {
          var m = nodes[j];
          if (x > m.x - CLEAR && x < m.x + m.w + CLEAR &&
              y > m.y - CLEAR && y < m.y + m.h + CLEAR) return;
        }
        out.push({ x: x, y: y });
      });
    });
    return out;
  }

  /* Only the corners near this flow are worth considering: a detour by way of the
     far side of the canvas is not one a reader would follow, and the cap holds the
     search to a fixed cost per flow however large the diagram grows. */
  var WAYS = 24;

  function near(g, ways) {
    var dx = g.x2 - g.x1, dy = g.y2 - g.y1, len2 = dx * dx + dy * dy || 1;
    return ways.map(function (w) {
      var t = Math.min(1, Math.max(0, ((w.x - g.x1) * dx + (w.y - g.y1) * dy) / len2));
      return { w: w, d: dist(w, { x: g.x1 + dx * t, y: g.y1 + dy * t }) };
    }).sort(function (a, b) { return a.d - b.d; })
      .slice(0, WAYS)
      .map(function (e) { return e.w; });
  }

  /* Shortest way round: the two ends plus the nearby corners, an edge wherever two
     of them can see each other past every box, and Dijkstra over that. The bend
     charge is what keeps the answer readable — without it a route that hugs four
     corners can be a few pixels shorter than the one bend a reader can follow. */
  var BEND = 26;

  function route(g, nodes, ways) {
    var p = [{ x: g.x1, y: g.y1 }, { x: g.x2, y: g.y2 }].concat(ways);
    var n = p.length, cost = [], prev = [], seen = [], i, j;
    for (i = 0; i < n; i++) { cost.push(Infinity); prev.push(-1); seen.push(false); }
    cost[0] = 0;
    for (var step = 0; step < n; step++) {
      var at = -1;
      for (i = 0; i < n; i++) {
        if (!seen[i] && cost[i] < (at < 0 ? Infinity : cost[at])) at = i;
      }
      if (at < 0 || at === 1) break;        /* nothing left to reach, or arrived */
      seen[at] = true;
      for (j = 0; j < n; j++) {
        if (seen[j] || j === at || j === 0) continue;
        if (hits(g, nodes, p[at].x, p[at].y, p[j].x, p[j].y)) continue;
        var c = cost[at] + dist(p[at], p[j]) + (at ? BEND : 0);
        if (c < cost[j]) { cost[j] = c; prev[j] = at; }
      }
    }
    if (!isFinite(cost[1])) return null;
    var path = [], k = 1;
    while (k >= 0) { path.unshift(p[k]); k = prev[k]; }
    return path;
  }

  /* A straight arrow drawn through an unrelated box reads as two flows touching
     that box — the diagram would be claiming a relationship the model does not
     have. Route it round instead, and let the label ride the route rather than the
     chord it no longer follows. */
  function detour(flows, nodes, width, height) {
    var ways = null;
    flows.forEach(function (g) {
      if (!blocked(g, nodes)) return;
      if (!ways) ways = waypoints(nodes, width, height);
      var path = route(g, nodes, near(g, ways));
      if (!path) return;      /* boxed in on every side: leave it straight and honest */
      g.pts = path;
      /* The perpendicular nudge is measured off the chord, which the route no
         longer follows, so sit the label on the route itself — the pill behind it
         already masks the line. */
      g.lo = 0;
      var at = place(g, g.t, 0);
      g.lx = at.lx; g.ly = at.ly;
    });
  }

  /* ---------- label relaxation ------------------------------------------ */

  /* The pill drawn behind a flow label, from the same numbers renderDFD uses. */
  function place(g, t, k) {
    var p = point(g, t);
    var lx = p.x + g.px * (g.lo + k);
    var ly = p.y + g.py * (g.lo + k);
    return { lx: lx, ly: ly, x: lx - g.lw / 2, y: ly - 9, w: g.lw, h: 17 };
  }

  /* `pad` is slack: negative demands that much clear space between the two. */
  function overlaps(a, b, pad) {
    return a.x < b.x + b.w - pad && b.x < a.x + a.w - pad &&
           a.y < b.y + b.h - pad && b.y < a.y + a.h - pad;
  }

  /* Each label is positioned knowing only its own line, so in a dense diagram a
     few land on a neighbouring label or across an unrelated box — and boxes are
     painted last, so those lose their ends. Slide the offenders along their own
     line, then sideways, and keep the cheapest position: a collision costs far
     more than the distance moved, so labels that already sit clear don't budge.
     Flows are processed in model order against the labels already placed, which
     makes the result deterministic. */
  var SLIDE = [0, -0.1, 0.1, -0.19, 0.19, -0.28, 0.28];

  function relax(flows, nodes) {
    var solid = nodes.map(function (n) {
      return { x: n.x, y: n.y, w: n.w, h: n.h };
    });
    var done = [];
    flows.forEach(function (g) {
      if (!g.label) return;
      var side = g.lo < 0 ? -1 : 1, best = null, bestCost = Infinity;
      SLIDE.forEach(function (dt) {
        var t = g.t + dt;
        if (t < 0.12 || t > 0.88) return;
        [0, 9, 18, 27, -9, -20].forEach(function (dk) {
          var at = place(g, t, side * dk);
          var cost = Math.abs(dt) * 34 + Math.abs(dk) * 0.16 + (dk < 0 ? 6 : 0);
          solid.forEach(function (s) { if (overlaps(at, s, -2)) cost += 46; });
          done.forEach(function (d) { if (overlaps(at, d, 1)) cost += 30; });
          if (cost < bestCost) { bestCost = cost; best = at; }
        });
      });
      if (best) { g.lx = best.lx; g.ly = best.ly; done.push(best); }
    });
  }

  FF.layoutDFD = function (model) {
    var nodes = model.nodes.map(function (n) {
      var s = shape(n);
      return { id: n.id, kind: n.kind, num: n.num, label: n.label, sub: n.sub,
               path: n.path, files: n.files, leaf: n.leaf,
               lines: s.lines, subLines: s.sub, w: s.w, h: s.h, x: 0, y: 0, cx: 0, cy: 0 };
    });

    var ent = [], proc = [], store = [];
    nodes.forEach(function (n) {
      if (n.kind === 'process') proc.push(n);
      else if (n.kind === 'store') store.push(n);
      else ent.push(n);
    });

    var cols = proc.length <= 4 ? Math.max(1, proc.length)
                                : Math.min(4, Math.ceil(Math.sqrt(proc.length)));
    var rows = [];
    for (var i = 0; i < proc.length; i += cols) rows.push(proc.slice(i, i + cols));

    var gap = rowGap(rows, model.flows);
    var width = bandWidth(ent);
    rows.forEach(function (r) { width = Math.max(width, bandWidth(r, gap)); });
    width = Math.max(width, bandWidth(store), 520) + MARGIN * 2;

    var y = MARGIN;
    if (ent.length) y += band(ent, y, width) + BAND_GAP;
    rows.forEach(function (r, k) {
      y += band(r, y, width, gap) + (k === rows.length - 1 ? 0 : ROW_GAP);
    });
    if (store.length) { y += BAND_GAP; y += band(store, y, width); }

    var by = {};
    nodes.forEach(function (n) { by[n.id] = n; });

    /* A pair with traffic both ways gets two parallel lines rather than one
       arrow drawn on top of another, so each label stays readable. */
    var pair = {};
    model.flows.forEach(function (f) { pair[f.from + ' > ' + f.to] = true; });

    var flows = [];
    model.flows.forEach(function (f) {
      var a = by[f.from], b = by[f.to];
      if (!a || !b) return;
      var twin = pair[f.to + ' > ' + f.from] ? 1 : 0;
      flows.push(geom(a, b, f, twin));
    });
    detour(flows, nodes, width, y + MARGIN);
    relax(flows, nodes);

    return { width: width, height: y + MARGIN, nodes: nodes, flows: flows,
             level: model.level, title: model.title, note: model.note,
             modules: model.modules, focus: model.focus };
  };

  /* ---------- rendering ------------------------------------------------- */

  var NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs, cls) {
    var n = document.createElementNS(NS, tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (cls) n.setAttribute('class', cls);
    return n;
  }

  function f(v) { return Math.round(v * 100) / 100; }

  /* Straight unless layoutDFD had to route the flow round a box in the way. The
     corners are rounded off by CUT, which pulls the drawn line at most that far
     inside the turn — less than the standoff the router kept from the box it was
     turning around, so the ink stays in the corridor the route was checked in. */
  var CUT = 8;

  function pathOf(fl) {
    if (!fl.pts) {
      return 'M ' + f(fl.x1) + ' ' + f(fl.y1) + ' L ' + f(fl.x2) + ' ' + f(fl.y2);
    }
    var p = fl.pts, d = 'M ' + f(p[0].x) + ' ' + f(p[0].y);
    for (var i = 1; i < p.length - 1; i++) {
      var a = p[i - 1], b = p[i], c = p[i + 1];
      var r = Math.min(CUT, dist(a, b) / 2, dist(b, c) / 2);
      var u = toward(b, a, r), v = toward(b, c, r);
      d += ' L ' + f(u.x) + ' ' + f(u.y) +
           ' Q ' + f(b.x) + ' ' + f(b.y) + ' ' + f(v.x) + ' ' + f(v.y);
    }
    var end = p[p.length - 1];
    return d + ' L ' + f(end.x) + ' ' + f(end.y);
  }

  /* Own marker and pattern ids: two <svg> elements in one document must not
     share them, or whichever renders second silently borrows the first's. */
  function defs() {
    var d = el('defs');
    ['ff-dfd-arrow', 'ff-dfd-arrow-both'].forEach(function (id) {
      var m = el('marker', { id: id, viewBox: '0 0 10 10', refX: 9, refY: 5,
                             markerWidth: 7, markerHeight: 7,
                             orient: 'auto-start-reverse', markerUnits: 'strokeWidth' });
      m.appendChild(el('path', { d: 'M 0 0 L 10 5 L 0 10 z' }, 'ff-dfd-head'));
      d.appendChild(m);
    });
    var p = el('pattern', { id: 'ff-dfd-grid', width: 22, height: 22,
                            patternUnits: 'userSpaceOnUse' });
    p.appendChild(el('path', { d: 'M 22 0 L 0 0 0 22' }, 'ff-dfd-gridline'));
    d.appendChild(p);
    return d;
  }

  function lines(g, arr, cx, top, cls, lh) {
    var t = el('text', { x: f(cx), y: f(top), 'text-anchor': 'middle' }, cls);
    arr.forEach(function (s, i) {
      var sp = el('tspan', { x: f(cx), dy: i ? lh : 0 });
      sp.textContent = s;
      t.appendChild(sp);
    });
    g.appendChild(t);
    return t;
  }

  function blockTop(n, from, height) {
    var h = n.lines.length * LINE + (n.subLines.length ? 4 + n.subLines.length * SUBLINE : 0);
    return from + (height - h) / 2 + 12;
  }

  function body(g, n, cx, top) {
    lines(g, n.lines, cx, top, 'ff-dfd-label', LINE);
    if (n.subLines.length) {
      lines(g, n.subLines, cx, top + n.lines.length * LINE + 4, 'ff-dfd-sub', SUBLINE);
    }
  }

  /* Gane–Sarson shapes: rounded box with a numbered strip for a process, plain
     box for an external entity, open-ended bar for a store. */
  function drawNode(g, n) {
    if (n.kind === 'process') {
      g.appendChild(el('rect', { x: f(n.x), y: f(n.y), width: f(n.w), height: f(n.h),
                                 rx: 15, ry: 15 }, 'ff-dfd-proc'));
      g.appendChild(el('line', { x1: f(n.x + 2), y1: f(n.y + 25),
                                 x2: f(n.x + n.w - 2), y2: f(n.y + 25) }, 'ff-dfd-strip'));
      var num = el('text', { x: f(n.x + n.w / 2), y: f(n.y + 18),
                             'text-anchor': 'middle' }, 'ff-dfd-num');
      num.textContent = n.num;
      g.appendChild(num);
      body(g, n, n.x + n.w / 2, blockTop(n, n.y + 27, n.h - 27));
      return;
    }

    if (n.kind === 'store') {
      g.appendChild(el('rect', { x: f(n.x), y: f(n.y), width: f(n.w), height: f(n.h),
                                 rx: 3, ry: 3 }, 'ff-dfd-store'));
      g.appendChild(el('line', { x1: f(n.x + 32), y1: f(n.y),
                                 x2: f(n.x + 32), y2: f(n.y + n.h) }, 'ff-dfd-dbar'));
      var dn = el('text', { x: f(n.x + 16), y: f(n.y + n.h / 2 + 4),
                            'text-anchor': 'middle' }, 'ff-dfd-dnum');
      dn.textContent = n.num;
      g.appendChild(dn);
      body(g, n, n.x + 32 + (n.w - 32) / 2, blockTop(n, n.y, n.h));
      return;
    }

    g.appendChild(el('rect', { x: f(n.x), y: f(n.y), width: f(n.w), height: f(n.h),
                               rx: 3, ry: 3 },
                     n.kind === 'module' ? 'ff-dfd-mod' : 'ff-dfd-ent'));
    if (n.kind === 'module' && n.num) {
      var mn = el('text', { x: f(n.x + 8), y: f(n.y + 15) }, 'ff-dfd-mnum');
      mn.textContent = n.num;
      g.appendChild(mn);
    }
    body(g, n, n.x + n.w / 2, blockTop(n, n.y, n.h));
  }

  /* opts: { selectedId, onSelect(id, node), onOpen(id, node) } */
  FF.renderDFD = function (svg, lay, opts) {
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
                                fill: 'url(#ff-dfd-grid)' }, 'ff-grid-bg'));

    var edges = el('g', null, 'ff-edges');
    var labels = el('g', null, 'ff-labels');
    var boxes = el('g', null, 'ff-nodes');
    vp.appendChild(edges); vp.appendChild(labels); vp.appendChild(boxes);

    /* One process and nothing flowing into or out of it is not a data-flow
       diagram — it is a rectangle with the project's name in it. Say what it is,
       the way the ER canvas does, rather than leaving the reader to interpret a
       blank frame. */
    if (!lay.flows.length && lay.nodes.length <= 1) {
      lines(vp, FF.wrapText('No data flow information detected.', 46),
            lay.width / 2, lay.height / 2, 'ff-er-blank', 18);
      return vp;
    }

    lay.flows.forEach(function (fl) {
      var p = el('path', { d: pathOf(fl), 'marker-end': 'url(#ff-dfd-arrow)' }, 'ff-dfd-flow');
      if (fl.both) p.setAttribute('marker-start', 'url(#ff-dfd-arrow-both)');
      edges.appendChild(p);
      if (!fl.label) return;
      labels.appendChild(el('rect', { x: f(fl.lx - fl.lw / 2), y: f(fl.ly - 9),
                                      width: f(fl.lw), height: 17, rx: 4 }, 'ff-dfd-flow-bg'));
      var t = el('text', { x: f(fl.lx), y: f(fl.ly + 3.5),
                           'text-anchor': 'middle' }, 'ff-dfd-flow-label');
      t.textContent = fl.label;
      labels.appendChild(t);
    });

    lay.nodes.forEach(function (n) {
      /* `ff-k-<kind>` rather than `ff-dfd-<kind>`: a group whose class collides
         with one of the shape classes would push that shape's fill and stroke
         onto everything inside it, including the text. */
      var g = el('g', { 'data-id': n.id }, 'ff-dfd-node ff-k-' + n.kind +
                                          (n.id === opts.selectedId ? ' is-selected' : ''));
      drawNode(g, n);
      /* The hit area sits on top so a click lands on the box and not on the
         text inside it; flowSvgString drops .ff-hit on the way out. */
      var hit = el('rect', { x: f(n.x), y: f(n.y), width: f(n.w), height: f(n.h),
                             rx: 15, fill: 'transparent' }, 'ff-hit');
      g.appendChild(hit);
      if (opts.onSelect) {
        g.addEventListener('click', function () { opts.onSelect(n.id, n); });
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

  /* The DFD canvas is the same kind of object as the flowchart canvas — a sized
     <svg> with one .ff-viewport group — so the flowchart's exporter already does
     the structural work. It only inlines the flowchart palette though, and an
     exported SVG has no stylesheet to fall back on, so the DFD classes travel
     with the module that emits them. */
  var EXPORT_CSS = [
    '.ff-dfd-proc{fill:#eef4ff;stroke:#1e3a8a;stroke-width:1.7}',
    '.ff-dfd-strip{stroke:#1e3a8a;stroke-width:1.7;fill:none}',
    '.ff-dfd-store{fill:#f6f2e4;stroke:#92400e;stroke-width:1.7}',
    '.ff-dfd-dbar{stroke:#92400e;stroke-width:1.7;fill:none}',
    '.ff-dfd-ent{fill:#f2f4f7;stroke:#334155;stroke-width:1.7}',
    '.ff-dfd-mod{fill:#ecfdf5;stroke:#047857;stroke-width:1.7}',
    '.ff-dfd-num{font:650 12px monospace;fill:#1e3a8a;stroke:none}',
    '.ff-dfd-dnum{font:650 12px monospace;fill:#92400e;stroke:none}',
    '.ff-dfd-mnum{font:650 12px monospace;fill:#047857;stroke:none}',
    '.ff-dfd-head{fill:#334155;stroke:none}',
    '.ff-dfd-label{font:600 13px sans-serif;fill:#1f2937;stroke:none}',
    '.ff-dfd-sub{font:11px sans-serif;fill:#5b6472;stroke:none}',
    '.ff-dfd-flow{fill:none;stroke:#334155;stroke-width:1.6}',
    '.ff-dfd-flow-bg{fill:#ffffffd9;stroke:none}',
    '.ff-dfd-flow-label{font:500 11px sans-serif;fill:#1f2937}',
    /* borrowed from the ER canvas for the "nothing detected" text */
    '.ff-er-blank{font:13px sans-serif;fill:#64748b;stroke:none}'
  ].join('\n');

  FF.dfdSvgString = function (svg) { return FF.flowSvgString(svg, EXPORT_CSS); };

})(window.FF = window.FF || {});
