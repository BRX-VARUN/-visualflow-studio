'use strict';
/* ER layout under load, measured.
 *
 * The layout is easy to be satisfied with by eye at ten tables and impossible to
 * check by eye at two hundred, which is where a diagram tool either earns its
 * keep or quietly stops being readable. So this measures instead: overlapping
 * boxes, lines cut through a box they have nothing to do with, labels sitting on
 * top of each other, anything drawn outside the viewBox it declares, two edges
 * on the same path, and self-loops that run back through their own table.
 *
 * Each geometric question is answered twice, once analytically and once by
 * walking the line a pixel at a time, and a disagreement between the two is
 * itself a failure — a measurement I cannot check is no better than a claim.
 *
 * Timing is reported per stage so the slow one is identifiable rather than
 * guessed at. Rendering is not timed: it needs a DOM, and this runs in node.
 *
 *   node test-er-layout.js
 */

var fs = require('fs');
var path = require('path');
var vm = require('vm');

var g = { window: {}, console: console, TextDecoder: TextDecoder };
g.window.window = g.window;
['core.js', 'project.js', 'srcparse.js', 'layout.js', 'schema.js', 'er.js']
  .forEach(function (f) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), g,
                       { filename: f });
  });
var FF = g.window.FF;

var fails = 0;
function fail(what, detail) {
  fails++;
  console.error('\nFAIL  ' + what + '\n  ' + detail);
}

/* ---------- a schema of a given size ----------------------------------- */

/* Deterministic, so a number that moves means the layout moved and not the
   fixture. Everything the brief asks to be stressed is in here: long chains,
   a hub every table points at, two foreign keys between the same pair, self
   references, junction tables with composite keys, and whole components that
   touch nothing else. */
function lcg(seed) {
  var s = seed;
  return function (n) { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % n; };
}

function gen(n, dense) {
  var rnd = lcg(n * 7919), tables = [], i = 0;

  while (tables.length < n) {
    i++;
    var name = 't' + i, cols = ['  id INTEGER PRIMARY KEY'];
    var extra = 2 + rnd(4);
    for (var c = 0; c < extra; c++) {
      cols.push('  field_' + c + ' ' + ['VARCHAR(80)', 'INTEGER', 'TIMESTAMP',
                                        'BOOLEAN', 'TEXT'][rnd(5)] +
                (rnd(3) ? ' NOT NULL' : ''));
    }
    /* The chain, broken every tenth table so the graph arrives in pieces. */
    if (i > 1 && i % 10 !== 0) {
      cols.push('  t' + (i - 1) + '_id INTEGER NOT NULL REFERENCES t' + (i - 1) + '(id)');
    }
    /* Dense mode reaches further back as well, which is what turns a readable
       chain into the knot of edges the brief asks to be stressed. */
    if (dense) {
      [2, 4, 8].forEach(function (back) {
        if (i - back < 1) return;
        cols.push('  ref' + back + '_id INTEGER REFERENCES t' + (i - back) + '(id)');
      });
    }
    /* Two foreign keys to the same parent: one relationship each, never merged. */
    if (i % 7 === 0) {
      cols.push('  owner_id INTEGER NOT NULL REFERENCES t1(id)');
      cols.push('  backup_owner_id INTEGER REFERENCES t1(id)');
    }
    if (i % 11 === 0) {
      cols.push('  parent_id INTEGER REFERENCES ' + name + '(id)');
    }
    tables.push('CREATE TABLE ' + name + ' (\n' + cols.join(',\n') + '\n);');

    /* A junction with a composite primary key, which is also a composite
       foreign key on one side, every thirteenth table. */
    if (i % 13 === 0 && i > 13 && tables.length < n) {
      var a = 't' + i, b = 't' + (i - 6);
      tables.push('CREATE TABLE j' + i + ' (\n' +
        '  ' + a + '_id INTEGER NOT NULL REFERENCES ' + a + '(id),\n' +
        '  ' + b + '_id INTEGER NOT NULL REFERENCES ' + b + '(id),\n' +
        '  PRIMARY KEY (' + a + '_id, ' + b + '_id)\n);');
    }
  }
  return tables.join('\n\n') + '\n';
}

/* ---------- geometry ---------------------------------------------------- */

function rect(x, y, w, h) { return { x: x, y: y, w: w, h: h }; }
function boxOf(n) { return rect(n.x, n.y, n.w, n.h); }

/* Two axis-aligned rectangles, with a tolerance so a shared edge is not a
   collision. */
function hit(a, b, pad) {
  pad = pad || 0;
  return a.x + pad < b.x + b.w && b.x + pad < a.x + a.w &&
         a.y + pad < b.y + b.h && b.y + pad < a.y + a.h;
}

/* Every straight run of a path, as endpoint pairs. The renderer only ever emits
   M, L, H and V, and this throws if that stops being true rather than silently
   measuring half a diagram. */
function segs(d, where) {
  var t = d.match(/[A-Za-z]|-?[\d.]+/g) || [], out = [];
  var cmd = '', args = [], x = 0, y = 0, started = false;

  function flush() {
    if (!cmd) return;
    if (cmd === 'M' || cmd === 'L') {
      for (var i = 0; i + 1 < args.length; i += 2) {
        var nx = args[i], ny = args[i + 1];
        if (started && !(cmd === 'M' && i === 0)) out.push([x, y, nx, ny]);
        x = nx; y = ny; started = true;
      }
    } else if (cmd === 'H') {
      args.forEach(function (v) { out.push([x, y, v, y]); x = v; });
    } else if (cmd === 'V') {
      args.forEach(function (v) { out.push([x, y, x, v]); y = v; });
    } else {
      fail('path command', where + ' uses "' + cmd + '", which this audit ' +
           'cannot measure: ' + d);
    }
    args = [];
  }

  t.forEach(function (tok) {
    if (/[A-Za-z]/.test(tok)) { flush(); cmd = tok; return; }
    args.push(Number(tok));
  });
  flush();
  return out;
}

/* Does a segment enter a rectangle? Liang–Barsky slab clipping, shrunk by `pad`
   so a line that runs along a box's edge — which is exactly where the crow's-foot
   glyphs sit — does not count as cutting through it. */
function segRect(s, r, pad) {
  var x0 = s[0], y0 = s[1], dx = s[2] - x0, dy = s[3] - y0;
  var lo = 0, hi = 1;
  var e = [r.x + pad, r.x + r.w - pad, r.y + pad, r.y + r.h - pad];
  if (e[1] <= e[0] || e[3] <= e[2]) return false;

  var p = [-dx, dx, -dy, dy];
  var q = [x0 - e[0], e[1] - x0, y0 - e[2], e[3] - y0];
  for (var i = 0; i < 4; i++) {
    if (p[i] === 0) { if (q[i] < 0) return false; continue; }
    var t = q[i] / p[i];
    if (p[i] < 0) { if (t > lo) lo = t; }
    else if (t < hi) hi = t;
    if (lo > hi) return false;
  }
  return true;
}

/* The same question asked the dumb way: walk the segment and look at where each
   step lands. Slower and cruder, and that is the point — it does not share a line
   of arithmetic with segRect, so the two agreeing is worth something. */
function segRectWalk(s, r, pad) {
  var dx = s[2] - s[0], dy = s[3] - s[1];
  var n = Math.max(2, Math.ceil(Math.sqrt(dx * dx + dy * dy)));
  for (var i = 0; i <= n; i++) {
    var x = s[0] + dx * i / n, y = s[1] + dy * i / n;
    if (x > r.x + pad && x < r.x + r.w - pad &&
        y > r.y + pad && y < r.y + r.h - pad) return true;
  }
  return false;
}

/* The plate the renderer paints behind a label, in the renderer's own arithmetic
   (js/er.js: `lx - 6` when the text is start-anchored, `lx - lw / 2` when it is
   centred, 17 high from `ly - 9`). Measuring the text and measuring the plate are
   different questions, and the plate is the one that hides things. */
function plate(l) {
  if (!l.label) return null;
  return rect(l.anchor === 'start' ? l.lx - 6 : l.lx - l.lw / 2, l.ly - 9,
              l.lw, 17);
}

/* ---------- the audit --------------------------------------------------- */

/* `pad` values are deliberate, not fudge. A line is allowed to touch the box it
   belongs to — it has to, that is where it ends — and a label plate is allowed to
   graze another by a hair without becoming unreadable. Anything more is counted. */
var BOX_PAD = 0.5;      /* boxes: a shared edge is not an overlap */
var CUT_PAD = 1.5;      /* a line running along a border is not cutting through */
var LAB_PAD = 2;        /* plates: a 2px graze is not a collision */

function audit(lay, where) {
  var r = { boxes: 0, cuts: 0, labels: 0, labelBox: 0, outside: 0, dupes: 0,
            selfBad: 0, disagree: 0, selfLoops: 0, labelled: 0 };
  var nodes = lay.nodes, links = lay.links, i, j;
  var box = nodes.map(boxOf);
  var frame = rect(0, 0, lay.width, lay.height);

  for (i = 0; i < box.length; i++) {
    for (j = i + 1; j < box.length; j++) if (hit(box[i], box[j], BOX_PAD)) r.boxes++;
    if (box[i].x < 0 || box[i].y < 0 ||
        box[i].x + box[i].w > frame.w + 0.01 ||
        box[i].y + box[i].h > frame.h + 0.01) r.outside++;
  }

  var seen = {}, plates = [];
  links.forEach(function (l, li) {
    if (seen[l.d]) r.dupes++; else seen[l.d] = 1;
    var run = segs(l.d, where + ' link ' + li);

    run.forEach(function (s) {
      /* Outside the frame it declares. A viewBox that does not contain the
         drawing is a clipped diagram, whatever the browser then does with it. */
      if (Math.min(s[0], s[2]) < -0.01 || Math.min(s[1], s[3]) < -0.01 ||
          Math.max(s[0], s[2]) > frame.w + 0.01 ||
          Math.max(s[1], s[3]) > frame.h + 0.01) r.outside++;

      nodes.forEach(function (n, ni) {
        if (n.id === l.from || n.id === l.to) return;   /* its own two ends */
        var a = segRect(s, box[ni], CUT_PAD);
        var b = segRectWalk(s, box[ni], CUT_PAD);
        if (a !== b) r.disagree++;
        if (a) r.cuts++;
      });
    });

    /* A self-loop is a bracket off the right-hand side, so every point of it
       belongs outside the box it starts from. This is the one the brief singles
       out: the line must not pass through its own entity. */
    if (l.self) {
      r.selfLoops++;
      var own = nodes.filter(function (n) { return n.id === l.from; })[0];
      if (own) {
        var edge = own.x + own.w;
        run.forEach(function (s) {
          if (s[0] < edge - 0.01 || s[2] < edge - 0.01) r.selfBad++;
        });
      }
    }

    var pl = plate(l);
    if (!pl) return;
    r.labelled++;
    plates.push(pl);
    if (pl.x < -0.01 || pl.y < -0.01 || pl.x + pl.w > frame.w + 0.01 ||
        pl.y + pl.h > frame.h + 0.01) r.outside++;
    box.forEach(function (b) { if (hit(pl, b, LAB_PAD)) r.labelBox++; });
  });

  for (i = 0; i < plates.length; i++) {
    for (j = i + 1; j < plates.length; j++) {
      if (hit(plates[i], plates[j], LAB_PAD)) r.labels++;
    }
  }
  return r;
}

/* ---------- does the audit work? ---------------------------------------- */

/* Zero findings is the answer I want and therefore the answer to distrust: an
   audit that cannot fail reports zero on anything. So before measuring the real
   layouts, break a good one on purpose, six ways, and check that each break is
   the one that gets reported. */
function control() {
  var p = FF.buildProject('ctl', [{ path: 'db/ctl.sql',
                                    bytes: Buffer.from(gen(20), 'utf8') }]);
  var good = FF.layoutER(FF.buildER(p, 'keys'));
  var pass = 0, of = 0;

  function bend(what, field, mutate) {
    of++;
    var lay = JSON.parse(JSON.stringify(good));
    mutate(lay);
    var r = audit(lay, 'control/' + what);
    if (r[field] > 0) { pass++; return; }
    fail('the audit missed a planted ' + what,
         'a layout was broken on purpose and `' + field + '` still reads 0, so ' +
         'that column is not measuring anything');
  }

  /* Not part of the tour: the two ends of a link are allowed to touch their own
     boxes, so a clean layout must start clean or the plants prove nothing. */
  var base = audit(good, 'control/base');
  ['boxes', 'cuts', 'labels', 'labelBox', 'outside', 'dupes', 'selfBad'].forEach(
    function (k) {
      if (!base[k]) return;
      fail('the control layout is not clean',
           '`' + k + '` is ' + base[k] + ' before anything was broken');
    });

  bend('box overlap', 'boxes', function (l) {
    l.nodes[1].x = l.nodes[0].x; l.nodes[1].y = l.nodes[0].y;
  });
  bend('line through a box', 'cuts', function (l) {
    var k = l.nodes.filter(function (n) {
      return n.id !== l.links[0].from && n.id !== l.links[0].to;
    })[0];
    l.links[0].d = 'M ' + (k.x - 5) + ' ' + (k.y + k.h / 2) +
                   ' L ' + (k.x + k.w + 5) + ' ' + (k.y + k.h / 2);
  });
  bend('label on a label', 'labels', function (l) {
    [0, 1].forEach(function (i) {
      l.links[i].label = 'x'; l.links[i].lw = 40;
      l.links[i].lx = 300; l.links[i].ly = 300; l.links[i].anchor = 'middle';
    });
  });
  bend('label on a box', 'labelBox', function (l) {
    var k = l.nodes[2];
    l.links[0].label = 'x'; l.links[0].lw = 40; l.links[0].anchor = 'middle';
    l.links[0].lx = k.x + k.w / 2; l.links[0].ly = k.y + k.h / 2;
  });
  bend('box outside the frame', 'outside', function (l) { l.nodes[0].x = -50; });
  bend('two edges on one path', 'dupes', function (l) {
    l.links[1].d = l.links[0].d;
  });
  bend('self-loop through its own box', 'selfBad', function (l) {
    var s = l.links.filter(function (x) { return x.self; })[0];
    var n = l.nodes.filter(function (x) { return x.id === s.from; })[0];
    s.d = 'M ' + (n.x + 2) + ' ' + (n.y + 5) + ' L ' + (n.x + 2) + ' ' + (n.y + 15);
  });

  console.log('  audit self-test: ' + pass + '/' + of +
              ' planted faults were caught');
}

control();

/* ---------- the run ----------------------------------------------------- */

/* 10 is here for the timing question and 50–200 for the layout one, which is
   what the brief asks of each. */
var SIZES = [10, 50, 100, 150, 200];
var VIEWS = ['names', 'keys', 'fields'];
/* Dense: every table reaching back four ways, which is roughly three times the
   edges of the same schema above. Two sizes and one view, because the question
   here is whether the router copes, not how each view looks. */
var DENSE = [60, 120];

function ms(t0) { return Number(process.hrtime.bigint() - t0) / 1e6; }
function now() { return process.hrtime.bigint(); }

var geo = [], time = [];

function run(n, dense, views) {
  var src = gen(n, dense);
  var tag = dense ? n + ' dense' : String(n);
  var t0 = now();
  var p = FF.buildProject('stress', [{ path: 'db/stress.sql',
                                       bytes: Buffer.from(src, 'utf8') }]);
  var tBuild = ms(t0);

  t0 = now();
  var m = FF.extractSchema(p);
  var tExtract = ms(t0);

  if (m.entities.length !== n) {
    fail('fixture size', n + ' tables were written, ' + m.entities.length +
         ' were read — the generator and the reader disagree, so nothing below ' +
         'is measuring what it says it is');
  }

  var tEr = 0, tLay = 0, last = views[views.length - 1];
  views.forEach(function (view) {
    t0 = now();
    /* extractSchema is cached on the project, so this is ER generation alone. */
    var model = FF.buildER(p, view);
    var a = ms(t0);
    t0 = now();
    var lay = FF.layoutER(model);
    var b = ms(t0);
    if (view === last) { tEr = a; tLay = b; }

    var r = audit(lay, tag + '/' + view);
    geo.push([tag, view, lay.nodes.length, lay.links.length, r.selfLoops,
              r.boxes, r.cuts, r.labels, r.labelBox, r.outside, r.dupes,
              r.selfBad, r.disagree]);

    var where = tag + ' entities, ' + view + ' view';
    if (r.boxes) fail('entity overlaps', where + ': ' + r.boxes + ' pairs of boxes overlap');
    if (r.cuts) fail('edge through box', where + ': ' + r.cuts +
                     ' line/box crossings on boxes the line does not belong to');
    if (r.outside) fail('outside the viewBox', where + ': ' + r.outside +
                        ' shapes fall outside ' + lay.width + '×' + lay.height);
    if (r.dupes) fail('duplicate paths', where + ': ' + r.dupes +
                      ' edges share a path with another edge');
    if (r.selfBad) fail('self-loop through its own box', where + ': ' + r.selfBad +
                        ' segments of a self-loop run back inside their own entity');
    if (r.disagree) fail('measurement disagrees with itself', where + ': ' +
                         r.disagree + ' segment/box tests where the analytic and ' +
                         'walked answers differ — the audit is unreliable here');
  });

  time.push([tag, tBuild, tExtract, tEr, tLay]);
}

SIZES.forEach(function (n) { run(n, false, VIEWS); });
DENSE.forEach(function (n) { run(n, true, ['keys']); });

/* ---------- the cap, said out loud -------------------------------------- */

/* There is exactly one limit in the pipeline — 240 entities — and the whole of
   the brief's ninth part is that a reader must never be shown a partial diagram
   that looks complete. So the cap is checked for what it says, not just for what
   it drops. */
var BIG = 260, CAP = 240;
var pb = FF.buildProject('big', [{ path: 'db/big.sql',
                                   bytes: Buffer.from(gen(BIG), 'utf8') }]);
var mb = FF.extractSchema(pb);

function capEq(label, actual, want) {
  if (String(actual) === String(want)) return true;
  fail('cap disclosure — ' + label, 'expected: ' + want + '\n  actual:   ' + actual);
  return false;
}

capEq('all of them were found', mb.found, BIG);
capEq('the cap is what is kept', mb.entities.length, CAP);
capEq('and the difference is counted', mb.dropped, BIG - CAP);
capEq('the model says what is missing',
      mb.notes.filter(function (s) { return s.indexOf('This is not the whole schema.') > 0; }).length, 1);
capEq('and the note counts both sides',
      mb.notes.filter(function (s) {
        return s.indexOf(CAP + ' of ' + BIG + ' entities displayed') === 0;
      }).length, 1);

var capLay = FF.layoutER(FF.buildER(pb, 'keys'));
capEq('the caption leads with it, not trails it',
      capLay.note.indexOf('incomplete — ' + CAP + ' of ' + BIG +
                          ' entities displayed (capped)'), 0);
capEq('and the diagram draws every entity it kept', capLay.nodes.length, CAP);

/* ---------- report ------------------------------------------------------ */

function tab(head, rows, pad) {
  var w = head.map(function (h, i) {
    return rows.reduce(function (n, r) { return Math.max(n, String(r[i]).length); },
                       h.length);
  });
  console.log('\n  ' + head.map(function (h, i) {
    return i < pad ? h.padEnd(w[i]) : h.padStart(w[i]);
  }).join('  '));
  rows.forEach(function (r) {
    console.log('  ' + r.map(function (v, i) {
      return i < pad ? String(v).padEnd(w[i]) : String(v).padStart(w[i]);
    }).join('  '));
  });
}

tab(['ent', 'view', 'boxes', 'edges', 'self', 'overlap', 'cut', 'lab×lab',
     'lab×box', 'outside', 'dupe', 'selfbad', 'disagree'], geo, 2);

tab(['ent', 'project', 'extract', 'ER', 'layout'],
    time.map(function (r) {
      return [r[0], r[1].toFixed(1) + 'ms', r[2].toFixed(1) + 'ms',
              r[3].toFixed(1) + 'ms', r[4].toFixed(1) + 'ms'];
    }), 1);
console.log('\n  Rendering is not timed: it needs a DOM. Times are one cold run of\n' +
            '  the last view listed above on this machine, not a benchmark.');

if (fails) {
  console.error('\n' + fails + ' layout ' + (fails === 1 ? 'check' : 'checks') + ' failed');
  process.exit(1);
}

/* The totals are printed from the table rather than asserted, because "0 issues"
   is only worth reading if it is the sum of what was actually counted. */
function total(i) { return geo.reduce(function (s, r) { return s + r[i]; }, 0); }
console.log('\nok — ' + geo.length + ' layouts measured (' + SIZES.join('/') +
            ' entities × ' + VIEWS.join('/') + ', plus ' + DENSE.join('/') +
            ' dense), and the 240-entity cap reports both numbers.\n' +
            '     Summed over all of them: ' +
            total(5) + ' box overlaps, ' + total(6) + ' edge-through-box, ' +
            total(7) + ' label×label, ' + total(8) + ' label×box, ' +
            total(9) + ' outside the viewBox,\n     ' +
            total(10) + ' duplicate paths, ' + total(11) +
            ' self-loop segments inside their own box, ' + total(12) +
            ' cross-checks that disagreed.');


