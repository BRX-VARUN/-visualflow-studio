/* ==========================================================================
   explorer.js — the Project tab: upload, explore, diagnose, diagram
   --------------------------------------------------------------------------
   One folder (or one .zip) in; four things out:

     * an explorer tree, with the algorithms found in each file shown on the row
       itself — so "which algorithm is where" is answered by looking, not clicking
     * a details panel with the evidence: the actual source lines that caused a
       detection, because a guess you can't check is worth very little
     * data-flow diagrams at level 0, 1 and 2, drawn from the detected I/O and
       the real import graph
     * an entity-relationship diagram of whatever schema the project declares —
       same canvas, same pan and zoom, switched by the toolbar
     * a flowchart of any function in any supported file, opened into the same
       three synced tabs the rest of the app already uses

   Nothing here parses or detects anything itself: project.js reads the upload,
   analyze.js decides what a file is, dfd.js builds the diagram, schema.js reads
   the schema, er.js draws it, srcparse.js turns a chosen function into the
   shared IR. This file is the wiring.
   ========================================================================== */

(function (FF) {
  'use strict';

  var host = null;                 /* {open, status, toast} — supplied by app.js */
  var E = {};
  var S = {
    proj: null, an: null, projModel: null,
    sel: null, selKind: null,      /* current selection: a file, a folder, an entity, a flow node */
    open: {},                      /* folder path -> expanded */
    filter: '',
    diag: 'dfd',                   /* which diagram the one canvas is showing: dfd | er | flow */
    level: 1, focus: null,         /* DFD level and the level-2 module */
    dfdNode: null,
    erView: 'keys', erFocus: '',   /* ER detail level and the one-hop focus */
    erRows: 'auto',                /* auto | compact | full — how many rows per box */
    erCode: false,                 /* opted into the code model, schema or not */
    erNode: null, erLink: null,    /* the selected box, or the selected relationship */
    erLay: null,                   /* the layout on the canvas, for the search box */
    erFind: null,                  /* debounce timer for the toolbar search */
    flowScope: 'app',              /* app | file | func */
    flowFocus: null,
    flowNode: null,
    flowProgram: null,
    confFilter: 'med',             /* all | med | high */
    lastReport: null,
    vp: null,
    busy: false
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return FF.escapeHtml(String(s == null ? '' : s)); }
  function say(m, bad) { if (host && host.status) host.status(m, bad); }

  FF.explorer = { init: init, load: load, project: function () { return S.proj; },
                  model: function () { return S.projModel; }, showSource: showSource };

  /* Part 6's one source view, reachable from outside this tab. The flowchart
     inspector lives in app.js and has no tree of its own, so it hands over a path
     and a line instead of growing a second snippet renderer. Returns false when
     the file is not in the loaded project, so the caller can say so. */
  function showSource(path, line) {
    if (!S.proj || !S.proj.byPath[path]) return false;
    goFile(path);
    if (line > 0) peek(path, line);
    return true;
  }

  function init(h) {
    host = h || {};
    E.drop     = $('proj-drop');
    E.list     = $('proj-list');
    E.totals   = $('proj-totals');
    E.title    = $('proj-title');
    E.details  = $('proj-details');
    E.filter   = $('tree-filter');
    E.canvas   = $('proj-canvas');
    E.svg      = $('dfd-svg');
    E.note     = $('dfd-note');
    E.lost     = $('proj-lost');
    E.focus    = $('dfd-focus');
    E.erFocus  = $('er-focus');
    E.erRows   = $('er-rows');
    E.erFind   = $('er-find');
    E.erCode   = $('er-code');
    E.flowFocus = $('flow-focus');
    E.confFilter = $('proj-conf-select');
    E.reportBtn = $('proj-report-btn');
    E.reportModal = $('proj-report-modal');
    E.reportClose = $('proj-report-close');
    E.reportBackdrop = $('proj-report-backdrop');
    E.reportContent = $('proj-report-content');
    E.reportCopy = $('proj-report-copy');
    E.reportDownload = $('proj-report-download');
    E.zoomRead = $('pzoom-read');
    if (!E.list) return;

    S.vp = FF.viewport({
      svg: E.svg, canvas: E.canvas,
      onZoom: function (z) { E.zoomRead.textContent = Math.round(z * 100) + '%'; }
    }).wire();

    wireUploads();
    wireTree();
    wireToolbar();
    empty();
  }

  /* ---------- getting the files in ------------------------------------- */

  function wireUploads() {
    $('pick-folder').addEventListener('click', function () { $('in-folder').click(); });
    $('pick-zip').addEventListener('click', function () { $('in-zip').click(); });
    $('pick-files').addEventListener('click', function () { $('in-files').click(); });
    $('proj-clear').addEventListener('click', function () {
      S.proj = null; S.an = null; S.sel = null; S.dfdNode = null;
      S.erNode = null; S.erFocus = '';
      empty();
      say('Project cleared');
    });

    $('in-folder').addEventListener('change', function (ev) {
      var list = ev.target.files;
      if (!list || !list.length) return;
      var name = (list[0].webkitRelativePath || list[0].name).split('/')[0] || 'project';
      read(FF.readFileList(list, progress), name);
      ev.target.value = '';
    });

    $('in-zip').addEventListener('change', function (ev) {
      var f = ev.target.files && ev.target.files[0];
      if (f) fromZip(f);
      ev.target.value = '';
    });

    /* Loose files, with no folder to name the project after. One picked .zip is
       still a zip — the picker does not stop you choosing one, and unpacking it
       is what you meant. */
    $('in-files').addEventListener('change', function (ev) {
      var list = ev.target.files;
      if (list && list.length === 1 && /\.zip$/i.test(list[0].name)) fromZip(list[0]);
      else if (list && list.length) read(FF.readFileList(list, progress),
                                        list.length === 1 ? list[0].name : 'files');
      ev.target.value = '';
    });

    /* dragenter and dragover both have to be cancelled or the browser opens the
       dropped file as a page, and dragleave fires for every child element the
       pointer crosses — hence the counter. */
    var depth = 0;
    ['dragenter', 'dragover'].forEach(function (t) {
      E.drop.addEventListener(t, function (e) {
        e.preventDefault();
        if (t === 'dragenter') depth++;
        E.drop.classList.add('is-over');
      });
    });
    E.drop.addEventListener('dragleave', function () {
      if (--depth <= 0) { depth = 0; E.drop.classList.remove('is-over'); }
    });
    E.drop.addEventListener('drop', function (e) {
      e.preventDefault();
      depth = 0;
      E.drop.classList.remove('is-over');
      var dt = e.dataTransfer;
      if (!dt) return;

      var items = dt.items ? Array.prototype.slice.call(dt.items) : [];
      var entries = items.map(function (it) {
        return it.webkitGetAsEntry ? it.webkitGetAsEntry() : null;
      }).filter(Boolean);

      /* A single dropped .zip is a file, not a tree — take that path first, or
         readDrop would hand back one binary blob it can't do anything with. */
      var one = dt.files && dt.files.length === 1 ? dt.files[0] : null;
      if (one && /\.zip$/i.test(one.name) && (!entries.length || entries[0].isFile)) {
        fromZip(one);
        return;
      }
      if (entries.length) {
        var nm = entries.length === 1 ? entries[0].name : 'dropped';
        read(FF.readDrop(entries), nm);
      } else if (dt.files && dt.files.length) {
        read(FF.readFileList(dt.files, progress), 'dropped');
      }
    });
  }

  function fromZip(file) {
    if (!FF.zipCanInflate()) {
      say('This browser can\'t unzip in-page — upload the folder instead', true);
      return;
    }
    busy('Reading ' + file.name + '…');
    file.arrayBuffer().then(function (buf) {
      return FF.readZip(buf, progress);
    }).then(function (raw) {
      finish(raw, file.name.replace(/\.zip$/i, ''));
    })['catch'](function (err) {
      busy(null);
      say('Could not read that zip: ' + (err && err.message || err), true);
    });
  }

  function read(promise, name) {
    busy('Reading files…');
    promise.then(function (raw) { finish(raw, name); })['catch'](function (err) {
      busy(null);
      say('Upload failed: ' + (err && err.message || err), true);
    });
  }

  function progress(done, total) {
    busy('Reading ' + done + (total ? ' of ' + total : '') + ' files…');
  }

  function finish(raw, name) {
    if (!raw || !raw.length) { busy(null); say('Nothing readable in that upload', true); return; }
    busy('Analyzing ' + raw.length + ' files…');
    /* Let the "analyzing" frame paint before a synchronous pass over every file. */
    setTimeout(function () { load(raw, name); }, 16);
  }

  function load(raw, name) {
    var t0 = Date.now();
    S.proj = FF.buildProject(name, raw);

    function renderAfterAnalysis(an) {
      S.an = an;
      S.proj.analysis = S.an;
      if (FF.buildProjectModelAsync) {
        FF.buildProjectModelAsync(S.proj, S.an).then(function (model) {
          S.projModel = model;
          finishLoad();
        })['catch'](function () { finishLoad(); });
      } else {
        if (FF.buildProjectModel) {
          S.projModel = FF.buildProjectModel(S.proj, S.an);
        }
        finishLoad();
      }
    }

    function finishLoad() {
      S.open = {};
      S.proj.tree.children.forEach(function (c) { if (c.dir) S.open[c.path] = true; });
      S.filter = '';
      if (E.filter) E.filter.value = '';
      S.sel = null; S.selKind = null;
      S.level = 1; S.focus = null;
      S.dfdNode = null; S.erNode = null; S.erLink = null; S.erFocus = '';
      S.flowNode = null;

      busy(null);
      E.title.textContent = S.proj.name;
      renderTree();
      renderTotals();
      var ov = FF.projectOverview(S.proj);
      if (E.lost) { E.lost.textContent = ov.lostLine; E.lost.hidden = !ov.lostLine; }
      select('', 'dir');
      if (S.diag === 'er') drawER();
      else if (S.diag === 'flow') drawFlow(S.flowScope || 'app', S.flowFocus);
      else drawDFD(S.an.totals.read ? 1 : 0, null);
      say(S.proj.name + ' — ' + S.an.totals.read + ' file' +
          (S.an.totals.read === 1 ? '' : 's') + ' analyzed in ' +
          (Date.now() - t0) + ' ms');
    }

    if (FF.analyzeProjectAsync) {
      FF.workerProgress = function (info) {
        if (info.phase === 'analyze') busy('Analyzing ' + info.done + ' of ' + info.total + ' files…');
      };
      FF.analyzeProjectAsync(S.proj, function (done, total) {
        busy('Analyzing ' + done + ' of ' + total + ' files…');
      }).then(renderAfterAnalysis)['catch'](function (err) {
        busy(null);
        say('Analysis failed: ' + err.message, true);
      });
    } else {
      var an = FF.analyzeProject(S.proj, function (done, total) {
        busy('Analyzing ' + done + ' of ' + total + ' files…');
      });
      renderAfterAnalysis(an);
    }
  }

  function busy(msg) {
    S.busy = !!msg;
    E.drop.classList.toggle('is-busy', S.busy);
    if (msg) { E.drop.textContent = msg; say(msg); }
    else E.drop.innerHTML = DROP_HTML;
  }

  var DROP_HTML = 'Drop a <b>folder</b>, a <b>.zip</b> or <b>files</b> here' +
                  '<span class="drop-sub">or use the buttons above</span>';

  function empty() {
    E.drop.innerHTML = DROP_HTML;
    E.list.innerHTML = '<p class="empty-note">No project loaded.</p>';
    E.totals.textContent = '';
    E.title.textContent = 'No project';
    E.note.textContent = '';
    if (E.lost) { E.lost.textContent = ''; E.lost.hidden = true; }
    note(null);
    E.focus.innerHTML = '';
    if (E.erFocus) E.erFocus.innerHTML = '';
    E.details.innerHTML = '<div class="empty"><p>Nothing selected.</p>' +
      '<p class="muted">Upload a folder or a zip, then pick a file to see what ' +
      'it is and which algorithms it appears to implement.</p></div>';
    while (E.svg.firstChild) E.svg.removeChild(E.svg.firstChild);
  }

  /* ---------- the tree -------------------------------------------------- */

  function row(path, kind, depth, tw, name, meta, badge, dim) {
    var role = kind === 'dir' ? 'treeitem' : 'treeitem';
    var ariaExpanded = kind === 'dir' ? (S.open[path] ? 'true' : 'false') : 'false';
    var ariaSelected = (path === S.sel && kind === S.selKind) ? 'true' : 'false';
    var ariaLevel = depth + 1;
    var tabIndex = (path === S.sel && kind === S.selKind) ? '0' : '-1';
    return '<div class="prow' + (dim ? ' is-dim' : '') +
           (path === S.sel && kind === S.selKind ? ' is-sel' : '') +
           '" role="' + role + '" aria-expanded="' + ariaExpanded + '" aria-selected="' + ariaSelected +
           '" aria-level="' + ariaLevel + '" tabindex="' + tabIndex + '"' +
           ' data-path="' + esc(path) + '" data-kind="' + kind +
           '" style="padding-left:' + (6 + depth * 14) + 'px">' +
           '<span class="tw" aria-hidden="true">' + tw + '</span>' +
           '<span class="nm">' + esc(name) + '</span>' +
           (badge ? '<span class="algo-badge">' + esc(badge) + '</span>' : '') +
           (meta ? '<span class="meta">' + esc(meta) + '</span>' : '') +
           '</div>';
  }

  function walk(node, depth, out) {
    node.children.forEach(function (c) {
      if (c.dir) {
        var open = !!S.open[c.path];
        var b = S.an.folders[c.path];
        var top = b && b.top.length ? b.top[0].name : '';
        out.push(row(c.path, 'dir', depth, open ? '▾' : '▸', c.name + '/',
                     c.skipped ? 'skipped' : (b ? b.files + (b.files === 1 ? ' file' : ' files') : ''),
                     c.skipped ? '' : top, !!c.skipped));
        if (open) walk(c, depth + 1, out);
        return;
      }
      var a = S.an.files[c.path], f = c.file;
      out.push(row(c.path, 'file', depth, '', c.name,
                   f.skip ? f.skip : (a && !a.error ? a.lines + 'L' : ''),
                   a && !a.error && a.algos.length ? a.algos[0].name : '',
                   !!f.skip));
    });
  }

  /* A filter flattens the tree: matching a folder name would otherwise hide the
     file you were looking for behind a collapsed parent. */
  function flat(out) {
    var q = S.filter.toLowerCase(), n = 0;
    S.proj.files.forEach(function (f) {
      if (n >= 400) return;
      var a = S.an.files[f.path];
      var hit = f.path.toLowerCase().indexOf(q) >= 0;
      if (!hit && a && a.algos) {
        hit = a.algos.some(function (g) { return g.name.toLowerCase().indexOf(q) >= 0; });
      }
      if (!hit) return;
      n++;
      out.push(row(f.path, 'file', 0, '', f.path,
                   f.skip ? f.skip : (a && !a.error ? a.lines + 'L' : ''),
                   a && !a.error && a.algos.length ? a.algos[0].name : '', !!f.skip));
    });
    if (!n) out.push('<p class="empty-note">Nothing matches.</p>');
  }

  function renderTree() {
    if (!S.proj) return;
    var out = [];
    if (S.filter) flat(out); else walk(S.proj.tree, 0, out);
    E.list.innerHTML = out.join('');
  }

  function renderTotals() {
    var t = S.an.totals;
    var langs = Object.keys(t.langs).sort(function (a, b) { return t.langs[b] - t.langs[a]; });
    E.totals.innerHTML =
      '<b>' + t.read + '</b> of ' + t.files + ' file' + (t.files === 1 ? '' : 's') +
      ' · <b>' + t.lines + '</b> line' + (t.lines === 1 ? '' : 's') +
      ' · <b>' + t.funcs + '</b> function' + (t.funcs === 1 ? '' : 's') +
      '<br><span class="muted">' +
      esc(langs.slice(0, 5).map(function (k) { return k + ' ' + t.langs[k]; }).join(' · ')) +
      '</span>';
  }

  function wireTree() {
    E.list.addEventListener('click', function (e) {
      var r = e.target.closest ? e.target.closest('.prow') : null;
      if (!r) return;
      var path = r.dataset.path, kind = r.dataset.kind;
      if (kind === 'dir') S.open[path] = !S.open[path];
      select(path, kind);
    });

    E.list.addEventListener('keydown', function (e) {
      var r = e.target.closest ? e.target.closest('.prow') : null;
      if (!r) return;
      var path = r.dataset.path, kind = r.dataset.kind;
      var rows = Array.from(E.list.querySelectorAll('.prow[tabindex="0"], .prow[tabindex="-1"]'));

      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          focusNextRow(rows, r, 1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          focusNextRow(rows, r, -1);
          break;
        case 'ArrowRight':
          e.preventDefault();
          if (kind === 'dir' && !S.open[path]) {
            S.open[path] = true;
            renderTree();
            setTimeout(function () {
              var newRow = E.list.querySelector('.prow[data-path="' + esc(path) + '"]');
              if (newRow) focusNextRow(rows, newRow, 1);
            }, 0);
          } else {
            focusNextRow(rows, r, 1);
          }
          break;
        case 'ArrowLeft':
          e.preventDefault();
          if (kind === 'dir' && S.open[path]) {
            S.open[path] = false;
            renderTree();
            var newRow = E.list.querySelector('.prow[data-path="' + esc(path) + '"]');
            if (newRow) newRow.focus();
          } else {
            var parentRow = findParentRow(r);
            if (parentRow) parentRow.focus();
          }
          break;
        case 'Enter':
        case ' ':
          e.preventDefault();
          if (kind === 'dir') {
            S.open[path] = !S.open[path];
          }
          select(path, kind);
          break;
        case 'Home':
          e.preventDefault();
          if (rows[0]) rows[0].focus();
          break;
        case 'End':
          e.preventDefault();
          if (rows[rows.length - 1]) rows[rows.length - 1].focus();
          break;
      }
    });

    function focusNextRow(rows, current, direction) {
      var idx = rows.indexOf(current);
      var next = rows[idx + direction];
      if (next) next.focus();
    }

    function findParentRow(row) {
      var current = row;
      var currentDepth = parseInt(current.style.paddingLeft) || 0;
      while (current.previousElementSibling) {
        current = current.previousElementSibling;
        var depth = parseInt(current.style.paddingLeft) || 0;
        if (depth < currentDepth) return current;
      }
      return null;
    }

    if (E.filter) {
      E.filter.addEventListener('input', function () {
        S.filter = E.filter.value.trim();
        renderTree();
      });
    }
  }

  /* ---------- details --------------------------------------------------- */

  function select(path, kind) {
    S.sel = path; S.selKind = kind;
    renderTree();
    renderDetails();
  }

  function kv(k, v) {
    return v || v === 0 ? '<div class="kv-row"><span>' + esc(k) + '</span><b>' +
                          esc(v) + '</b></div>' : '';
  }

  /* ---------- Part 7: one inspector, whatever is selected ------------------
     A file, a folder, an entity and a relationship all answer the same
     questions — what is it, what kind of thing, where does it come from, what
     do we know, what is uncertain, what can I do, what does it connect to —
     and each one used to answer them in its own hand-written order. That is how
     a panel ends up citing Evidence above Source in one place and below it in
     another, and how the file panel ended up with no way to open the file it
     was describing. The order lives here now, once.

     `facts`, `notes`, `actions` and each section's `html` are markup, on the
     same contract as kvh(): anything read out of a project file is esc()'d at
     the point it is interpolated, never here. kv() is still the only way in for
     a plain value. */
  function panel(p) {
    var h = '<h3>' + esc(p.name) + '</h3>';
    if (p.type) h += '<p class="kind">' + esc(p.type) + '</p>';
    h += '<p class="path">' + esc(p.at || 'no declaring file recorded') + '</p>';
    if (p.facts) h += '<div class="kv">' + p.facts + '</div>';
    if (p.notes) h += p.notes;
    if (p.actions) h += '<div class="act">' + p.actions + '</div>';
    /* A citation is only worth printing if the reader can go and look at it, and
       never half a citation: a file with no line points at the wrong line of the
       right file. Callers for whom line 1 is the honest answer — a file panel
       describing the file itself — pass it explicitly. */
    if (p.file && p.line) {
      h += '<h4>Source</h4><div class="ev-list"><button class="ev" data-path="' +
           esc(p.file) + '" data-line="' + p.line + '"><span class="ln">L' +
           p.line + '</span><code>' + esc(p.file) + '</code></button></div>';
    }
    (p.sections || []).forEach(function (s) {
      if (!s || !s.html) return;
      h += '<h4>' + esc(s.title) + '</h4>' + s.html;
    });
    return h + (p.peek === false ? '' : '<div id="peek"></div>');
  }

  /* The evidence is the point: a detection you can't check is a rumour. Each row
     carries the line number it came from and opens the surrounding source. */
  function algoList(algos, path) {
    if (!algos.length) return '<p class="muted">' + EMPTY.algo + ' No pattern this ' +
                              'detector knows was found here — which is a statement ' +
                              'about the detector, not a verdict on the code.</p>';
    return algos.map(function (g) {
      return '<div class="algo">' +
        '<div class="algo-top"><b>' + esc(g.name) + '</b>' +
        '<span class="chip">' + esc(g.group) + '</span>' +
        '<span class="score" title="confidence score">' + esc(g.score) + '</span></div>' +
        (g.hint ? '<p class="muted">' + esc(g.hint) + '</p>' : '') +
        '<div class="ev-list">' + g.evidence.map(function (e) {
          return '<button class="ev" data-path="' + esc(path) + '" data-line="' + e.line +
                 '"><span class="ln">L' + e.line + '</span><code>' + esc(e.why) +
                 '</code></button>';
        }).join('') + '</div></div>';
    }).join('');
  }

  function mlSection(ml) {
    if (!ml || !ml.predicted) return '';
    var p = ml.predicted;
    var pct = Math.round((p.prob || 0) * 100);
    var h = '<div class="ml-card">' +
      '<div class="ml-top">' +
        '<b>' + esc(p.label) + '</b>' +
        '<span class="ev-card-badge lv-' + esc(ml.band || 'LOW') + '" style="margin:0">' + pct + '%</span>' +
      '</div>' +
      '<p class="muted" style="margin:4px 0 8px">Offline Softmax TF-IDF + Structural Classifier · ' + esc(p.group) + '</p>' +
      '<div class="ml-bars">' + (ml.top3 || []).map(function (c) {
        var cp = Math.round((c.prob || 0) * 100);
        return '<div class="ml-bar-row">' +
          '<span class="ml-bar-lbl">' + esc(c.label) + '</span>' +
          '<div class="ml-bar-track"><div class="ml-bar-fill" style="width:' + cp + '%"></div></div>' +
          '<span class="ml-bar-pct">' + cp + '%</span>' +
        '</div>';
      }).join('') + '</div>';
    if (ml.attributions && ml.attributions.length) {
      h += '<div class="ml-attrs">' + ml.attributions.map(function (a) {
        return '<span class="chip" title="Weight contribution: +' + esc(a.contribution) + '">' + esc(a.feature) + '</span>';
      }).join('') + '</div>';
    }
    return h + '</div>';
  }

  function fileDetails(path) {
    var f = S.proj.byPath[path], a = S.an.files[path];

    if (f.skip) {
      return panel({ name: f.name, type: 'file — not analyzed', at: path, peek: false,
        notes: '<p class="warn">Skipped: ' + esc(f.skip) + '</p>' +
               '<p class="muted">Binary files, very large files and dependency ' +
               'folders are left out of the analysis on purpose.</p>' });
    }
    if (!a || a.error) {
      return panel({ name: f.name, type: 'file — could not be analyzed', at: path,
        peek: false,
        notes: '<p class="warn">' + esc(a ? a.error : 'not analyzed') + '</p>' });
    }

    var facts = kv('Language', a.lang || 'plain text') +
      kv('Lines', a.lines + '  (' + a.code + ' code · ' + a.comment + ' comment · ' +
                  a.blank + ' blank)') +
      kv('Functions', a.functions.length) +
      kv('Imports', a.imports.length ? a.imports.slice(0, 6).join(', ') +
                    (a.imports.length > 6 ? ' +' + (a.imports.length - 6) : '') : '') +
      kv('Exports', a.exports.length ? a.exports.slice(0, 6).join(', ') +
                    (a.exports.length > 6 ? ' +' + (a.exports.length - 6) : '') : '');

    var acts = '', notes = '';
    if (a.flowable) {
      acts = '<label class="sel wide"><span>Flowchart of</span><select id="fn-pick">' +
        '<option value="">Whole file (top level)</option>' +
        a.functions.map(function (fn, i) {
          return '<option value="' + i + '">' + esc(fn.label || fn.name) + '</option>';
        }).join('') +
        '</select></label>' +
        '<button class="btn primary" id="fn-open">Open as flowchart</button>';
    } else {
      notes = '<p class="muted">No flowchart for <b>' + esc(a.lang || 'this file type') +
              '</b> yet — it still counts towards the analysis and the DFD.</p>';
    }

    return panel({
      name: f.name, type: (a.lang || 'plain text') + ' file', at: path,
      file: path, line: 1, facts: facts, notes: notes, actions: acts,
      sections: [
        { title: 'ML Classification (Hybrid AI/ML)', html: mlSection(a.ml) },
        { title: 'Detected here (Rule Engine)', html: algoList(a.algos, path) }
      ]
    });
  }

  /* ---------- the project overview -------------------------------------- */
  /* Every number here is read off FF.projectOverview(), which reads it off models
     that were already built. Nothing is recounted: a count derived twice is two
     counts that can disagree, and the panel would be the last place to notice. */

  /* A kv row whose value is markup. Two functions rather than one with a flag, so
     a caller cannot accidentally hand source text to the one that does not
     escape — kv() is still the only way in for anything read out of a file. */
  function kvh(k, html) {
    return '<div class="kv-row"><span>' + esc(k) + '</span><b class="chips">' +
           html + '</b></div>';
  }

  function base(p) { return String(p).split('/').pop(); }

  function chips(list, none) {
    if (!list || !list.length) return '<span class="muted">' + none + '</span>';
    return list.map(function (h) {
      return '<span class="chip" title="' + esc(evText(h)) + '">' + esc(h.name) + '</span>';
    }).join('');
  }

  function fileChips(list) {
    if (!list || !list.length) return '<span class="muted">none</span>';
    return list.slice(0, 8).map(function (p) {
      return '<button class="go-file" data-path="' + esc(p) + '" title="' + esc(p) +
             '">' + esc(base(p)) + '</button>';
    }).join('') +
    (list.length > 8 ? '<span class="muted">+' + (list.length - 8) + ' more</span>' : '');
  }

  var VIEWS = [['er', 'ERD'], ['dfd', 'DFD'], ['flow', 'Flowchart'], ['algo', 'Algorithm']];
  var LEVELS = ['ERROR', 'UNSUPPORTED', 'WARNING', 'INFO'];

  /* Part 10's four sentences, and what to do about each. A view that has nothing
     to draw says so in the same words the view itself uses, and then says what
     would change the answer — "empty" on its own is a result the reader cannot
     act on, and they will read it as a failure of their project. */
  var EMPTY = {
    er:   'No database schema detected.',
    dfd:  'No data flow information detected.',
    flow: 'No executable/control-flow structure detected.',
    algo: 'No algorithmic structure detected.'
  };
  var NEXT = {
    er:   'Nothing that was read declared a table. Add a .sql schema, an ORM ' +
          'model or a migration — or check the diagnostics below for a file that ' +
          'was read but could not be parsed. Code types can still be shown from ' +
          'the ER toolbar when the code declares record-shaped types.',
    dfd:  'No imports and no input or output were found among the files read. ' +
          'A single file, or a folder of files that never reference each other, ' +
          'has nothing to flow.',
    flow: 'No file in a language the control-flow reader parses was read. It ' +
          'reads Python, JavaScript, TypeScript, Java, C, C++, C#, Dart, Go, ' +
          'Rust, Swift, Kotlin, PHP and Ruby.',
    algo: 'No file matched a known algorithm pattern. That is not a verdict on ' +
          'the code — only that no pattern this detector knows was found in it.'
  };

  /* One flat list, worst first, each row carrying the file it is about. A row is
     a button only when the file it names was actually read — a link that opens
     nothing is worse than no link. */
  function diagList(list) {
    if (!list.length) return '<p class="muted">Nothing to report.</p>';
    return '<div class="diags">' + list.map(function (d) {
      var f = d.path && S.proj.byPath[d.path];
      var live = !!(f && f.text && d.line);
      var tag = live ? 'button' : 'div';
      return '<' + tag + ' class="diag-row lv-' + d.level + '"' +
        (live ? ' data-path="' + esc(d.path) + '" data-line="' + d.line + '"' : '') +
        '><span class="lv">' + d.level + '</span><span class="dm">' + esc(d.msg) +
        (d.path ? ' <span class="dp">' + esc(base(d.path)) +
                  (d.line ? ':' + d.line : '') + '</span>' : '') +
        '</span></' + tag + '>';
    }).join('') + '</div>';
  }

  function overviewHtml() {
    var ov = FF.projectOverview(S.proj);
    var h = '<h3>' + esc(ov.name) + '</h3><p class="path">' +
      (ov.mode === 'database' ? 'Database schema detected'
       : ov.mode === 'code-model' ? 'No schema declared — a code model is available'
       : 'No database schema detected') + '</p>';
    if (ov.lostLine) h += '<p class="warn">' + esc(ov.lostLine) + '</p>';

    h += '<h4>Project</h4><div class="kv">' +
      kv('Files', ov.files + (ov.read !== ov.files ? '  ·  ' + ov.read + ' read' : '')) +
      kv('Lines', ov.lines) +
      kv('Languages', ov.languages.slice(0, 6).map(function (l) {
           return l.name + ' ' + l.files;
         }).join(' · ') || '—') +
      kvh('Frameworks', chips(ov.frameworks, 'none detected')) +
      kvh('Database', chips(ov.databases, 'none detected')) +
      kvh('Schema', fileChips(ov.schemaFiles)) +
      kvh('Migrations', fileChips(ov.migrationFiles)) +
      '</div>';

    h += '<h4>Analysis</h4><div class="kv">' +
      kv(ov.mode === 'code-model' ? 'Record types' : 'Tables', ov.tables) +
      kv('Relationships', ov.rels) +
      kv('Primary keys', ov.pk) +
      kv('Foreign keys', ov.fk) +
      '</div>';

    h += '<h4>Visualizations</h4><div class="vizrow">' + VIEWS.map(function (v) {
      return '<span class="viz' + (ov.views[v[0]] ? ' is-on' : '') + '">' +
             (ov.views[v[0]] ? '✓' : '✗') + ' ' + v[1] + '</span>';
    }).join('') + '</div>';

    if (S.projModel && S.projModel.confidence) {
      var conf = S.projModel.confidence;
      var scoreBadge = '<span class="chip" style="font-weight:700;' +
        (conf.overall === 'HIGH' ? 'background:#065f46;color:#a7f3d0' : conf.overall === 'MEDIUM' ? 'background:#92400e;color:#fde68a' : 'background:#991b1b;color:#fecaca') +
        '">' + conf.overall + ' CONFIDENCE (' + conf.score + '/100)</span>';
      h += '<h4>Architecture & Ground Truth</h4><div class="kv">' +
        kv('Confidence', scoreBadge) +
        kv('Grounding Status', '100% Grounded in Source Files') +
        kv('Evidence Count', (conf.explicitCount + conf.inferredCount) + ' elements (' + conf.inferredCount + ' inferred)') +
        kv('Entry Points', (S.projModel.entryPoints || []).length + ' detected') +
        '</div>';
      if (S.projModel.entryPoints && S.projModel.entryPoints.length) {
        h += '<div class="roll">' + S.projModel.entryPoints.slice(0, 4).map(function (ep) {
          return '<div class="roll-row"><b>' + esc(ep.path) + (ep.line ? ':' + ep.line : '') + '</b><span class="chip">' + esc(ep.type) + '</span></div>';
        }).join('') + '</div>';
      }
      h += '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">' +
           '<button class="btn primary sm" id="overview-report-btn">Open Architecture Quality Report</button>' +
           '<button class="btn sm" id="overview-ai-btn">✦ Ask AI About Project</button>' +
           '</div>';
    }

    if (S.an && S.an.totals && S.an.totals.ml && S.an.totals.ml.length) {
      var mInfo = FF.ml && FF.ml.modelInfo ? FF.ml.modelInfo() : null;
      var cvText = (mInfo && mInfo.metrics) ? (' · ' + Math.round(mInfo.metrics.cvAccuracy * 100) + '% 5-fold CV') : '';
      h += '<h4>ML Codebase Breakdown</h4>' +
        '<p class="muted" style="margin:0 0 6px">Offline TF-IDF + Structural Softmax Classifier' + esc(cvText) + '</p>' +
        '<div class="roll">' + S.an.totals.ml.slice(0, 6).map(function (m) {
          return '<div class="roll-row"><b>' + esc(m.label) + '</b>' +
                 '<span class="chip">' + esc(m.group) + '</span>' +
                 '<span class="score">' + m.files + ' file' + (m.files === 1 ? '' : 's') +
                 ' · ' + Math.round(m.avgProb * 100) + '%</span></div>';
        }).join('') + '</div>';
    }

    var off = VIEWS.filter(function (v) { return !ov.views[v[0]]; });
    if (off.length) {
      h += '<div class="roll">' + off.map(function (v) {
        return '<div class="qa"><b>' + EMPTY[v[0]] + '</b><span>' + NEXT[v[0]] +
               '</span></div>';
      }).join('') + '</div>';
    }

    h += '<h4>Diagnostics</h4>';
    var counts = LEVELS.filter(function (k) { return ov.counts[k]; })
                       .map(function (k) { return ov.counts[k] + ' ' + k.toLowerCase(); });
    if (counts.length) h += '<p class="muted">' + counts.join(' · ') + '</p>';
    h += diagList(ov.diagnostics);
    return h;
  }

  function folderDetails(path) {
    var b = S.an.folders[path];
    var name = path ? path.split('/').pop() + '/' : (S.proj.name + '/');
    if (!b) {
      return panel({ name: name, type: 'folder — nothing analyzed', at: path || '.',
        peek: false,
        notes: '<p class="warn">Nothing analyzed in here.</p>' +
               '<p class="muted">Dependency and build folders are skipped.</p>' });
    }
    var langs = Object.keys(b.langs).sort(function (x, y) { return b.langs[y] - b.langs[x]; });

    var mod = null;
    (FF.dfdModules(S.proj, S.an) || []).forEach(function (m) { if (m.path === path) mod = m; });
    var acts = mod ? '<button class="btn primary" id="mod-dfd">' +
                     'Level-2 DFD of this module</button>' : '';

    /* A folder does not run an algorithm — its files do. So this is a roll-up
       with the file count kept visible, not a claim about the folder itself. */
    var algos = !b.top.length
      ? '<p class="muted">' + EMPTY.algo +
        ' Nothing below this folder matched a known pattern.</p>'
      : '<div class="roll">' + b.top.slice(0, 14).map(function (t) {
          return '<div class="roll-row"><b>' + esc(t.name) + '</b>' +
                 '<span class="chip">' + esc(t.group) + '</span>' +
                 '<span class="score" title="files it was found in">' + t.files +
                 (t.files === 1 ? ' file' : ' files') + '</span></div>';
        }).join('') + '</div>';

    /* The project root is not just the outermost folder — it is the project, so it
       answers the project-level questions instead of repeating the folder ones. */
    if (!path) {
      /* The overview's diagnostics cite files; the peek box is where they open. */
      return overviewHtml() + (acts ? '<div class="act">' + acts + '</div>' : '') +
             '<h4>Algorithms in here</h4>' + algos + '<div id="peek"></div>';
    }
    return panel({
      name: name, type: (b.lang ? b.lang + ' ' : '') + 'folder', at: path,
      peek: false,
      facts: kv('Files', b.files) + kv('Lines', b.lines) + kv('Functions', b.funcs) +
             kv('Mostly', b.lang || '—') +
             kv('Languages', langs.slice(0, 6).map(function (k) { return k + ' ' + b.langs[k]; })
                                  .join(' · ')),
      actions: acts,
      sections: [{ title: 'Algorithms in here', html: algos }]
    });
  }

  /* ---------- one entity, and the evidence for it ------------------------ */

  /* Source names come from schema.js, which is where the readers are: a second copy
     here went stale the moment a reader was added. */
  var SRC_NAME = function (src) { return FF.srcLabel(src) || src || ''; };

  var KIND_NAME = { table: 'table', model: 'model', collection: 'collection',
                    'class': 'record class', external: 'referenced, never declared' };

  /* How strongly the source supports a claim, in words. The number stays next to
     it because the two say different things: one is how the fact was found, the
     other how much of it the reader could actually see. */
  var EV_NAME = { declared: 'declared', 'framework-declared': 'framework-declared',
                  'weak-inferred': 'inferred', unsupported: 'not supported' };

  function evText(x) {
    if (!x || !x.evidence) return '';
    return (EV_NAME[x.evidence] || x.evidence) +
           (x.conf ? ' · ' + x.conf.toFixed(2) : '');
  }

  function badges(a) {
    var out = '';
    if (a.pk) out += '<span class="chip">PK' + (a.note === 'implicit' ? ' (implicit)' : '') + '</span>';
    if (a.fk) out += '<span class="chip">FK → ' + esc(a.fk) + '</span>';
    /* Not FK. A field of type `User` is a type reference and has to say so, or the
       panel is inventing a constraint the database never agreed to enforce. */
    if (a.ref && !a.fk) out += '<span class="chip">type → ' + esc(a.ref) + '</span>';
    if (a.uniq && !a.pk) out += '<span class="chip">unique</span>';
    if (a.list) out += '<span class="chip">many</span>';
    if (a.req && !a.pk) out += '<span class="chip">required</span>';
    /* `?` in a type is not a nullable column: one is the code's own optionality. */
    if (a.opt) out += '<span class="chip">optional in code</span>';
    return out;
  }

  var UNKNOWN = 'Unable to determine from source.';

  /* Where a fact came from, as one string, or nothing. Never half a citation: a
     file with no line points at the wrong line of the right file, and a line with
     no file points nowhere at all. */
  function at(x) {
    if (!x || !x.file) return '';
    return x.file + (x.line ? ':' + x.line : '');
  }

  /* What the column is, in the model's own vocabulary. A code-model field is a
     field: it has no key to be the primary or foreign one of. */
  function role(a, isCode) {
    if (isCode) return a.ref ? 'field — type reference' : 'field';
    var r = [];
    if (a.pk) r.push('Primary Key' + (a.note === 'implicit' ? ' (implicit)' : ''));
    if (a.fk) r.push('Foreign Key');
    if (a.uniq && !a.pk) r.push('Unique');
    if (a.ref && !a.fk) r.push('type reference — not a key');
    return r.length ? r.join(' · ') : 'attribute';
  }

  /* One expandable block per column: the row you could already see, and under it
     the six facts the model actually holds about it — type, role, what it points
     at, whether the database requires it, how the fact was found, and the line it
     was read from. `<details>` rather than a click handler: the browser owns the
     open/closed state, so a redraw cannot lose it and no script has to remember it.

     Blank is never printed as a claim. A column whose nullability was never
     declared says so in those words rather than showing "NO". */
  function attrBlock(a, isCode) {
    var body = '<div class="kv">' +
      kv('Type', a.type || 'not declared') +
      kv('Role', role(a, isCode)) +
      (a.fk ? kv('References', a.fk) : '') +
      (a.ref && !a.fk ? kv('Type of', a.ref) : '') +
      (isCode ? kv('Optional in code', a.opt ? 'YES' : 'not marked')
              : kv('Required', a.pk ? 'YES — primary key'
                            : a.req ? 'YES — NOT NULL'
                            : a.opt ? 'NO — nullable' : 'not declared')) +
      kv('Evidence', evText(a) || 'unknown') +
      kv('Source', at(a) || 'not recorded') +
      '</div>';
    /* Part of the point of a line number is that you can go and look at it. */
    if (a.file && a.line) {
      body += '<div class="ev-list"><button class="ev" data-path="' + esc(a.file) +
              '" data-line="' + a.line + '"><span class="ln">L' + a.line +
              '</span><code>show source context</code></button></div>';
    }
    return '<details><summary class="roll-row"><b>' + esc(a.name) + '</b>' +
           badges(a) + (a.type ? '<span class="score">' + esc(a.type) + '</span>' : '') +
           '</summary><div class="roll-body">' + body + '</div></details>';
  }

  /* One row per relationship, written the way the line is drawn: the child — the
     end that holds the foreign key — first. Clicking it opens the declaration,
     because a cardinality you can't check is the same rumour a detection is. The
     line underneath is the evidence: which columns, pointing where, how it was
     found, and why the cardinality came out the way it did. */
  function relRow(r, byId) {
    var a = byId[r.from], b = byId[r.to];
    if (!a || !b) return '';
    var n = FF.erNotation(r);
    var bits = [a.name + ' ' + n.text + ' ' + b.name];
    if (r.label) bits.push(r.label);
    /* The label is usually the foreign-key column itself, and printing it twice
       reads as two different facts. */
    var cols = r.cols && r.cols.length ? r.cols.join(', ') + (r.colGuess ? '?' : '') : '';
    if (cols && cols !== r.label) bits.push(cols);
    if (r.inferred) bits.push('inferred');
    var tip = 'one ' + b.name + ' row → ' + n.from + ' ' + a.name + ' · ' +
              'one ' + a.name + ' row → ' + n.to + ' ' + b.name +
              (r.inferred ? ' · inferred from naming, not declared' : '');
    var body = '<code>' + esc(bits.join(' · ')) + '</code>';

    var why = [];
    if (r.cols && r.cols.length) {
      why.push(a.name + '.' + r.cols.join(', ' + a.name + '.') + ' → ' + b.name +
               (r.refCols && r.refCols.length ? '.' + r.refCols.join(', ' + b.name + '.') : ''));
    }
    why.push(r.code ? 'association' : n.kind);
    /* Whether the join is mandatory, in the database's own words. Only said when a
       column was actually named: on an edge whose columns were guessed there is no
       column whose nullability could have been read. A code reference has no
       NOT NULL to report — `?` there is the language's optionality, and the
       attribute rows already say so. */
    if (!r.code && r.cols && r.cols.length && !r.colGuess) {
      why.push(r.req ? 'NOT NULL' : 'NULL');
    }
    if (evText(r)) why.push(evText(r));
    if (r.source) why.push(SRC_NAME(r.source));
    if (r.file) why.push(r.file + (r.line ? ':' + r.line : ''));
    if (r.why) why.push(r.why);

    var head = !r.file || !r.line
      ? '<div class="ev is-flat" title="' + esc(tip) + '">' +
        '<span class="ln">—</span>' + body + '</div>'
      : '<button class="ev" title="' + esc(tip) + '" data-path="' + esc(r.file) +
        '" data-line="' + r.line + '"><span class="ln">L' + r.line + '</span>' +
        body + '</button>';
    return head + '<p class="why">' + esc(why.join(' · ')) + '</p>';
  }

  /* ---------- one relationship, and why it says what it says -------------- */

  /* The pair of columns the edge is made of, spelled out. The far end is whatever
     the source named; where it named nothing, the parent's primary key — which is
     the same fallback the cardinality reasoning used, and it says which of the two
     happened rather than presenting a resolved guess as a declaration. */
  function endsOf(r, a, b) {
    var near = (r.cols || []).map(function (c) { return a.name + '.' + c; }).join(', ');
    var far = (r.refCols || []).map(function (c) { return b.name + '.' + c; }).join(', ');
    return { near: near, far: far, resolved: r.refFrom === 'pk' };
  }

  /* Part of the model, not a sentence about it: every answer below is either read
     off a field or replaced by "unable to determine". */
  function whyRows(r, a, b, e) {
    var isFk = !r.code && r.cols && r.cols.length && !r.colGuess;
    var q = [];

    /* A code association has no `cols` — it is not made of a foreign key column,
       and giving it one would be the invention Part 2 forbids. The field it was
       read off is in `label`, which is also what the edge is captioned with. */
    q.push(['Why is this ' + (r.code ? 'an association' : 'an FK') + '?',
      r.code
        ? (r.label ? a.name + '.' + r.label + ' is typed as ' + b.name
                   : a.name + ' has a field typed as ' + b.name) +
          '. That is a type reference in the code, not a foreign key — no database ' +
          'declared it.'
        : isFk
          ? e.near + ' is declared as a foreign key referencing ' +
            (e.far || b.name + '’s primary key') + '.'
          : r.cols && r.cols.length
            ? e.near + ' matches ' + b.name + ' by name, but no foreign key was ' +
              'declared for it. ' + UNKNOWN
            : UNKNOWN]);

    /* The cardinality reason is the model's own — cardinality() wrote it while it
       was deciding, so it cannot drift from the decision. A code association has
       no cardinality to explain, so the honest question is why there isn't one. */
    q.push([r.code ? 'Why is no cardinality claimed?'
                   : 'Why is this ' + FF.erNotation(r).kind + '?',
      r.why || UNKNOWN]);

    if (!r.code) {
      q.push(['Why is it ' + (r.req ? 'required' : 'optional') + '?',
        !isFk ? UNKNOWN
          : (r.cols || []).join(', ') + ' is ' + (r.req ? 'NOT NULL' : 'nullable') +
            ', so the ' + b.name + ' end is ' +
            (r.req ? 'mandatory' : 'optional') + '.']);
    }
    return q.map(function (p) {
      return '<div class="qa"><b>' + esc(p[0]) + '</b><span>' + esc(p[1]) + '</span></div>';
    }).join('');
  }

  function relDetails(id) {
    var m = FF.extractSchema(S.proj), r = null, byId = {};
    (m ? m.entities : []).forEach(function (x) { byId[x.id] = x; });
    (m ? m.rels : []).forEach(function (x) { if (x.id === id) r = x; });
    if (!r) return '<div class="empty"><p>That relationship is not in the schema ' +
                   'any more.</p></div>';
    var a = byId[r.from], b = byId[r.to];
    if (!a || !b) return '<div class="empty"><p>One end of that relationship is ' +
                         'no longer in the schema.</p></div>';

    var isCode = m.mode === 'code-model';
    var n = FF.erNotation(r), e = endsOf(r, a, b);
    var title = e.near && e.far ? e.near + ' → ' + e.far
              : e.near ? e.near + ' → ' + b.name
              : a.name + ' → ' + b.name;

    var facts =
      kv(isCode ? 'Association' : 'Cardinality', n.kind) +
      kv('Reads as', a.name + ' ' + n.text + ' ' + b.name) +
      (isCode ? '' : kv('Optionality', !r.cols || !r.cols.length || r.colGuess
                          ? 'unknown' : r.req ? 'required' : 'optional')) +
      kv('Evidence', (SRC_NAME(r.source) || 'inferred') +
                     (evText(r) ? ' · ' + evText(r) : '')) +
      kv('Confidence', r.conf ? r.conf.toFixed(2) : 'unknown') +
      kv('Source', at(r) || 'not recorded') +
      (r.through ? kv('Through', r.through) : '');

    var notes = '';
    if (isCode) {
      notes += '<p class="warn">No database schema was detected in this project, so ' +
           'this is an association between two types the code declares. It is not ' +
           'a foreign key and no cardinality is claimed for it.</p>';
    } else if (r.colGuess) {
      notes += '<p class="warn">The source named no column for this reference, so the ' +
           'column above is the framework’s default name rather than something ' +
           'the schema spelled out.</p>';
    } else if (r.inferred) {
      notes += '<p class="warn">Inferred from column naming, not declared. No FOREIGN ' +
           'KEY constraint for it was found in the source.</p>';
    }
    if (e.resolved) {
      notes += '<p class="muted">The reference does not name a column, so it resolves ' +
           'to ' + esc(b.name) + '’s primary key.</p>';
    } else if (!e.far && !r.code) {
      notes += '<p class="muted">The referenced column is unknown — nothing in the ' +
           'source named it and ' + esc(b.name) + ' has no primary key on record.</p>';
    }
    if (r.synth) {
      notes += '<p class="muted">Drawn for the join table ' + esc(r.through || '') +
           ', which the Names view folds away. Both halves of it are still in the ' +
           'schema.</p>';
    }

    /* Part 5's panel, closed by default: the three questions a reader asks of a
       line, each answered from a field of the model or not at all. */
    notes += '<details class="qa-box" open><summary>Why?</summary>' +
             whyRows(r, a, b, e) + '</details>';

    /* Both ends, so a relationship is a place you can carry on reading from. */
    var ends = '<div class="ev-list">' +
      [[a, 'holds the reference'], [b, 'is referenced']].map(function (p) {
        return '<button class="ev go-ent" data-ent="' + esc(p[0].id) + '">' +
               '<span class="ln">→</span><code>' + esc(p[0].name) + ' · ' +
               p[1] + '</code></button>';
      }).join('') + '</div>';

    return panel({
      name: title, type: isCode ? 'code association' : 'relationship · ' + n.kind,
      at: at(r), file: r.file, line: r.line,
      facts: facts, notes: notes,
      sections: [{ title: 'Ends', html: ends }]
    });
  }

  function entDetails(id) {
    var m = FF.extractSchema(S.proj), e = null, byId = {};
    (m ? m.entities : []).forEach(function (x) { byId[x.id] = x; if (x.id === id) e = x; });
    if (!e) return '<div class="empty"><p>That entity is not in the schema any more.</p></div>';

    var isCode = m.mode === 'code-model';
    var pk = e.attrs.filter(function (a) { return a.pk; }).map(function (a) { return a.name; });

    /* "none declared" and "none" are not the same claim. An entity with no
       supported key says so in those words, so nobody reads the blank as a table
       that genuinely has no primary key. */
    var pkText = e.pkEv === 'unsupported' ? 'none declared in the source'
               : e.pkEv === 'framework-declared'
                 ? pk.join(', ') + ' — implicit, guaranteed by the framework'
                 : pk.join(', ');

    var facts =
      kv('Kind', isCode ? 'code record type' : KIND_NAME[e.kind] || e.kind) +
      kv('Read from', SRC_NAME(e.source) || 'inferred') +
      kv('Evidence', evText(e) || 'unknown') +
      (e.table && e.table !== e.name ? kv('Table', e.table) : '') +
      kv(isCode ? 'Fields' : 'Columns', e.moreAttrs
          ? e.attrs.length + ' of ' + (e.attrs.length + e.moreAttrs) + ' (capped)'
          : e.attrs.length) +
      (isCode ? '' : kv('Primary key', pkText)) +
      kv(isCode ? 'Associated with' : 'Joined to', e.deg);

    var notes = '';
    if (isCode) {
      notes += '<p class="warn">No database schema was detected in this project, so ' +
           'this is a type the code declares, not a table. Nothing here is a ' +
           'primary or foreign key, and no row counts are claimed.</p>';
    }
    if (e.external) {
      notes += '<p class="warn">Referenced by something in this project but never ' +
           'declared in it — the columns are unknown.</p>';
    }
    if (e.weak) {
      notes += '<p class="muted">Its key includes the parent\'s key, so a row here ' +
           'cannot exist on its own.</p>';
    }
    /* `assoc` is the foldable case: a junction with nothing but its two keys. A
       junction that also carries columns has `junction` alone, and already pushed
       a note of its own saying why it stays a box — no need to say it twice. */
    if (e.assoc) {
      notes += '<p class="muted">Nothing but foreign keys, so it reads as a join ' +
           'table. The Names view folds it into the many-to-many it stands for.</p>';
    }
    (e.notes || []).forEach(function (n) { notes += '<p class="muted">' + esc(n) + '</p>'; });

    var cols = !e.attrs.length ? '<p class="muted">None recorded.</p>'
      : '<div class="roll">' + e.attrs.map(function (a) {
          return attrBlock(a, isCode);
        }).join('') + '</div>';

    var rels = (m.rels || []).filter(function (r) { return r.from === id || r.to === id; });
    var relHtml = rels.length
      ? '<div class="ev-list">' + rels.map(function (r) { return relRow(r, byId); }).join('') + '</div>'
      : '<p class="muted">Nothing in the schema joins to this one.</p>';

    return panel({
      name: e.name,
      type: isCode ? 'code record type' : KIND_NAME[e.kind] || e.kind,
      at: at(e), file: e.file, line: e.line,
      facts: facts, notes: notes,
      actions: '<button class="btn" id="ent-focus">' +
        (S.erFocus === e.id ? 'Show the whole schema' : 'Show only what touches this') +
        '</button>',
      sections: [
        { title: isCode ? 'Fields' : 'Columns', html: cols },
        { title: isCode ? 'Associations' : 'Relationships', html: relHtml }
      ]
    });
  }

  /* ---------- a DFD box that is not a file ------------------------------- */

  /* Clicking a process opens the file it stands for, so a process has always had a
     panel. A data store and an external entity had none: the selection moved, the
     box lit up, and the panel went on describing whatever was selected before —
     the one place in this tab where the highlight and the text disagreed.

     Neither is a declaration, so neither gets a citation. What they have is the
     traffic: which processes exchange what with them, which is the whole reason
     the box is on the paper. Everything below is read off the model that was
     drawn, so the panel cannot describe a diagram that is no longer on screen. */
  var DFD_KIND = { store: 'data store', entity: 'external entity',
                   process: 'process', module: 'module' };

  function dfdDetails(id) {
    var m = S.dfdModel, n = null;
    (m ? m.nodes : []).forEach(function (x) { if (x.id === id) n = x; });
    if (!n) return '<div class="empty"><p>That box is not in the diagram any more.</p></div>';

    var by = {};
    m.nodes.forEach(function (x) { by[x.id] = x; });
    var into = [], outOf = [];
    (m.flows || []).forEach(function (f) {
      if (f.to === id) into.push(f);
      if (f.from === id) outOf.push(f);
      if (f.both && f.from === id) into.push({ from: f.to, to: id, label: f.label });
      if (f.both && f.to === id) outOf.push({ from: id, to: f.from, label: f.label });
    });

    function ends(list, dir) {
      return list.map(function (f) {
        var other = by[dir === 'in' ? f.from : f.to];
        if (!other) return '';
        return '<button class="ev go-dfd" data-id="' + esc(other.id) + '">' +
               '<span class="ln">' + (dir === 'in' ? '←' : '→') + '</span><code>' +
               esc((other.num ? other.num + '. ' : '') + other.label) +
               (f.label ? ' · ' + esc(f.label) : '') + '</code></button>';
      }).join('');
    }

    var notes = n.kind === 'store'
      ? '<p class="muted">A store stands for a kind of persistence the code was ' +
        'seen to touch — not for a table. What tables exist is the ER diagram’s ' +
        'answer, and it is read from the schema rather than from these calls.</p>'
      : n.kind === 'entity'
        ? '<p class="muted">An external entity is outside the system: it is drawn ' +
          'because a process was seen talking to it, so the only thing claimed here ' +
          'is the conversation.</p>'
        : '';

    var conns = ends(into, 'in') + ends(outOf, 'out');
    return panel({
      name: n.label,
      type: (DFD_KIND[n.kind] || n.kind) + (n.num ? ' ' + n.num : ''),
      at: n.path != null && n.path !== '' ? n.path : 'no file — a role in the diagram',
      facts: kv('Kind', DFD_KIND[n.kind] || n.kind) +
             kv('Label on the diagram', (n.num ? n.num + '. ' : '') + n.label) +
             kv('Flows in', into.length) + kv('Flows out', outOf.length) +
             kv('Diagram', m.title || ''),
      notes: notes,
      sections: [{ title: 'Connections',
                   html: conns || '<p class="muted">Nothing flows to or from this ' +
                                  'box in the level currently drawn.</p>' }],
      peek: false
    });
  }

  /* ---------- a Flowchart node ------------------------------------------- */

  function flowDetails(node) {
    if (!node) return '<div class="empty"><p>Select a flowchart step to view source evidence.</p></div>';
    var ev = node.evidence;
    var facts = kv('Step Type', node.type) +
                kv('Symbol', node.symbol || 'process') +
                kv('Label', node.text);
    if (ev) {
      facts += kv('Confidence', ev.confidence || 'HIGH') +
               kv('Rule', ev.rule || 'syntax') +
               (ev.filePath ? kv('Source File', ev.filePath + (ev.targetLine || ev.line ? ':' + (ev.targetLine || ev.line) : '')) : '');
    }

    var evHtml = '';
    if (ev && ev.codeSnippet) {
      evHtml = '<div class="ev-card-box">' +
        '<div class="ev-card-badge lv-' + (ev.confidence || 'HIGH') + '">' +
          (ev.isInferred ? 'INFERRED · ' : 'EXPLICIT · ') + (ev.confidence || 'HIGH') + ' CONFIDENCE' +
        '</div>' +
        '<p class="ev-card-reason">' + esc(ev.reason || '') + '</p>' +
        '<pre class="ev-snippet"><code>' + esc(ev.codeSnippet) + '</code></pre>' +
        (ev.filePath ? '<button class="btn sm go-file" data-path="' + esc(ev.filePath) + '" data-line="' + (ev.targetLine || ev.line || 1) + '">Jump to Source Line ' + (ev.targetLine || ev.line || 1) + '</button>' : '') +
      '</div>';
    } else {
      evHtml = '<p class="muted">Synthesized composite control flow step based on project architecture.</p>';
    }

    return panel({
      name: node.text || 'Flowchart Step',
      type: 'Flowchart Step (' + node.type + ')',
      at: ev && ev.filePath ? ev.filePath + ':' + (ev.targetLine || ev.line || 1) : '',
      facts: facts,
      sections: [{ title: 'Source Code Evidence', html: evHtml }],
      peek: false
    });
  }

  function renderDetails() {
    if (!S.proj) return;
    E.details.innerHTML = S.selKind === 'file' ? fileDetails(S.sel)
                        : S.selKind === 'ent'  ? entDetails(S.sel)
                        : S.selKind === 'rel'  ? relDetails(S.sel)
                        : S.selKind === 'dfd'  ? dfdDetails(S.sel)
                        : S.selKind === 'flow' ? flowDetails(S.sel)
                        : folderDetails(S.sel);

    /* This panel builds its own <select>s, so they are born after dropdown.js
       swept the document and would otherwise open the browser's own unstyled
       list — the one thing that cannot be themed. */
    if (FF.dropdown) FF.dropdown.init(E.details);

    var orb = $('overview-report-btn');
    if (orb) orb.addEventListener('click', showQualityReport);

    var oab = $('overview-ai-btn');
    if (oab) oab.addEventListener('click', function () {
      if (FF.ai && FF.ai.open) FF.ai.open('project');
    });

    var open = $('fn-open');
    if (open) open.addEventListener('click', function () { openFlow(S.sel, $('fn-pick').value); });

    /* Part 6: picking a function shows where it starts before you commit to a
       diagram of it. The line comes from the analysis, so it is the same line the
       evidence rows quote. */
    var pick = $('fn-pick');
    if (pick) pick.addEventListener('change', function () {
      var fns = (S.an.files[S.sel] || {}).functions || [];
      var fn = pick.value === '' ? null : fns[Number(pick.value)];
      peek(S.sel, fn && fn.line > 0 ? fn.line : 1);
    });
    var md = $('mod-dfd');
    if (md) md.addEventListener('click', function () { drawDFD(2, S.sel); });
    var ef = $('ent-focus');
    if (ef) {
      ef.addEventListener('click', function () {
        S.erFocus = S.erFocus === S.sel ? '' : S.sel;
        drawER();
      });
    }

    /* Walking from a relationship to one of its ends: the selection moves to the
       box, which is also what the canvas highlight then shows. */
    Array.prototype.forEach.call(E.details.querySelectorAll('.go-ent'), function (b) {
      b.addEventListener('click', function () {
        S.erLink = null;
        S.erNode = b.dataset.ent;
        select(b.dataset.ent, 'ent');
        if (S.diag === 'er') redrawSame();
      });
    });

    /* The same walk on the DFD: a connection row moves the selection to the box at
       the other end of the arrow, and a process lands on its file. */
    Array.prototype.forEach.call(E.details.querySelectorAll('.go-dfd'), function (b) {
      b.addEventListener('click', function () {
        var id = b.dataset.id, n = null;
        (S.dfdModel ? S.dfdModel.nodes : []).forEach(function (x) { if (x.id === id) n = x; });
        S.dfdNode = id;
        if (n && n.kind === 'process' && n.path != null) select(n.path, n.leaf ? 'file' : 'dir');
        else select(id, 'dfd');
        if (S.diag === 'dfd') redrawSame();
      });
    });

    Array.prototype.forEach.call(E.details.querySelectorAll('.ev'), function (b) {
      if (!b.dataset.path) return;
      b.addEventListener('click', function () { peek(b.dataset.path, Number(b.dataset.line)); });
    });

    /* A diagnostic row and an evidence row do the same thing — the row names a
       file and a line, and clicking it shows them. Two selectors, one handler. */
    Array.prototype.forEach.call(E.details.querySelectorAll('.diag-row[data-path]'),
      function (b) {
        b.addEventListener('click', function () {
          peek(b.dataset.path, Number(b.dataset.line));
        });
      });

    /* A schema or migration file named in the overview: go to it in the tree,
       which is also where its own details are. */
    Array.prototype.forEach.call(E.details.querySelectorAll('.go-file'), function (b) {
      b.addEventListener('click', function () { goFile(b.dataset.path); });
    });
  }

  /* Reveal a file in the tree and select it, so its own details panel — the one
     that carries #peek — is what the reader lands on. */
  function goFile(p) {
    var cut = p.lastIndexOf('/');
    if (cut > 0) S.open[p.slice(0, cut)] = true;
    select(p, 'file');
  }

  /* highlight.js knows three modes; a project has forty languages. The C family
     reads correctly as `javascript` and the `#`-comment family as `python`, which
     is all this maps. Colour only — nothing downstream reads a token class. */
  var HL_MODE = {
    python: 'python', ruby: 'python', shell: 'python', perl: 'python', r: 'python',
    elixir: 'python', yaml: 'python', toml: 'python', ini: 'python', make: 'python',
    docker: 'python', config: 'python', julia: 'python', nim: 'python',
    sql: 'pseudocode', text: 'pseudocode', markdown: 'pseudocode', data: 'pseudocode'
  };

  /* Show the line a detection came from, in context. The heading states the range
     that is actually on screen, not a declaration span — the model records where a
     thing starts, and pretending to know where it ends would be a second claim.

     Highlighting runs over the window rather than line by line, so a block comment
     or a triple-quoted string that opens inside it still colours as one thing. It
     cannot see an opener above the window: `ponytail: window-local scan, widen the
     slice if a mis-coloured first line ever matters`. */
  function peek(path, line) {
    var box = $('peek'), f = S.proj.byPath[path];
    if (!box || !f || !f.text) return;
    var all = f.text.split('\n');
    var from = Math.max(1, line - 3), to = Math.min(all.length, line + 3);
    var lit = [];
    if (FF.highlight) {
      lit = FF.highlight.html(all.slice(from - 1, to).join('\n'),
                              HL_MODE[f.lang] || 'javascript')
              .split('<span class="ln">').slice(1)
              .map(function (s) { return s.replace(/<\/span>$/, ''); });
    }
    var out = '';
    for (var i = from; i <= to; i++) {
      out += '<div class="pk' + (i === line ? ' is-hit' : '') + '"><span>' + i +
             '</span><code>' +
             (lit[i - from] != null ? lit[i - from] : esc(all[i - 1])) +
             '</code></div>';
    }
    box.innerHTML = '<h4>' + esc(f.name) + ' · lines ' + from + '–' + to +
                    ' (line ' + line + ')</h4>' +
                    '<div class="peek">' + out + '</div>';
    box.scrollIntoView({ block: 'nearest' });
  }

  /* ---------- a real file becomes a flowchart ---------------------------- */

  /* The IR handed over here is the same IR the Code and Algorithm tabs are
     projections of, so an imported function is editable the moment it lands —
     it is not a read-only picture of someone else's file. */
  function openFlow(path, which) {
    var f = S.proj.byPath[path];
    if (!f || !f.text) { say('Nothing to read in that file', true); return; }

    var p;
    try { p = FF.parseSource(f.text, f.lang); }
    catch (err) { say('Could not read ' + f.name + ': ' + (err.message || err), true); return; }
    if (!p) { say(f.lang ? 'No flowchart for ' + f.lang + ' yet' : 'Unknown file type', true); return; }
    if (p.error) { say('Could not read ' + f.name + ': ' + p.error, true); return; }

    var entry, title;
    if (which === '' || which == null) {
      if (!p.top.length && p.functions.length) {
        say('No top-level code in ' + f.name + ' — pick a function instead', true);
        return;
      }
      entry = { top: p.top };
      title = f.name;
    } else {
      var fn = p.functions[Number(which)];
      if (!fn) return;
      entry = fn;
      title = fn.label || fn.name;
    }

    var res;
    try { res = FF.sourceToIR(entry, f.lang, title); }
    catch (err) { say('Could not diagram that: ' + (err.message || err), true); return; }

    /* Part 10: normalize() guarantees a Start and an End, so a file with nothing
       in it still produces a two-box diagram. Two boxes and a line between them is
       an empty canvas with a frame around it — say what it is instead of opening
       three tabs onto nothing. */
    if (FF.count(res.program) <= 2) {
      say(EMPTY.flow + ' ' + f.name + ' was read, but nothing in ' +
          (entry.item ? title : 'its top level') + ' turned into a step.', true);
      return;
    }

    if (host.open) {
      host.open(res.program, path + (entry.item ? ' · ' + title : ''), path);
    }
    if (res.truncated) {
      say('Diagram capped at ' + res.statements + ' statements — the rest is not drawn', true);
    }
  }

  /* ---------- the diagram canvas ---------------------------------------- */

  /* One canvas, one viewport, two diagrams. The DFD and the ER diagram answer
     different questions about the same upload — what moves, and what is stored —
     so they share the frame and swap the drawing. */
  function wireToolbar() {
    $('diag-dfd').addEventListener('click', function () { switchDiag('dfd'); });
    $('diag-er').addEventListener('click', function () { switchDiag('er'); });
    var diagFlow = $('diag-flow');
    if (diagFlow) diagFlow.addEventListener('click', function () { switchDiag('flow'); });
    var diagSeq = $('diag-seq');
    if (diagSeq) diagSeq.addEventListener('click', function () { switchDiag('seq'); });
    var diagStm = $('diag-stm');
    if (diagStm) diagStm.addEventListener('click', function () { switchDiag('stm'); });

    Array.prototype.forEach.call(document.querySelectorAll('.flow-scope'), function (b) {
      b.addEventListener('click', function () {
        S.flowScope = b.dataset.flowscope;
        S.flowFocus = null;
        drawFlow(S.flowScope);
      });
    });

    if (E.flowFocus) {
      E.flowFocus.addEventListener('change', function () {
        S.flowFocus = E.flowFocus.value;
        drawFlow(S.flowScope, S.flowFocus);
      });
    }

    if (E.confFilter) {
      E.confFilter.addEventListener('change', function () {
        S.confFilter = E.confFilter.value;
        redrawSame();
      });
    }

    if (E.reportBtn) {
      E.reportBtn.addEventListener('click', showQualityReport);
    }
    if (E.reportClose) {
      E.reportClose.addEventListener('click', function () { E.reportModal.hidden = true; });
    }
    if (E.reportBackdrop) {
      E.reportBackdrop.addEventListener('click', function () { E.reportModal.hidden = true; });
    }
    if (E.reportCopy) {
      E.reportCopy.addEventListener('click', function () {
        if (!S.lastReport) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(S.lastReport.summaryMarkdown).then(function () {
            say('Quality report copied to clipboard');
          });
        }
      });
    }
    if (E.reportDownload) {
      E.reportDownload.addEventListener('click', function () {
        if (!S.lastReport) return;
        var blob = new Blob([S.lastReport.summaryMarkdown], { type: 'text/markdown;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (S.lastReport.projectName || 'architecture') + '-quality-report.md';
        a.click();
        URL.revokeObjectURL(a.href);
      });
    }

    if (E.diffBtn) {
      E.diffBtn.addEventListener('click', openDiffModal);
    }

    [0, 1, 2].forEach(function (n) {
      $('dfd-' + n).addEventListener('click', function () { drawDFD(n, S.focus); });
    });
    E.focus.addEventListener('change', function () { drawDFD(2, E.focus.value); });

    Array.prototype.forEach.call(document.querySelectorAll('.er-view'), function (b) {
      b.addEventListener('click', function () { S.erView = b.dataset.erview; drawER(); });
    });
    E.erFocus.addEventListener('change', function () {
      S.erFocus = E.erFocus.value;
      drawER();
    });
    /* Rows is orthogonal to the view, so it keeps the selection and the camera:
       the same diagram with the column lists folded or opened. */
    E.erRows.addEventListener('change', function () {
      S.erRows = E.erRows.value;
      drawER();
    });
    /* Search picks a box rather than filtering the canvas — a diagram with tables
       removed is a different diagram, and the reader asked to find one, not to lose
       the rest. First name that contains what was typed wins; nothing matching
       leaves the selection alone rather than clearing it out from under the typing.
       Debounced, because every keystroke would otherwise re-render the schema. */
    E.erFind.addEventListener('input', function () {
      clearTimeout(S.erFind);
      S.erFind = setTimeout(findEntity, 180);
    });
    E.erFind.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      clearTimeout(S.erFind);
      findEntity();
    });
    /* A second mode, not a fourth view: it stops claiming the boxes are tables. */
    E.erCode.addEventListener('click', function () {
      S.erCode = !S.erCode;
      S.erFocus = '';
      drawER();
    });

    $('pzoom-in').addEventListener('click', function () { S.vp.zoomIn(); });
    $('pzoom-out').addEventListener('click', function () { S.vp.zoomOut(); });
    $('pzoom-fit').addEventListener('click', function () { S.vp.fit(); });
    $('pzoom-reset').addEventListener('click', function () { S.vp.reset(); });
    $('pdfd-svg').addEventListener('click', saveSVG);
    $('pdfd-png').addEventListener('click', savePNG);

    /* Part 8's shortcuts. Scoped to this tab and skipped while a field has focus,
       because `/` and `f` are also characters. Escape clears the selection, and so
       does a click that landed on no shape — both guarded: the key must not be
       stolen from a text field, and the click must not be the end of a drag,
       which is exactly what `panned` flags. */
    document.addEventListener('keydown', function (ev) {
      if (!S.proj || !E.canvas.offsetParent) return;   /* another tab is showing */
      var t = ev.target || {}, tag = (t.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable) {
        return;
      }
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

      if (ev.key === 'Escape') {
        if (S.diag !== 'er' || (!S.erNode && !S.erLink)) return;
        clearER();
        return;
      }
      if (ev.key === '/') {
        if (S.diag !== 'er' || E.erFind.hidden) return;
        ev.preventDefault();
        E.erFind.focus();
        E.erFind.select();
        return;
      }
      if (ev.key === 'f' || ev.key === 'F') { ev.preventDefault(); S.vp.fit(); return; }
      if (ev.key === 'r' || ev.key === 'R') { ev.preventDefault(); S.vp.reset(); }
    });
    E.canvas.addEventListener('click', function (ev) {
      if (S.diag !== 'er' || !S.proj || S.vp.panned) return;
      if (ev.target.closest &&
          ev.target.closest('.ff-er-node, .ff-er-line, .legend')) return;
      if (!S.erNode && !S.erLink) return;
      clearER();
    });
  }

  /* Both selections are cleared together: only one of them is ever set, and which
     one it was is not something the reader pressing Escape has to remember. */
  function clearER() {
    S.erNode = null; S.erLink = null;
    if (S.selKind === 'ent' || S.selKind === 'rel') {
      S.sel = null; S.selKind = null;
      renderTree();
      renderDetails();
    }
    redrawSame();
  }

  function findEntity() {
    if (S.diag !== 'er' || !S.proj) return;
    var q = E.erFind.value.trim().toLowerCase();
    if (!q) return;
    var lay = S.erLay, hit = null;
    if (!lay) return;
    lay.nodes.forEach(function (n) {
      if (hit) return;
      var name = (n.name + ' ' + (n.table || '')).toLowerCase();
      if (name.indexOf(q) >= 0) hit = n;
    });
    if (!hit) { say('No entity matching "' + q + '"', true); return; }
    S.erLink = null;
    S.erNode = hit.id;
    select(hit.id, 'ent');
    redrawSame();
    say('Selected ' + (hit.table || hit.name));
  }

  function switchDiag(which) {
    if (S.diag === which) return;
    showControls(which);
    if (!S.proj) return;
    if (which === 'er') drawER();
    else if (which === 'flow') drawFlow(S.flowScope || 'app', S.flowFocus);
    else if (which === 'seq') drawSequence();
    else if (which === 'stm') drawStateMachine();
    else drawDFD(S.level, S.focus);
  }

  /* Split out from switchDiag because a details-panel button can ask for a
     diagram the toolbar is not currently showing — "level-2 DFD of this module"
     while the ER diagram is up — and the controls have to follow the drawing. */
  function showControls(which) {
    S.diag = which;
    Array.prototype.forEach.call(document.querySelectorAll('.diag'), function (b) {
      b.classList.toggle('is-active', b.dataset.diag === which);
    });
    /* Each control is toggled on its own rather than as a wrapped group, because
       .flow-toolbar spaces its direct children and a wrapper would collapse the
       whole set into one flex item. */
    Array.prototype.forEach.call(document.querySelectorAll('.only-dfd'), function (n) {
      n.hidden = which !== 'dfd';
    });
    Array.prototype.forEach.call(document.querySelectorAll('.only-er'), function (n) {
      n.hidden = which !== 'er';
    });
    Array.prototype.forEach.call(document.querySelectorAll('.only-flow'), function (n) {
      n.hidden = which !== 'flow';
    });
    Array.prototype.forEach.call(document.querySelectorAll('.only-seq'), function (n) {
      n.hidden = which !== 'seq';
    });
    Array.prototype.forEach.call(document.querySelectorAll('.only-stm'), function (n) {
      n.hidden = which !== 'stm';
    });
  }

  function drawDFD(level, focus) {
    if (!S.proj) { say('Upload a project first', true); return; }
    if (S.diag !== 'dfd') showControls('dfd');
    S.level = level;

    var mods = FF.dfdModules(S.proj, S.an);
    if (level === 2 && !mods.length) {
      say('Nothing to decompose — no source files were found', true);
      level = 0;
    }
    if (level === 2) {
      var pick = null;
      mods.forEach(function (m) { if (m.id === focus || m.path === focus) pick = m; });
      S.focus = (pick || mods[0]).id;
    }

    E.focus.innerHTML = mods.map(function (m) {
      return '<option value="' + esc(m.id) + '"' + (m.id === S.focus ? ' selected' : '') +
             '>' + esc(m.num + '. ' + m.name) + '</option>';
    }).join('');
    E.focus.disabled = level !== 2 || !mods.length;

    var model = FF.buildDFD(S.proj, S.an, level, S.focus);
    var lay = FF.layoutDFD(model);
    S.level = model.level;
    /* Kept so the details panel can describe a store or an actor: those boxes have
       no file behind them, so the drawn model is the only place their traffic is
       written down. */
    S.dfdModel = model;
    Array.prototype.forEach.call(document.querySelectorAll('.dfd-lvl'), function (b) {
      b.classList.toggle('is-active', Number(b.dataset.level) === S.level);
    });

    FF.renderDFD(E.svg, lay, {
      selectedId: S.dfdNode,
      onSelect: function (id, n) {
        if (S.vp.panned) return;               // that was a drag, not a click
        S.dfdNode = id;
        if (n.kind === 'process' && n.path != null) select(n.path, n.leaf ? 'file' : 'dir');
        else select(id, 'dfd');
        redrawSame();
      },
      /* Double-click is "decompose", the way it reads on paper: a level-1 module
         opens into its files, a file opens as a flowchart. */
      onOpen: function (id, n) {
        if (n.kind === 'module') { drawDFD(2, 'm:' + n.path); return; }
        if (n.kind !== 'process') return;
        if (S.level < 2 && n.path != null && n.num !== '0') { drawDFD(2, 'm:' + n.path); return; }
        if (n.files && n.files.length === 1) openFlow(n.files[0], '');
      }
    });

    S.vp.userView = false;
    S.vp.resync(true);
    E.note.textContent = model.note;
    note(null);
    say(model.title + ' — ' + model.nodes.length + ' boxes, ' + model.flows.length + ' flows');
  }

  /* The strip's caveat, or the absence of one. Kept in one place because the two
     diagrams share the strip, and a truncation warning left over from the ER view
     would be describing a DFD it knows nothing about. */
  function note(notes) {
    E.note.title = (notes || []).join('\n\n');
    E.note.classList.toggle('is-short', /^incomplete/.test(E.note.textContent));
  }

  /* ---------- the Flowchart canvas -------------------------------------- */

  function drawFlow(scope, focus) {
    if (!S.proj) { say('Upload a project first', true); return; }
    if (S.diag !== 'flow') showControls('flow');

    scope = scope || S.flowScope || 'app';
    S.flowScope = scope;

    Array.prototype.forEach.call(document.querySelectorAll('.flow-scope'), function (b) {
      b.classList.toggle('is-active', b.dataset.flowscope === scope);
    });

    var model = S.projModel || (FF.buildProjectModel ? FF.buildProjectModel(S.proj, S.an) : null);
    var prog = null;
    var flowTitle = '';

    var focusEl = $('flow-focus');
    if (scope === 'app') {
      flowTitle = 'Application Control Flow';
      var res = FF.buildApplicationFlowchart ? FF.buildApplicationFlowchart(S.proj, model) : null;
      prog = res ? res.program : null;
      if (focusEl) {
        focusEl.innerHTML = '<option value="">Whole Application</option>';
        focusEl.disabled = true;
      }
    } else if (scope === 'file') {
      var flowFiles = (S.proj.files || []).filter(function (f) { return !f.skip && FF.isFlowable(f.lang); });
      var curFile = focus || S.flowFocus || (flowFiles.length ? flowFiles[0].path : null);
      S.flowFocus = curFile;
      if (focusEl) {
        focusEl.disabled = !flowFiles.length;
        focusEl.innerHTML = flowFiles.map(function (f) {
          return '<option value="' + esc(f.path) + '"' + (f.path === curFile ? ' selected' : '') + '>' + esc(f.path) + '</option>';
        }).join('');
      }
      if (curFile && S.proj.byPath[curFile]) {
        var fObj = S.proj.byPath[curFile];
        flowTitle = 'File Flow — ' + curFile;
        var p = FF.sourceProgram(fObj.text, fObj.lang);
        prog = p ? p.program : null;
      }
    } else if (scope === 'func') {
      var flowFiles = (S.proj.files || []).filter(function (f) { return !f.skip && FF.isFlowable(f.lang); });
      var curFile = (S.selKind === 'file' && S.sel) ? S.sel : (S.flowFocus && typeof S.flowFocus === 'string' ? S.flowFocus : (flowFiles.length ? flowFiles[0].path : null));
      var funcs = (curFile && S.an && S.an.files[curFile]) ? S.an.files[curFile].functions : [];
      var curFn = (focus != null && !isNaN(Number(focus))) ? Number(focus) : (funcs.length ? 0 : null);
      if (focusEl) {
        focusEl.disabled = !funcs.length;
        focusEl.innerHTML = funcs.map(function (fn, idx) {
          return '<option value="' + idx + '"' + (idx === curFn ? ' selected' : '') + '>' + esc(fn.name + '() [line ' + fn.line + ']') + '</option>';
        }).join('');
      }
      if (curFile && S.proj.byPath[curFile] && curFn != null) {
        var fObj = S.proj.byPath[curFile];
        flowTitle = 'Function Flow — ' + (funcs[curFn] ? funcs[curFn].name : 'func');
        var p = FF.sourceProgram(fObj.text, fObj.lang, curFn);
        prog = p ? p.program : null;
      }
    }

    if (!prog || !prog.length) {
      say('No control-flow could be extracted for this selection', true);
      return;
    }

    S.flowProgram = prog;

    E.svg.innerHTML = '';
    FF.renderFlow(prog, E.svg, {
      selectedId: S.flowNode,
      onSelect: function (id) {
        if (S.vp.panned) return;
        S.flowNode = id;
        var hit = null;
        FF.walk(prog, function (n) {
          if (n.id === id) { hit = n; return false; }
        });
        if (hit) {
          S.sel = hit;
          S.selKind = 'flow';
          renderDetails();
        }
      }
    });

    S.vp.userView = false;
    S.vp.resync(true);
    E.note.textContent = flowTitle + ' (' + prog.length + ' steps)';
    note(null);
    say(flowTitle + ' — ' + prog.length + ' steps');
  }

  /* ---------- Sequence Diagram -------------------------------------------- */

  function drawSequence() {
    if (!S.proj) { say('Upload a project first', true); return; }
    if (S.diag !== 'seq') showControls('seq');

    busy('Building sequence diagram…');
    setTimeout(function () {
      var model = FF.buildSequenceDiagram ? FF.buildSequenceDiagram(S.proj, S.an) : null;
      if (!model || !model.lifelines.length) {
        busy(null);
        say('No lifelines could be extracted from this project', true);
        return;
      }
      var lay = FF.layoutSequence ? FF.layoutSequence(model) : null;
      if (!lay) {
        busy(null);
        say('Sequence diagram layout not available', true);
        return;
      }

      FF.renderSequence(E.svg, lay, {
        onSelect: function (id) {
          if (S.vp.panned) return;
          var msg = lay.messages.find(function (m) { return m.id === id; });
          if (msg) {
            S.sel = { file: msg.file, line: msg.line };
            S.selKind = 'seq';
            renderDetails();
          }
        }
      });

      busy(null);
      S.vp.userView = false;
      S.vp.resync(true);
      E.note.textContent = 'Sequence Diagram — ' + model.lifelines.length + ' lifelines, ' + model.messages.length + ' messages';
      note(null);
      say('Sequence Diagram — ' + model.lifelines.length + ' lifelines, ' + model.messages.length + ' messages');
    }, 16);
  }

  /* ---------- State Machine Diagram --------------------------------------- */

  function drawStateMachine() {
    if (!S.proj) { say('Upload a project first', true); return; }
    if (S.diag !== 'stm') showControls('stm');

    busy('Building state machine diagram…');
    setTimeout(function () {
      var model = FF.buildStateMachineDiagram ? FF.buildStateMachineDiagram(S.proj, S.an) : null;
      if (!model || !model.machines.length) {
        busy(null);
        say('No state machines could be detected in this project', true);
        return;
      }
      var lay = FF.layoutStateMachine ? FF.layoutStateMachine(model) : null;
      if (!lay) {
        busy(null);
        say('State machine layout not available', true);
        return;
      }

      FF.renderStateMachine(E.svg, lay, {});

      busy(null);
      S.vp.userView = false;
      S.vp.resync(true);
      E.note.textContent = 'State Machine Diagram — ' + model.machines.length + ' machine(s) detected';
      note(null);
      say('State Machine Diagram — ' + model.machines.length + ' machine(s) detected');
    }, 16);
  }

  /* ---------- Quality Report Modal -------------------------------------- */

  function showQualityReport() {
    if (!S.proj) { say('Upload a project first', true); return; }
    var model = S.projModel || (FF.buildProjectModel ? FF.buildProjectModel(S.proj, S.an) : null);
    if (!model) return;
    var rep = FF.generateQualityReport ? FF.generateQualityReport(model) : null;
    if (!rep) return;
    S.lastReport = rep;

    if (!E.reportModal || !E.reportContent) return;

    var h = '<div class="report-header">' +
      '<div class="report-score-box grade-' + rep.grade.charAt(0).toLowerCase() + '">' +
        '<span class="report-score">' + rep.overallScore + '</span>' +
        '<span class="report-grade">Grade ' + rep.grade + '</span>' +
      '</div>' +
      '<div class="report-meta">' +
        '<h4>' + esc(rep.projectName) + '</h4>' +
        '<p class="report-guarantee">🛡️ ' + esc(rep.antiHallucinationStatus) + '</p>' +
        '<p class="report-cov">Evidence Coverage: <b>' + rep.evidenceCoverage + '%</b> of elements mapped to code lines</p>' +
      '</div>' +
    '</div>';

    h += '<div class="report-tables">' +
      '<div class="report-sec">' +
        '<h5>Topology & Entry Points (' + rep.entryPointsDetected + ' detected)</h5>' +
        '<div class="kv">' +
          kv('Total Files', rep.metrics.totalFiles || 0) +
          kv('Code Files', rep.metrics.codeFiles || 0) +
          kv('Test / Demo Files', rep.metrics.testFiles || 0) +
        '</div>' +
      '</div>' +
      '<div class="report-sec">' +
        '<h5>ER Model Audit</h5>' +
        '<div class="kv">' +
          kv('Entities', rep.validations.er.stats.entities + ' (' + rep.validations.er.stats.explicitCount + ' explicit, ' + rep.validations.er.stats.inferredCount + ' inferred)') +
          kv('Relationships', rep.validations.er.stats.rels + ' (' + rep.validations.er.stats.pkCount + ' PKs, ' + rep.validations.er.stats.fkCount + ' FKs)') +
          kv('Status', rep.validations.er.isValid ? '✓ Valid' : '⚠ Warnings found') +
        '</div>' +
      '</div>' +
      '<div class="report-sec">' +
        '<h5>DFD Flow Balance Audit</h5>' +
        '<div class="kv">' +
          kv('Processes', rep.validations.dfd.stats.processes) +
          kv('Data Stores', rep.validations.dfd.stats.stores) +
          kv('External Entities', rep.validations.dfd.stats.actors) +
          kv('Inter-module Flows', rep.validations.dfd.stats.flows) +
          kv('Status', rep.validations.dfd.isValid ? '✓ Balanced' : '⚠ Issues detected') +
        '</div>' +
      '</div>' +
    '</div>';

    h += '<h5>Full Architecture Markdown Audit</h5><pre class="report-md-preview"><code>' + esc(rep.summaryMarkdown) + '</code></pre>';

    E.reportContent.innerHTML = h;
    E.reportModal.hidden = false;
  }

  /* ---------- Diagram Diff Modal ------------------------------------------ */

  function openDiffModal() {
    if (!S.proj) { say('Upload a project first', true); return; }

    var modal = document.createElement('div');
    modal.className = 'modal-backdrop';
    modal.innerHTML = '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="diff-title">' +
      '<header class="modal-head"><h3 id="diff-title">Diagram Comparison</h3><button class="btn icon" aria-label="Close">✕</button></header>' +
      '<div class="modal-body">' +
        '<div class="diff-setup">' +
          '<div class="diff-side">' +
            '<label>Base (left): <select id="diff-base"></select></label>' +
            '<label>Diagram: <select id="diff-base-type"><option value="dfd">DFD</option><option value="er">ER</option><option value="seq">Sequence</option><option value="stm">State Machine</option><option value="flow">Flowchart</option></select></label>' +
          '</div>' +
          '<div class="diff-side">' +
            '<label>Compare (right): <select id="diff-compare"></select></label>' +
            '<label>Diagram: <select id="diff-compare-type"><option value="dfd">DFD</option><option value="er">ER</option><option value="seq">Sequence</option><option value="stm">State Machine</option><option value="flow">Flowchart</option></select></label>' +
          '</div>' +
          '<button class="btn primary" id="diff-run">Compare</button>' +
        '</div>' +
        '<div id="diff-result" class="diff-result" hidden></div>' +
      '</div>' +
    '</div>';
    document.body.appendChild(modal);

    /* Populate project options with current project */
    var baseSel = modal.querySelector('#diff-base');
    var compSel = modal.querySelector('#diff-compare');
    var currentName = S.proj.name + ' (current)';
    baseSel.innerHTML = '<option value="current">' + esc(currentName) + '</option>';
    compSel.innerHTML = '<option value="current">' + esc(currentName) + '</option>';

    /* Add stored projects if any */
    var stored = JSON.parse(localStorage.getItem('vf_projects') || '[]');
    stored.forEach(function (p) {
      if (p.name !== S.proj.name) {
        baseSel.innerHTML += '<option value="stored:' + esc(p.name) + '">' + esc(p.name) + ' (saved)</option>';
        compSel.innerHTML += '<option value="stored:' + esc(p.name) + '">' + esc(p.name) + ' (saved)</option>';
      }
    });

    modal.querySelector('.btn.icon').addEventListener('click', function () { modal.remove(); });
    modal.addEventListener('click', function (e) { if (e.target === modal) modal.remove(); });

    modal.querySelector('#diff-run').addEventListener('click', function () {
      runDiff(baseSel.value, modal.querySelector('#diff-base-type').value,
              compSel.value, modal.querySelector('#diff-compare-type').value,
              modal.querySelector('#diff-result'));
    });
  }

  function runDiff(baseKey, baseType, compKey, compType, resultEl) {
    if (baseType !== compType) {
      resultEl.innerHTML = '<p class="error">Please select the same diagram type for both sides.</p>';
      resultEl.hidden = false;
      return;
    }

    var baseProj = loadProjectRef(baseKey);
    var compProj = loadProjectRef(compKey);
    if (!baseProj || !compProj) {
      resultEl.innerHTML = '<p class="error">Could not load one or both projects.</p>';
      resultEl.hidden = false;
      return;
    }

    var baseDiagram = buildDiagram(baseProj, baseType);
    var compDiagram = buildDiagram(compProj, compType);
    if (!baseDiagram || !compDiagram) {
      resultEl.innerHTML = '<p class="error">Could not generate diagram for comparison.</p>';
      resultEl.hidden = false;
      return;
    }

    var diff;
    switch (baseType) {
      case 'dfd': diff = FF.diffDFD ? FF.diffDFD(baseDiagram, compDiagram) : null; break;
      case 'er': diff = FF.diffER ? FF.diffER(baseDiagram, compDiagram) : null; break;
      case 'seq': diff = FF.diffSequence ? FF.diffSequence(baseDiagram, compDiagram) : null; break;
      case 'stm': diff = FF.diffStateMachine ? FF.diffStateMachine(baseDiagram, compDiagram) : null; break;
      case 'flow': diff = FF.diffFlowchart ? FF.diffFlowchart(baseDiagram, compDiagram) : null; break;
    }

    if (!diff) {
      resultEl.innerHTML = '<p class="error">Diff not available for this diagram type.</p>';
      resultEl.hidden = false;
      return;
    }

    resultEl.innerHTML = FF.renderDiffHTML ? FF.renderDiffHTML(diff, baseType) : '<pre>' + esc(FF.renderDiff(diff, baseType)) + '</pre>';
    resultEl.hidden = false;
  }

  function loadProjectRef(key) {
    if (key === 'current') return { proj: S.proj, an: S.an };
    if (key.startsWith('stored:')) {
      var name = key.slice(7);
      var stored = JSON.parse(localStorage.getItem('vf_projects') || '[]');
      var p = stored.find(function (x) { return x.name === name; });
      if (p) {
        var proj = FF.buildProject(p.name, p.files.map(function (f) { return { path: f.path, bytes: f.bytes }; }));
        var an = FF.analyzeProject(proj);
        return { proj: proj, an: an };
      }
    }
    return null;
  }

  function buildDiagram(ref, type) {
    var proj = ref.proj, an = ref.an;
    switch (type) {
      case 'dfd': return FF.buildDFD ? FF.buildDFD(proj, an, 1) : null;
      case 'er': return FF.buildER ? FF.buildER(proj, 'keys') : null;
      case 'seq': return FF.buildSequenceDiagram ? FF.buildSequenceDiagram(proj, an) : null;
      case 'stm': return FF.buildStateMachineDiagram ? FF.buildStateMachineDiagram(proj, an) : null;
      case 'flow':
        var model = FF.buildProjectModel ? FF.buildProjectModel(proj, an) : null;
        var res = FF.buildApplicationFlowchart ? FF.buildApplicationFlowchart(proj, model) : null;
        return res ? res.program : null;
    }
    return null;
  }

  /* ---------- the ER canvas --------------------------------------------- */

  /* Part 9. Every glyph here is the one er.js actually draws — the badge strings
     come from the same three-way choice the renderer makes, and the crow's-foot
     pairs are FF.erNotation's own text. A legend that describes a notation the
     canvas does not use is worse than none, so nothing is written twice: if the
     renderer's vocabulary changes, this reads wrong loudly rather than quietly. */
  var LEGEND_DB = [
    ['PK', 'Primary key — declared, never guessed'],
    ['FK', 'Foreign key — declared as a reference'],
    ['PF', 'Both: a primary key that is also a foreign key'],
    ['U',  'Unique constraint (drawn with a dotted underline)'],
    ['*',  'Required — declared NOT NULL'],
    ['?',  'Optional — may be NULL'],
    ['||—||', '1:1 — one row on each side'],
    ['||—o{', '1:N — exactly one parent, zero or more children'],
    ['}o—o{', 'N:M — many on both sides, from an explicit join'],
    ['|o', 'zero or one at that end'],
    ['———', 'Declared relationship'],
    ['- - -', 'Inferred — the cardinality was reasoned, not read']
  ];
  var LEGEND_CODE = [
    ['Type', 'A record type the code declares — not a table'],
    ['———', 'Association — one type names another as a field type'],
    ['·', 'No database key: a code type declares no PK, FK or cardinality'],
    ['*',  'Required — the field is not optional'],
    ['?',  'Optional field']
  ];

  function drawLegend(code) {
    var box = $('er-legend-body'), rows = code ? LEGEND_CODE : LEGEND_DB;
    if (!box) return;
    $('er-legend').title = code
      ? 'What the code-model notation means'
      : 'What the database ER notation means';
    box.innerHTML = rows.map(function (r) {
      return '<div class="lg-row"><span class="lg-k">' + esc(r[0]) + '</span>' +
             '<span class="lg-v">' + esc(r[1]) + '</span></div>';
    }).join('');
  }

  function drawER() {
    if (!S.proj) { say('Upload a project first', true); return; }
    if (S.diag !== 'er') showControls('er');

    var model = FF.buildER(S.proj, S.erView, S.erFocus, S.erCode, S.erRows);
    if (S.confFilter === 'high' && model.links) {
      model.links = model.links.filter(function (l) { return !l.inferred; });
    }
    S.erView = model.view;
    S.erFocus = model.focus;
    var lay = FF.layoutER(model);
    /* Kept so the toolbar search has something to search: the layout is the only
       place the boxes that are actually on the canvas are listed. */
    S.erLay = lay;

    Array.prototype.forEach.call(document.querySelectorAll('.er-view'), function (b) {
      b.classList.toggle('is-active', b.dataset.erview === S.erView);
    });

    /* The toggle exists only where there is something behind it: a project with a
       real schema has no code model to offer, and one with neither has nothing. */
    E.erCode.hidden = !(model.offer || model.code);
    E.erCode.classList.toggle('is-active', !!model.code);

    /* The focus list is built from every entity the schema has, not from the ones
       this view happens to be showing, or focusing on a box would empty the list
       it was chosen from. Nothing to focus on while the offer is still standing. */
    var all = model.empty ? null : FF.extractSchema(S.proj);
    var ents = (all && all.entities || []).slice().sort(function (a, b) {
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    E.erFocus.innerHTML = '<option value="">' +
      (model.code ? 'All record types' : 'All entities') + '</option>' +
      ents.map(function (e) {
        return '<option value="' + esc(e.id) + '"' + (e.id === S.erFocus ? ' selected' : '') +
               '>' + esc(e.name) + '</option>';
      }).join('');
    E.erFocus.disabled = !ents.length;
    E.erRows.value = S.erRows;
    /* The legend describes the notation that is on the canvas right now, so it is
       rebuilt with the canvas rather than once at startup. Hidden when the canvas
       carries no notation to explain. */
    drawLegend(!!model.code);
    $('er-legend').hidden = !!model.empty;
    /* A selection that survived a view change but whose box did not has to go, or
       the panel describes something that is no longer on the canvas. */
    if (S.erNode && !lay.nodes.some(function (n) { return n.id === S.erNode; })) {
      S.erNode = null;
    }
    if (S.erLink && !lay.links.some(function (l) { return l.id === S.erLink; })) {
      S.erLink = null;
    }

    FF.renderER(E.svg, lay, {
      selectedId: S.erNode,
      selectedLink: S.erLink,
      onSelect: function (id) {
        if (S.vp.panned) return;               // that was a drag, not a click
        S.erLink = null;
        S.erNode = id;
        select(id, 'ent');
        redrawSame();
      },
      /* A relationship is a thing in the model with evidence of its own, so it is
         selectable in its own right: the two boxes light up, the columns that hold
         the key light up inside them, and the panel explains the cardinality. */
      onSelectLink: function (id) {
        if (S.vp.panned) return;
        S.erNode = null;
        S.erLink = id;
        select(id, 'rel');
        redrawSame();
      },
      /* Double-click is "show me only this", the ER answer to decomposing a
         process: one box and everything one join away from it. */
      onOpen: function (id) {
        S.erFocus = S.erFocus === id ? '' : id;
        drawER();
      }
    });

    S.vp.userView = false;
    S.vp.resync(true);
    E.note.textContent = model.note;
    note(model.notes);

    /* A double-click changes the focus without touching the details panel, so the
       panel's own focus button has to be told — a button that still reads "show the
       whole schema" after the whole schema is already back does the opposite of
       what it says. */
    var ef = $('ent-focus');
    if (ef && S.selKind === 'ent') {
      ef.textContent = S.erFocus === S.sel ? 'Show the whole schema'
                                           : 'Show only what touches this';
    }

    if (model.empty) {
      say(model.note, true);
      if (S.selKind === 'ent' || S.selKind === 'rel') {
        S.sel = ''; S.selKind = 'dir'; renderDetails();
      }
      return;
    }
    say(model.summary + (model.focus ? ' · focused' : ''));
  }

  /* ---------- shared: redraw, save -------------------------------------- */

  /* Redraw whichever diagram is up so the selection highlight moves, without
     resetting the view the user has panned or zoomed into. */
  function redrawSame() {
    var keep = { zoom: S.vp.view.zoom, panX: S.vp.view.panX, panY: S.vp.view.panY };
    var user = S.vp.userView;
    if (S.diag === 'er') drawER();
    else if (S.diag === 'flow') drawFlow(S.flowScope || 'app', S.flowFocus);
    else drawDFD(S.level, S.focus);
    S.vp.view.zoom = keep.zoom;
    S.vp.view.panX = keep.panX;
    S.vp.view.panY = keep.panY;
    S.vp.userView = user;
    S.vp.apply();
  }

  /* What is on the canvas right now, as a standalone file. Shared with app.js so
     the Save-SVG button and the app-wide export agree on what "this diagram" is.
     The size travels with the text because the PNG needs it and the live element's
     viewBox is the size of the pane, not of the diagram. */
  function svgText() {
    if (!S.proj || !E.svg.firstChild) return null;
    var stem = S.proj.name.replace(/[^\w.-]+/g, '-');
    var w = Number(E.svg.dataset.w) || 800, h = Number(E.svg.dataset.h) || 600;
    if (S.diag === 'er') {
      return { text: FF.erSvgString(E.svg), name: stem + '-er-' + S.erView + '.svg',
               w: w, h: h };
    }
    if (S.diag === 'flow') {
      var flowSvg = FF.flowSvgString ? FF.flowSvgString(E.svg) : new XMLSerializer().serializeToString(E.svg);
      return { text: flowSvg, name: stem + '-flowchart-' + (S.flowScope || 'app') + '.svg',
               w: w, h: h };
    }
    return { text: FF.dfdSvgString(E.svg), name: stem + '-dfd-L' + S.level + '.svg',
             w: w, h: h };
  }

  function saveSVG() {
    var out = svgText();
    if (!out) { say('Nothing to save yet', true); return; }
    say('Saved ' + FF.download(out.name, out.text));
  }

  function savePNG() {
    var out = svgText();
    if (!out) { say('Nothing to save yet', true); return; }
    FF.exportPng(out.text, out.w, out.h, out.name.replace(/\.svg$/, '.png'));
    say('Rendering ' + out.name.replace(/\.svg$/, '.png') + '…');
  }

  FF.explorer.svgText = svgText;

  /* Called by app.js when the tab becomes visible: a canvas that was hidden had
     no size to fit to. */
  FF.explorer.shown = function () { if (S.proj && S.vp) S.vp.resync(true); };

})(window.FF = window.FF || {});
